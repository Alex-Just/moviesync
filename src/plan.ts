import {
  SITES,
  SITE_LABELS,
  SOURCE_PRIORITY,
  writeValue,
  type Site,
} from "./scales.ts";
import type {
  AddAction,
  DifferingFilm,
  FilmQuery,
  PlanResult,
  RatedRow,
  ResolveTargetResult,
  SiteSnapshot,
  TargetRef,
  UnresolvedItem,
} from "./types.ts";

type SiteState =
  | { kind: "rated"; k: number }
  | { kind: "conflict"; values: number[] }
  | { kind: "missing" };

function sortedUnique(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function siteState(rows: RatedRow[] | undefined): SiteState {
  if (!rows || rows.length === 0) return { kind: "missing" };
  const values = sortedUnique(rows.map((row) => row.normalized));
  if (values.length === 1) return { kind: "rated", k: values[0]! };
  return { kind: "conflict", values };
}

export function isTargetRated(
  snapshot: SiteSnapshot,
  ref: TargetRef,
  imdbId: string,
): boolean {
  return (
    snapshot.nativeKeys.has(ref.nativeKey) || snapshot.filmsByImdb.has(imdbId)
  );
}

export function targetHasExpectedRating(
  snapshot: SiteSnapshot,
  ref: TargetRef,
  expected: number,
): { rated: boolean; matches: boolean; detail?: string } {
  const native = snapshot.ratedRows.find(
    (row) => row.nativeKey === ref.nativeKey,
  );
  if (native) {
    if (native.normalized === expected) return { rated: true, matches: true };
    return {
      rated: true,
      matches: false,
      detail: `existing native rating is ${native.normalized}, expected ${expected}`,
    };
  }
  const rows = snapshot.filmsByImdb.get(ref.imdbId);
  if (rows && rows.length > 0) {
    const values = sortedUnique(rows.map((row) => row.normalized));
    if (values.length === 1 && values[0] === expected)
      return { rated: true, matches: true };
    const detail =
      values.length > 1
        ? `existing ratings conflict (${values.join(", ")})`
        : `existing rating is ${values[0]}, expected ${expected}`;
    return { rated: true, matches: false, detail };
  }
  return { rated: false, matches: false };
}

export interface PlanOptions {
  snapshots: Record<Site, SiteSnapshot>;
  resolveTarget: (
    target: Site,
    film: FilmQuery,
  ) => Promise<ResolveTargetResult>;
  priority?: readonly Site[];
  limit?: number;
}

export async function planAdditions(opts: PlanOptions): Promise<PlanResult> {
  const { snapshots, resolveTarget } = opts;
  const priority = opts.priority ?? SOURCE_PRIORITY;
  const limit = opts.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
    throw new RangeError(`limit must be a non-negative integer, got ${limit}`);
  }

  const imdbIds = new Set<string>();
  for (const site of SITES) {
    for (const imdbId of snapshots[site].filmsByImdb.keys())
      imdbIds.add(imdbId);
  }

  const candidates: AddAction[] = [];
  const conflicts: UnresolvedItem[] = [];
  const unresolved: UnresolvedItem[] = [];
  const differingComplete: DifferingFilm[] = [];
  let complete = 0;
  let alreadyRatedNative = 0;

  for (const imdbId of [...imdbIds].sort()) {
    const states = {} as Record<Site, SiteState>;
    const rowsBySite = {} as Record<Site, RatedRow[]>;
    for (const site of SITES) {
      const rows = snapshots[site].filmsByImdb.get(imdbId) ?? [];
      rowsBySite[site] = rows;
      states[site] = siteState(rows);
    }

    const metaSite =
      priority.find((site) => rowsBySite[site].length > 0) ??
      SITES.find((site) => rowsBySite[site].length > 0)!;
    const metaRows = rowsBySite[metaSite];
    const metaRow = metaRows[0]!;
    const title = metaRow.title;
    const year = metaRows.find((row) => row.year !== undefined)?.year;
    const originalTitle = metaRows.find(
      (row) => row.originalTitle,
    )?.originalTitle;
    const film: FilmQuery = { imdbId, title, originalTitle, year };

    for (const site of SITES) {
      const state = states[site];
      if (state.kind === "conflict") {
        conflicts.push({
          site,
          target: site,
          imdbId,
          title,
          year,
          reason: `conflicting duplicate ratings on ${SITE_LABELS[site]}: ${state.values.join(", ")}`,
        });
      }
    }

    const nativelyRated: Record<Site, boolean> = {
      letterboxd: false,
      kinopoisk: false,
      criticker: false,
      imdb: false,
    };

    for (const target of SITES) {
      if (states[target].kind !== "missing") continue;

      const source = priority.find((site) => states[site].kind === "rated") as
        | (Site & keyof typeof states)
        | undefined;
      if (!source) {
        unresolved.push({
          site: target,
          target,
          imdbId,
          title,
          year,
          reason: "no non-conflicting source rating",
        });
        continue;
      }
      const sourceState = states[source];
      if (sourceState.kind !== "rated") continue;

      const resolved = await resolveTarget(target, film);
      if (!resolved.ok) {
        unresolved.push({
          site: target,
          target,
          imdbId,
          title,
          year,
          reason: resolved.reason,
        });
        continue;
      }
      if (isTargetRated(snapshots[target], resolved.ref, imdbId)) {
        alreadyRatedNative += 1;
        nativelyRated[target] = true;
        continue;
      }

      candidates.push({
        imdbId,
        title,
        year,
        target,
        source,
        normalized: sourceState.k,
        targetValue: writeValue(target, sourceState.k),
        targetRef: resolved.ref,
      });
    }

    const allRated = SITES.every(
      (site) => states[site].kind !== "missing" || nativelyRated[site],
    );
    if (allRated) {
      complete += 1;
      const ratings: Partial<Record<Site, number | "conflict">> = {};
      const known: number[] = [];
      let hasConflict = false;
      for (const site of SITES) {
        const state = states[site];
        if (state.kind === "rated") {
          ratings[site] = state.k;
          known.push(state.k);
        } else if (state.kind === "conflict") {
          ratings[site] = "conflict";
          hasConflict = true;
        }
      }
      if (hasConflict || new Set(known).size > 1) {
        differingComplete.push({ imdbId, title, year, ratings });
      }
    }
  }

  const siteIndex = (site: Site) => SITES.indexOf(site);
  candidates.sort((a, b) => {
    const bySite = siteIndex(a.target) - siteIndex(b.target);
    if (bySite !== 0) return bySite;
    if (a.title !== b.title) return a.title < b.title ? -1 : 1;
    const byYear = (a.year ?? 0) - (b.year ?? 0);
    if (byYear !== 0) return byYear;
    return a.imdbId.localeCompare(b.imdbId);
  });

  const perTargetPlanned = {
    letterboxd: 0,
    kinopoisk: 0,
    criticker: 0,
    imdb: 0,
  };
  const perSourcePlanned = {
    letterboxd: 0,
    kinopoisk: 0,
    criticker: 0,
    imdb: 0,
  };
  for (const candidate of candidates) {
    perTargetPlanned[candidate.target] += 1;
    perSourcePlanned[candidate.source] += 1;
  }

  const actions = candidates.slice(0, limit ?? candidates.length);
  return {
    actions,
    allPlannedCount: candidates.length,
    filmsConsidered: imdbIds.size,
    complete,
    differingComplete,
    alreadyRatedNative,
    perTargetPlanned,
    perSourcePlanned,
    conflicts,
    unresolved,
  };
}
