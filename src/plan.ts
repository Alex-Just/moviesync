import {
  FILM_SITES,
  SITES,
  SITE_LABELS,
  SOURCE_PRIORITY,
  TV_SITES,
  TV_SOURCE_PRIORITY,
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

type PlanKind = "film" | "tv";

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
    snapshot.nativeKeys.has(ref.nativeKey) ||
    snapshot.filmsByImdb.has(imdbId) ||
    snapshot.tvByImdb.has(imdbId)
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
  const rows = [
    ...(snapshot.filmsByImdb.get(ref.imdbId) ?? []),
    ...(snapshot.tvByImdb.get(ref.imdbId) ?? []),
  ];
  if (rows.length > 0) {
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
  const customPriority = opts.priority;
  const limit = opts.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
    throw new RangeError(`limit must be a non-negative integer, got ${limit}`);
  }

  const candidates: AddAction[] = [];
  const plannedTargets = new Set<string>();
  const conflicts: UnresolvedItem[] = [];
  const unresolved: UnresolvedItem[] = [];
  let alreadyRatedNative = 0;

  async function planGroup(
    kind: PlanKind,
    sites: readonly Site[],
    groupPriority: readonly Site[],
    mapFor: (snapshot: SiteSnapshot) => Map<string, RatedRow[]>,
  ): Promise<{
    considered: number;
    complete: number;
    differing: DifferingFilm[];
  }> {
    const imdbIds = new Set<string>();
    for (const site of sites) {
      for (const imdbId of mapFor(snapshots[site]).keys()) imdbIds.add(imdbId);
    }
    const differing: DifferingFilm[] = [];
    let complete = 0;

    for (const imdbId of [...imdbIds].sort()) {
      const states = new Map<Site, SiteState>();
      const rowsBySite = new Map<Site, RatedRow[]>();
      for (const site of sites) {
        const rows = mapFor(snapshots[site]).get(imdbId) ?? [];
        rowsBySite.set(site, rows);
        states.set(site, siteState(rows));
      }

      const metaSite =
        groupPriority.find((site) => (rowsBySite.get(site)?.length ?? 0) > 0) ??
        sites.find((site) => (rowsBySite.get(site)?.length ?? 0) > 0);
      const metaRow = metaSite ? rowsBySite.get(metaSite)?.[0] : undefined;
      if (!metaSite || !metaRow) continue;
      const metaRows = rowsBySite.get(metaSite) ?? [];
      const title = metaRow.title;
      const year = metaRows.find((row) => row.year !== undefined)?.year;
      const originalTitle = metaRows.find(
        (row) => row.originalTitle,
      )?.originalTitle;
      const query: FilmQuery = { imdbId, title, originalTitle, year };
      if (kind === "tv") query.kind = "tv";

      for (const site of sites) {
        const state = states.get(site);
        if (state?.kind === "conflict") {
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

      const nativelyRated = new Set<Site>();
      for (const target of sites) {
        if (states.get(target)?.kind !== "missing") continue;

        // A target that already has this exact IMDb ID under the other kind
        // (for example IMDb files a title as TV while Kinopoisk files it as a
        // film) is already rated; never add a duplicate row.
        const otherKindRows =
          kind === "tv"
            ? snapshots[target].filmsByImdb.get(imdbId)
            : snapshots[target].tvByImdb.get(imdbId);
        if ((otherKindRows?.length ?? 0) > 0) {
          alreadyRatedNative += 1;
          nativelyRated.add(target);
          continue;
        }

        const source = groupPriority.find(
          (site) => states.get(site)?.kind === "rated",
        );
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
        const sourceState = states.get(source);
        if (sourceState?.kind !== "rated") continue;

        // A title misclassified as film on one site and TV on another must
        // never produce two additions for the same target and IMDb ID.
        const targetKey = `${target}:${imdbId}`;
        if (plannedTargets.has(targetKey)) continue;

        const resolved = await resolveTarget(target, query);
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
          nativelyRated.add(target);
          continue;
        }

        const action: AddAction = {
          imdbId,
          title,
          year,
          target,
          source,
          normalized: sourceState.k,
          targetValue: writeValue(target, sourceState.k),
          targetRef: resolved.ref,
        };
        if (kind === "tv") action.kind = "tv";
        plannedTargets.add(targetKey);
        candidates.push(action);
      }

      const allRated = sites.every(
        (site) =>
          states.get(site)?.kind !== "missing" || nativelyRated.has(site),
      );
      if (allRated) {
        complete += 1;
        const ratings: Partial<Record<Site, number | "conflict">> = {};
        const known: number[] = [];
        let hasConflict = false;
        for (const site of sites) {
          const state = states.get(site);
          if (state?.kind === "rated") {
            ratings[site] = state.k;
            known.push(state.k);
          } else if (state?.kind === "conflict") {
            ratings[site] = "conflict";
            hasConflict = true;
          }
        }
        if (hasConflict || new Set(known).size > 1) {
          differing.push({ imdbId, title, year, ratings });
        }
      }
    }

    return { considered: imdbIds.size, complete, differing };
  }

  const filmPriority = customPriority
    ? customPriority.filter((site) => FILM_SITES.includes(site))
    : SOURCE_PRIORITY;
  const effectiveFilmPriority =
    filmPriority.length > 0 ? filmPriority : SOURCE_PRIORITY;
  const filteredTvPriority = customPriority?.filter((site) =>
    TV_SITES.includes(site),
  );
  const tvPriority = filteredTvPriority?.length
    ? filteredTvPriority
    : TV_SOURCE_PRIORITY;
  const filmGroup = await planGroup(
    "film",
    FILM_SITES,
    effectiveFilmPriority,
    (snapshot) => snapshot.filmsByImdb,
  );
  const tvGroup = await planGroup(
    "tv",
    TV_SITES,
    tvPriority,
    (snapshot) => snapshot.tvByImdb,
  );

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
    movielens: 0,
    myshows: 0,
  };
  const perSourcePlanned = {
    letterboxd: 0,
    kinopoisk: 0,
    criticker: 0,
    imdb: 0,
    movielens: 0,
    myshows: 0,
  };
  for (const candidate of candidates) {
    perTargetPlanned[candidate.target] += 1;
    perSourcePlanned[candidate.source] += 1;
  }

  const actions = candidates.slice(0, limit ?? candidates.length);
  return {
    actions,
    allPlannedCount: candidates.length,
    filmsConsidered: filmGroup.considered,
    tvConsidered: tvGroup.considered,
    complete: filmGroup.complete,
    tvComplete: tvGroup.complete,
    differingComplete: filmGroup.differing,
    differingTvComplete: tvGroup.differing,
    alreadyRatedNative,
    perTargetPlanned,
    perSourcePlanned,
    conflicts,
    unresolved,
  };
}
