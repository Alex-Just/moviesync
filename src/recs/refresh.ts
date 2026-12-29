import type { ChromeSession } from "../browser.ts";
import type { Config } from "../config.ts";
import { InterruptedError } from "../errors.ts";
import { SITES, SITE_LABELS, type Site } from "../scales.ts";
import type { StateStore } from "../state.ts";
import type { RatedRow, SiteAdapter, SiteSnapshot } from "../types.ts";
import {
  applyCritickerLookup,
  applyMovieLensLookup,
  buildCandidatePool,
  type Candidate,
  finalizeCandidates,
  type LookupTarget,
  selectLookupTargets,
} from "./build.ts";
import type { RecsStore } from "./db.ts";
import { createRecsFetchers, type RecsFetchers } from "./fetch.ts";
import { titleIdFor } from "./identity.ts";
import { normalizeImdbId, normalizeTitle } from "./score.ts";
import type {
  CrLookupResult,
  LetterboxdSeed,
  LookupStats,
  MlLookupResult,
  RecSite,
  RefreshReport,
  RefreshTaskResult,
  SourceStatus,
  StoredSourceItem,
} from "./types.ts";

export interface ConsolidatedTitle {
  id: string;
  imdbId?: string;
  kind: "film" | "tv" | "unknown";
  title: string;
  originalTitle?: string;
  year?: number;
}

export interface ConsolidatedRating {
  titleId: string;
  rawValue: string;
  normalized: number;
  siteKey: string;
  siteRef?: Record<string, string>;
}

export interface ConsolidatedSnapshot {
  titles: ConsolidatedTitle[];
  ratings: ConsolidatedRating[];
}

function kindCompatible(a: string, b: string): boolean {
  return a === "unknown" || b === "unknown" || a === b;
}

function yearsMatch(a?: number, b?: number): boolean {
  return a === b;
}

interface RatingGroup {
  rows: RatedRow[];
  imdbId?: string;
  aliases: string[];
}

function groupAliases(group: RatingGroup): string[] {
  const out: string[] = [];
  for (const row of group.rows) {
    for (const title of [row.title, row.originalTitle]) {
      const normalized = normalizeTitle(title);
      if (normalized && !out.includes(normalized)) out.push(normalized);
    }
  }
  return out;
}

function groupKind(group: RatingGroup): "film" | "tv" | "unknown" {
  if (group.rows.some((row) => row.kind === "tv")) return "tv";
  if (group.rows.some((row) => row.kind === "film")) return "film";
  return "unknown";
}

function groupYear(group: RatingGroup): number | undefined {
  return group.rows.find((row) => row.year !== undefined)?.year;
}

/**
 * Collapse one site's snapshot rows into canonical titles + one rating per
 * title. Rows with the same IMDb ID group together; rows without one attach
 * to a matching title/year pair when kinds are compatible.
 */
export function consolidateSnapshot(
  snapshot: SiteSnapshot,
): ConsolidatedSnapshot {
  const groups: RatingGroup[] = [];
  const byImdb = new Map<string, RatingGroup>();
  const byAlias = new Map<string, RatingGroup[]>();

  const indexGroup = (group: RatingGroup): void => {
    for (const alias of groupAliases(group)) {
      let list = byAlias.get(alias);
      if (!list) {
        list = [];
        byAlias.set(alias, list);
      }
      if (!list.includes(group)) list.push(group);
    }
  };
  const findGroup = (row: RatedRow): RatingGroup | undefined => {
    const aliases = [row.title, row.originalTitle]
      .map((title) => normalizeTitle(title))
      .filter((alias) => alias !== "");
    for (const alias of aliases) {
      const list = byAlias.get(alias);
      if (!list) continue;
      for (const group of list) {
        if (!yearsMatch(groupYear(group), row.year)) continue;
        const kind = groupKind(group);
        if (!kindCompatible(kind, row.kind)) continue;
        return group;
      }
    }
    return undefined;
  };

  for (const row of snapshot.ratedRows) {
    const imdb = normalizeImdbId(row.imdbId);
    let group: RatingGroup | undefined;
    if (imdb) group = byImdb.get(imdb);
    if (!group) group = findGroup(row);
    if (!group) {
      group = { rows: [], aliases: [] };
      groups.push(group);
    }
    group.rows.push(row);
    if (imdb && !group.imdbId) {
      group.imdbId = imdb;
      byImdb.set(imdb, group);
    }
    indexGroup(group);
  }

  const titles: ConsolidatedTitle[] = [];
  const ratings: ConsolidatedRating[] = [];
  const seenTitleIds = new Set<string>();
  for (const group of groups) {
    const first = group.rows[0]!;
    const kind = groupKind(group);
    const title =
      group.rows.find((row) => row.title.trim() !== "")?.title.trim() ??
      first.nativeKey;
    const originalTitle = group.rows.find(
      (row) => row.originalTitle && row.originalTitle.trim() !== "",
    )?.originalTitle;
    const year = groupYear(group);
    const imdbId =
      group.imdbId ??
      normalizeImdbId(group.rows.find((row) => row.imdbId)?.imdbId);
    const titleId = titleIdFor({ imdbId, kind, title, year });
    if (seenTitleIds.has(titleId)) continue;
    seenTitleIds.add(titleId);
    const consolidatedTitle: ConsolidatedTitle = { id: titleId, kind, title };
    if (imdbId) consolidatedTitle.imdbId = imdbId;
    if (originalTitle) consolidatedTitle.originalTitle = originalTitle;
    if (year !== undefined) consolidatedTitle.year = year;
    titles.push(consolidatedTitle);
    const rating: ConsolidatedRating = {
      titleId,
      rawValue: String(first.rawValue),
      normalized: first.normalized,
      siteKey: first.nativeKey,
    };
    if (first.siteRef) rating.siteRef = first.siteRef;
    ratings.push(rating);
  }
  return { titles, ratings };
}

export interface RecsLimits {
  critickerOverall?: number;
  critickerRecent?: number;
  critickerFetch?: number;
  movielensOverall?: number;
  movielensRecent?: number;
  movielensFetch?: number;
  letterboxdSeeds?: number;
}

export interface RefreshDeps {
  session: ChromeSession;
  recs: RecsStore;
  state: StateStore;
  adapters: Record<Site, SiteAdapter>;
  config: Config;
  fetchers?: RecsFetchers;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (line: string) => void;
  limits?: RecsLimits;
  signal?: AbortSignal;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new InterruptedError("Interrupted");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runRecsRefresh(
  deps: RefreshDeps,
): Promise<RefreshReport> {
  const { recs, session, state, adapters, config } = deps;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? defaultSleep;
  const progress = deps.onProgress ?? (() => {});
  const fetchers = deps.fetchers ?? createRecsFetchers(session, { sleep, now });
  const limits = deps.limits ?? {};
  const signal = deps.signal;
  throwIfAborted(signal);

  const tasks: RefreshTaskResult[] = [];
  const previousStatuses = new Map<string, SourceStatus>(
    recs.listSourceStatuses().map((status) => [status.task, status]),
  );

  async function runCountedTask(
    task: string,
    fallbackCount: number,
    fn: () => Promise<number>,
  ): Promise<void> {
    const attemptAt = now().toISOString();
    try {
      throwIfAborted(signal);
      const itemCount = await fn();
      throwIfAborted(signal);
      const status: SourceStatus = {
        task,
        ok: true,
        lastAttemptAt: attemptAt,
        lastSuccessAt: attemptAt,
        itemCount,
      };
      recs.setSourceStatus(status);
      tasks.push({ task, ok: true, itemCount });
      progress(`  ${task}: ok (${itemCount})`);
    } catch (error) {
      if (error instanceof InterruptedError) throw error;
      const message = errorMessage(error);
      const previous = previousStatuses.get(task);
      const status: SourceStatus = {
        task,
        ok: false,
        lastAttemptAt: attemptAt,
        itemCount: previous?.itemCount ?? fallbackCount,
        error: message,
      };
      recs.setSourceStatus(status);
      tasks.push({
        task,
        ok: false,
        itemCount: status.itemCount,
        error: message,
      });
      progress(`  ${task}: failed — ${message}`);
    }
  }

  progress("Reading current ratings across all six sites…");
  for (const site of SITES) {
    throwIfAborted(signal);
    await runCountedTask(`ratings:${site}`, 0, async () => {
      const snapshot = await adapters[site].read(session, config, state);
      throwIfAborted(signal);
      const consolidated = consolidateSnapshot(snapshot);
      const at = now().toISOString();
      const changed = recs.transaction(() => {
        for (const title of consolidated.titles) recs.upsertTitle(title);
        return recs.replaceRatingsForSite(site, consolidated.ratings, at);
      });
      if (changed > 0)
        progress(
          `    ${SITE_LABELS[site]}: ${changed} rating change(s) recorded`,
        );
      return consolidated.ratings.length;
    });
  }

  progress("Fetching recommendation feeds…");
  const feedPlan: {
    site: RecSite;
    run: () => Promise<StoredSourceItem[]>;
  }[] = [
    { site: "movielens", run: () => fetchers.movieLensFeed() },
    { site: "criticker", run: () => fetchers.critickerFeed() },
    { site: "kinopoisk", run: () => fetchers.kinopoiskFeed() },
    { site: "imdb", run: () => fetchers.imdbFeed() },
    { site: "myshows", run: () => fetchers.myshowsFeed() },
    {
      site: "letterboxd",
      run: () => {
        const seeds: LetterboxdSeed[] = recs.getLetterboxdFavoriteSeeds(
          limits.letterboxdSeeds ?? 10,
        );
        return fetchers.letterboxdFeed(seeds);
      },
    },
  ];
  for (const entry of feedPlan) {
    throwIfAborted(signal);
    const fallbackCount = recs.listSourceItems(entry.site).length;
    await runCountedTask(`source:${entry.site}`, fallbackCount, async () => {
      const items = await entry.run();
      throwIfAborted(signal);
      const at = now().toISOString();
      recs.transaction(() => {
        recs.replaceSourceItems(entry.site, items, at);
      });
      return items.length;
    });
  }

  const profile = recs.getProfile();
  const pool = buildCandidatePool(recs.listSourceItems());

  async function runLookupPhase<T extends { found: boolean }>(params: {
    site: "criticker" | "movielens";
    overall: number;
    recent: number;
    fetchBudget: number;
    fetchOne: (target: LookupTarget) => Promise<T>;
    apply: (candidate: Candidate, result: T) => boolean;
    delayAfterFetchMs: number;
  }): Promise<LookupStats> {
    const stats: LookupStats = { targets: 0, cached: 0, fetched: 0, hits: 0 };
    const targets = selectLookupTargets(pool.candidates, params.site, {
      profile,
      now: now(),
      overall: params.overall,
      recent: params.recent,
    });
    stats.targets = targets.length;
    let failure: string | undefined;
    for (const target of targets) {
      throwIfAborted(signal);
      const cached = recs.getLookup<T>(target.cacheKey);
      if (cached !== undefined) {
        stats.cached += 1;
        if (params.apply(target.candidate, cached)) stats.hits += 1;
        continue;
      }
      if (stats.fetched >= params.fetchBudget) continue;
      try {
        const result = await params.fetchOne(target);
        recs.putLookup(target.cacheKey, result, now().toISOString());
        stats.fetched += 1;
        if (params.apply(target.candidate, result)) stats.hits += 1;
        if (params.delayAfterFetchMs > 0) await sleep(params.delayAfterFetchMs);
      } catch (error) {
        if (error instanceof InterruptedError) throw error;
        failure = errorMessage(error);
        break;
      }
    }
    const task = `lookup:${params.site}`;
    const at = now().toISOString();
    const previous = previousStatuses.get(task);
    const status: SourceStatus = {
      task,
      ok: failure === undefined,
      lastAttemptAt: at,
      itemCount:
        failure === undefined
          ? stats.hits
          : (previous?.itemCount ?? stats.hits),
    };
    if (failure === undefined) status.lastSuccessAt = at;
    else {
      status.error = failure;
      stats.error = failure;
    }
    recs.setSourceStatus(status);
    const taskResult: RefreshTaskResult = {
      task,
      ok: failure === undefined,
      itemCount: status.itemCount,
    };
    if (failure !== undefined) taskResult.error = failure;
    tasks.push(taskResult);
    progress(
      `  ${task}: ${failure === undefined ? "ok" : `failed — ${failure}`} (targets ${stats.targets}, cached ${stats.cached}, fetched ${stats.fetched}, hits ${stats.hits})`,
    );
    return stats;
  }

  progress("Enriching candidates with cached lookups…");
  const critickerStats = await runLookupPhase<CrLookupResult>({
    site: "criticker",
    overall: limits.critickerOverall ?? 108,
    recent: limits.critickerRecent ?? 60,
    fetchBudget: limits.critickerFetch ?? 120,
    fetchOne: (target) =>
      fetchers.critickerLookup(
        target.query,
        target.candidate.year,
        target.candidate.kind,
        target.candidate.aliases,
      ),
    apply: applyCritickerLookup,
    delayAfterFetchMs: 450,
  });
  const movielensStats = await runLookupPhase<MlLookupResult>({
    site: "movielens",
    overall: limits.movielensOverall ?? 90,
    recent: limits.movielensRecent ?? 54,
    fetchBudget: limits.movielensFetch ?? 90,
    fetchOne: (target) =>
      fetchers.movielensLookup(
        target.query,
        target.candidate.year,
        target.candidate.imdbId,
      ),
    apply: applyMovieLensLookup,
    delayAfterFetchMs: 100,
  });

  throwIfAborted(signal);
  const ratedRows = recs.listRatedTitleRefs();
  const final = finalizeCandidates(pool.candidates, {
    ratedRows,
    profile,
    now: now(),
  });
  const finishedAt = now().toISOString();
  recs.transaction(() => {
    recs.replaceRecommendations(final.records, finishedAt);
    recs.setMetaValue("last_refresh_at", finishedAt);
  });
  if (final.excluded > 0)
    progress(
      `  excluded ${final.excluded} candidate(s) already rated on a connected site`,
    );
  progress(
    `Saved ${final.records.length} recommendation(s) from ${final.candidates} candidate(s).`,
  );

  const failedTasks = tasks.filter((task) => !task.ok);
  if (failedTasks.length > 0) {
    progress(
      `${failedTasks.length} task(s) failed; previous data was kept for them.`,
    );
  }
  return {
    ok: failedTasks.length === 0,
    finishedAt,
    candidates: final.candidates,
    recommendations: final.records.length,
    excludedRated: final.excluded,
    tasks,
    failedTasks,
    lookups: { criticker: critickerStats, movielens: movielensStats },
  };
}
