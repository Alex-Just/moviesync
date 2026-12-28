import {
  buildRatedTitleIndex,
  isRatedCandidate,
  localTitleId,
  lookupQueryFor,
} from "./identity.ts";
import {
  historyAffinityFor,
  normalizeImdbId,
  normalizeTitle,
  scoreRecommendation,
} from "./score.ts";
import type {
  CrFeedItem,
  CrLookupResult,
  CrSignal,
  HistoryProfile,
  ImdbFeedItem,
  ImdbSignal,
  KpFeedItem,
  KpSignal,
  LbFeedItem,
  MlFeedItem,
  MlLookupResult,
  MlSignal,
  MsFeedItem,
  MsSignal,
  RatedTitleRef,
  RecKind,
  RecSignals,
  RecSite,
  RecommendationRecord,
  RecTitleMeta,
  StoredSourceItem,
} from "./types.ts";

export interface Candidate {
  key: string;
  imdbId?: string;
  title: string;
  originalTitle?: string;
  year?: number;
  kind?: RecKind;
  signals: RecSignals;
  genres: string[];
  countries: string[];
  plot: string;
  posterUrl?: string;
  runtime?: number;
  aliases: string[];
}

function mergeKind(a?: RecKind, b?: RecKind): RecKind | undefined {
  if (a === "tv" || b === "tv") return "tv";
  if (a === "film" || b === "film") return "film";
  return undefined;
}

function mergeGenres(target: string[], incoming: string[]): void {
  const seen = new Set(target.map((genre) => genre.toLowerCase()));
  for (const raw of incoming) {
    const genre = raw.trim();
    if (!genre) continue;
    const lower = genre.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    target.push(genre);
  }
}

function mergeCountries(target: string[], incoming: string[]): void {
  const seen = new Set(target.map((country) => country.toLowerCase()));
  for (const raw of incoming) {
    const country = raw.trim();
    if (!country) continue;
    const lower = country.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    target.push(country);
  }
}

function tmdbPoster(posterPath?: string): string | undefined {
  if (!posterPath) return undefined;
  if (/^https?:\/\//i.test(posterPath)) return posterPath;
  const suffix = posterPath.startsWith("/") ? posterPath : `/${posterPath}`;
  return `https://image.tmdb.org/t/p/w342${suffix}`;
}

function kindsCompatible(a?: RecKind, b?: RecKind): boolean {
  return a === undefined || b === undefined || a === b;
}

function yearDistance(a?: number, b?: number): number {
  if (a === undefined || b === undefined) return 2;
  if (a === b) return 0;
  if (Math.abs(a - b) <= 1) return 1;
  return Number.POSITIVE_INFINITY;
}

/** Candidate pool with normalized-title alias matching across sites. */
export class CandidatePool {
  candidates: Candidate[] = [];
  private byKey = new Map<string, Candidate>();
  private byImdb = new Map<string, Candidate>();
  private byAlias = new Map<string, Candidate[]>();

  addAliases(candidate: Candidate, titles: (string | undefined)[]): void {
    const seen = new Set<string>();
    for (const raw of titles) {
      const title = raw?.trim();
      if (!title) continue;
      const normalized = normalizeTitle(title);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      let list = this.byAlias.get(normalized);
      if (!list) {
        list = [];
        this.byAlias.set(normalized, list);
      }
      if (!list.includes(candidate)) list.push(candidate);
      if (
        !candidate.aliases.some((alias) => normalizeTitle(alias) === normalized)
      ) {
        candidate.aliases.push(title);
      }
    }
  }

  ensure(key: string): Candidate {
    const existing = this.byKey.get(key);
    if (existing) return existing;
    const candidate: Candidate = {
      key,
      title: "",
      signals: {},
      genres: [],
      countries: [],
      plot: "",
      aliases: [],
    };
    this.candidates.push(candidate);
    this.byKey.set(key, candidate);
    return candidate;
  }

  ensureWithImdb(imdb: string | undefined, key: string): Candidate {
    const normalized = normalizeImdbId(imdb);
    if (normalized) {
      const existing = this.byImdb.get(normalized);
      if (existing) return existing;
      const candidate = this.ensure(key);
      candidate.imdbId = candidate.imdbId ?? normalized;
      this.byImdb.set(normalized, candidate);
      return candidate;
    }
    return this.ensure(key);
  }

  setImdb(candidate: Candidate, imdb: string | undefined): void {
    const normalized = normalizeImdbId(imdb);
    if (!normalized) return;
    const existing = this.byImdb.get(normalized);
    if (existing && existing !== candidate) return;
    candidate.imdbId = candidate.imdbId ?? normalized;
    this.byImdb.set(normalized, candidate);
  }

  find(
    titles: (string | undefined)[],
    year?: number,
    kind?: RecKind,
  ): Candidate | undefined {
    let best: Candidate | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    const seen = new Set<Candidate>();
    for (const title of titles) {
      const normalized = normalizeTitle(title);
      if (!normalized) continue;
      const list = this.byAlias.get(normalized);
      if (!list) continue;
      for (const candidate of list) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        if (!kindsCompatible(candidate.kind, kind)) continue;
        const distance = yearDistance(candidate.year, year);
        if (!Number.isFinite(distance)) continue;
        if (distance < bestDistance) {
          best = candidate;
          bestDistance = distance;
        }
      }
    }
    return best;
  }
}

function makeSignalMl(item: MlFeedItem): MlSignal {
  const signal: MlSignal = {
    title: item.title,
    movieId: item.movieId,
    prediction: item.prediction,
    fallback: item.fallback,
    blend: item.blend,
    genres: [...item.genres],
    plot: item.plot,
    url: `https://movielens.org/movies/${encodeURIComponent(item.movieId)}`,
  };
  if (item.originalTitle) signal.originalTitle = item.originalTitle;
  if (item.year !== undefined) signal.year = item.year;
  const imdb = normalizeImdbId(item.imdb);
  if (imdb) signal.imdb = imdb;
  if (item.avg !== undefined) signal.avg = item.avg;
  if (item.numRatings !== undefined) signal.numRatings = item.numRatings;
  if (item.posterPath) signal.posterPath = item.posterPath;
  if (item.runtime !== undefined) signal.runtime = item.runtime;
  if (item.rank !== undefined) signal.rank = item.rank;
  if (item.section) signal.section = item.section;
  return signal;
}

function applyMl(pool: CandidatePool, item: MlFeedItem): void {
  const imdb = normalizeImdbId(item.imdb);
  const candidate = pool.ensureWithImdb(imdb, imdb ?? `ml:${item.movieId}`);
  pool.setImdb(candidate, imdb);
  if (!candidate.title && item.title) candidate.title = item.title;
  if (!candidate.originalTitle && item.originalTitle)
    candidate.originalTitle = item.originalTitle;
  if (candidate.year === undefined && item.year !== undefined)
    candidate.year = item.year;
  if (!candidate.signals.ml) candidate.signals.ml = makeSignalMl(item);
  mergeGenres(candidate.genres, item.genres);
  if (!candidate.plot && item.plot) candidate.plot = item.plot;
  if (!candidate.posterUrl && item.posterPath)
    candidate.posterUrl = tmdbPoster(item.posterPath);
  if (candidate.runtime === undefined && item.runtime !== undefined)
    candidate.runtime = item.runtime;
  pool.addAliases(candidate, [item.title, item.originalTitle]);
}

function makeSignalImdb(item: ImdbFeedItem): ImdbSignal {
  const signal: ImdbSignal = {
    rank: item.rank,
    tt: item.tt,
    title: item.title,
    genres: [...item.genres],
    url: item.url ?? `https://www.imdb.com/title/${item.tt}/`,
  };
  if (item.rating !== undefined) signal.rating = item.rating;
  if (item.votes !== undefined) signal.votes = item.votes;
  if (item.image) signal.image = item.image;
  if (item.imdbType) signal.imdbType = item.imdbType;
  if (item.description) signal.description = item.description;
  return signal;
}

function applyImdb(pool: CandidatePool, item: ImdbFeedItem): void {
  const imdb = normalizeImdbId(item.tt);
  const key = imdb ? `i:${imdb}` : `imdb:${item.tt}`;
  const candidate = pool.ensureWithImdb(imdb, key);
  pool.setImdb(candidate, imdb);
  if (!candidate.title && item.title) candidate.title = item.title;
  if (candidate.year === undefined && item.year !== undefined)
    candidate.year = item.year;
  candidate.kind = mergeKind(candidate.kind, item.kind);
  if (!candidate.signals.imdb) candidate.signals.imdb = makeSignalImdb(item);
  mergeGenres(candidate.genres, item.genres);
  if (!candidate.plot && item.description) candidate.plot = item.description;
  if (!candidate.posterUrl && item.image) candidate.posterUrl = item.image;
  pool.addAliases(candidate, [item.title]);
}

function makeSignalKp(item: KpFeedItem, url: string): KpSignal {
  const signal: KpSignal = {
    rank: item.rank,
    kpId: item.kpId,
    title: item.title,
    url,
  };
  if (item.rating !== undefined) signal.rating = item.rating;
  if (item.countries && item.countries.length > 0) {
    signal.countries = [...item.countries];
  }
  return signal;
}

function applyKp(pool: CandidatePool, item: KpFeedItem): void {
  const titles = [item.title, item.originalTitle];
  let candidate =
    pool.find(titles, item.year, item.kind) ??
    pool.find(titles, item.year, undefined);
  if (!candidate) {
    candidate = pool.ensure(`kp:${item.kpId}`);
    candidate.title = item.originalTitle ?? item.title;
    if (item.originalTitle) candidate.originalTitle = item.originalTitle;
    candidate.year = item.year;
  }
  candidate.kind = mergeKind(candidate.kind, item.kind);
  if (candidate.year === undefined && item.year !== undefined)
    candidate.year = item.year;
  const url = item.url ?? `https://www.kinopoisk.ru/series/${item.kpId}/`;
  if (!candidate.signals.kp) candidate.signals.kp = makeSignalKp(item, url);
  if (item.countries) mergeCountries(candidate.countries, item.countries);
  pool.addAliases(candidate, titles);
}

function makeSignalMs(item: MsFeedItem): MsSignal {
  const signal: MsSignal = {
    rank: item.rank,
    percent: item.percent,
    showId: item.showId,
    title: item.title,
    genres: [...item.genres],
    url: item.url,
  };
  if (item.rating !== undefined) signal.rating = item.rating;
  if (item.voted !== undefined) signal.voted = item.voted;
  if (item.image) signal.image = item.image;
  return signal;
}

function applyMyshows(pool: CandidatePool, item: MsFeedItem): void {
  const titles = [item.title, item.titleOriginal];
  let candidate =
    pool.find(titles, item.year, "tv") ??
    pool.find(titles, item.year, undefined);
  if (!candidate) {
    candidate = pool.ensure(`ms:${item.showId}`);
    candidate.title = item.title;
    if (item.titleOriginal) candidate.originalTitle = item.titleOriginal;
    candidate.year = item.year;
  }
  candidate.kind = mergeKind(candidate.kind, "tv");
  if (candidate.year === undefined && item.year !== undefined)
    candidate.year = item.year;
  mergeGenres(candidate.genres, item.genres);
  if (!candidate.posterUrl && item.image) candidate.posterUrl = item.image;
  if (!candidate.signals.ms) candidate.signals.ms = makeSignalMs(item);
  pool.addAliases(candidate, titles);
}

function applyCritickerFeed(pool: CandidatePool, item: CrFeedItem): void {
  let candidate =
    pool.find([item.title], item.year, item.kind) ??
    pool.find([item.title], item.year, undefined);
  if (!candidate) {
    candidate = pool.ensure(`cr:${item.url}`);
    candidate.title = item.title;
    candidate.year = item.year;
    candidate.kind = item.kind;
  }
  candidate.kind = mergeKind(candidate.kind, item.kind);
  if (candidate.year === undefined && item.year !== undefined)
    candidate.year = item.year;
  if (!candidate.posterUrl && item.poster) candidate.posterUrl = item.poster;
  if (!candidate.signals.cr) {
    candidate.signals.cr = { psi: item.psi, url: item.url };
  }
  pool.addAliases(candidate, [item.title]);
}

function applyLetterboxdFeed(pool: CandidatePool, item: LbFeedItem): void {
  const candidate =
    pool.find([item.title], item.year, "film") ??
    pool.find([item.title], item.year, undefined);
  if (!candidate) return;
  if (!candidate.signals.lb || item.score > candidate.signals.lb.score) {
    candidate.signals.lb = {
      slug: item.slug,
      title: item.title,
      score: item.score,
      hits: item.hits,
      url: `https://letterboxd.com/film/${item.slug}/`,
    };
    if (item.year !== undefined) candidate.signals.lb.year = item.year;
  }
}

function payloadOf<T>(item: StoredSourceItem): T {
  return item.payload as T;
}

/**
 * Build the candidate pool from stored source items: ML and IMDb first
 * (IMDb IDs), then KP/MyShows/Criticker attach by normalized title+year,
 * then Letterboxd Similar Films scores attach to existing candidates.
 */
export function buildCandidatePool(items: StoredSourceItem[]): CandidatePool {
  const pool = new CandidatePool();
  const bySite = new Map<RecSite, StoredSourceItem[]>();
  for (const item of items) {
    const list = bySite.get(item.site) ?? [];
    list.push(item);
    bySite.set(item.site, list);
  }
  for (const item of bySite.get("movielens") ?? []) {
    applyMl(pool, payloadOf<MlFeedItem>(item));
  }
  for (const item of bySite.get("imdb") ?? []) {
    applyImdb(pool, payloadOf<ImdbFeedItem>(item));
  }
  for (const item of bySite.get("kinopoisk") ?? []) {
    applyKp(pool, payloadOf<KpFeedItem>(item));
  }
  for (const item of bySite.get("myshows") ?? []) {
    applyMyshows(pool, payloadOf<MsFeedItem>(item));
  }
  for (const item of bySite.get("criticker") ?? []) {
    applyCritickerFeed(pool, payloadOf<CrFeedItem>(item));
  }
  for (const item of bySite.get("letterboxd") ?? []) {
    applyLetterboxdFeed(pool, payloadOf<LbFeedItem>(item));
  }
  return pool;
}

export interface LookupTarget {
  candidate: Candidate;
  query: string;
  cacheKey: string;
  preliminary: number;
}

export function critickerLookupKey(query: string, year?: number): string {
  // v2 retries misses cached before lookup matched candidate title aliases.
  return `criticker:v2:${normalizeTitle(query)}|${year ?? ""}`;
}

export function movielensLookupKey(
  query: string,
  year: number | undefined,
  imdbId?: string,
): string {
  const imdb = normalizeImdbId(imdbId);
  if (imdb) return `movielens:imdb:${imdb}`;
  return `movielens:${normalizeTitle(query)}|${year ?? ""}`;
}

export function candidateLookupQuery(candidate: Candidate): string | undefined {
  return lookupQueryFor([
    candidate.originalTitle,
    candidate.title,
    ...candidate.aliases,
  ]);
}

export interface SelectLookupOptions {
  profile?: HistoryProfile;
  now: Date;
  overall: number;
  recent: number;
}

/** Prefer strong overall candidates plus recent ones, bounded in total. */
export function selectLookupTargets(
  candidates: Candidate[],
  site: "criticker" | "movielens",
  options: SelectLookupOptions,
): LookupTarget[] {
  const currentYear = options.now.getUTCFullYear();
  const recentCutoff = currentYear - 5;
  const entries: LookupTarget[] = [];
  for (const candidate of candidates) {
    if (site === "criticker" && candidate.signals.cr) continue;
    if (site === "movielens" && candidate.signals.ml) continue;
    if (site === "movielens" && candidate.kind === "tv") continue;
    const query = candidateLookupQuery(candidate);
    if (!query) continue;
    const scored = scoreRecommendation(
      candidate.signals,
      options.profile
        ? {
            profile: options.profile,
            kind: candidate.kind ?? "film",
            year: candidate.year,
          }
        : undefined,
    );
    entries.push({
      candidate,
      query,
      cacheKey:
        site === "criticker"
          ? critickerLookupKey(query, candidate.year)
          : movielensLookupKey(query, candidate.year, candidate.imdbId),
      preliminary: scored?.rankScore ?? 0,
    });
  }
  entries.sort(
    (a, b) =>
      b.preliminary - a.preliminary ||
      a.candidate.title.localeCompare(b.candidate.title) ||
      a.candidate.key.localeCompare(b.candidate.key),
  );
  const selected: LookupTarget[] = [];
  const seen = new Set<Candidate>();
  const fill = (pool: LookupTarget[], rawQuota: number): void => {
    const quota = Math.max(0, rawQuota);
    if (quota === 0) return;
    const films = pool.filter((entry) => entry.candidate.kind !== "tv");
    const tv = pool.filter((entry) => entry.candidate.kind === "tv");
    const useBalance =
      quota >= 2 &&
      films.length >= Math.min(3, quota) &&
      tv.length >= Math.min(3, quota);
    let added = 0;
    const take = (entry: LookupTarget | undefined): void => {
      if (!entry || added >= quota || seen.has(entry.candidate)) return;
      seen.add(entry.candidate);
      selected.push(entry);
      added += 1;
    };
    if (!useBalance) {
      for (const entry of pool) {
        if (added >= quota) break;
        take(entry);
      }
      return;
    }
    // Interleave film and TV targets so one kind does not crowd the other
    // out of the bounded Criticker PSI enrichment budget.
    let fi = 0;
    let ti = 0;
    while (added < quota && (fi < films.length || ti < tv.length)) {
      while (fi < films.length) {
        const entry = films[fi];
        fi += 1;
        if (!seen.has(entry!.candidate)) {
          take(entry);
          break;
        }
      }
      if (added >= quota) break;
      while (ti < tv.length) {
        const entry = tv[ti];
        ti += 1;
        if (!seen.has(entry!.candidate)) {
          take(entry);
          break;
        }
      }
    }
  };
  fill(entries, options.overall);
  fill(
    entries.filter(
      (entry) =>
        entry.candidate.year !== undefined &&
        entry.candidate.year >= recentCutoff,
    ),
    options.recent,
  );
  return selected;
}

export function applyCritickerLookup(
  candidate: Candidate,
  result: CrLookupResult,
): boolean {
  if (!result.found || result.psi === undefined) return false;
  if (!candidate.signals.cr) {
    const signal: CrSignal = { psi: result.psi };
    if (result.url) signal.url = result.url;
    candidate.signals.cr = signal;
  }
  if (result.kind) candidate.kind = mergeKind(candidate.kind, result.kind);
  return true;
}

export function applyMovieLensLookup(
  candidate: Candidate,
  result: MlLookupResult,
): boolean {
  if (!result.found || !result.item) return false;
  const item = result.item;
  if (!candidate.signals.ml) candidate.signals.ml = makeSignalMl(item);
  const imdb = normalizeImdbId(item.imdb);
  if (imdb && !candidate.imdbId) candidate.imdbId = imdb;
  if (!candidate.originalTitle && item.originalTitle)
    candidate.originalTitle = item.originalTitle;
  if (candidate.year === undefined && item.year !== undefined)
    candidate.year = item.year;
  mergeGenres(candidate.genres, item.genres);
  if (!candidate.plot && item.plot) candidate.plot = item.plot;
  if (!candidate.posterUrl && item.posterPath)
    candidate.posterUrl = tmdbPoster(item.posterPath);
  if (candidate.runtime === undefined && item.runtime !== undefined)
    candidate.runtime = item.runtime;
  return true;
}

function compareRecords(
  a: RecommendationRecord,
  b: RecommendationRecord,
): number {
  return (
    b.rankScore - a.rankScore ||
    b.score - a.score ||
    (b.quality ?? -1) - (a.quality ?? -1) ||
    a.title.title.localeCompare(b.title.title) ||
    a.title.id.localeCompare(b.title.id)
  );
}

export interface FinalizeResult {
  records: RecommendationRecord[];
  excluded: number;
  candidates: number;
}

export function finalizeCandidates(
  candidates: Candidate[],
  options: {
    ratedRows: RatedTitleRef[];
    profile?: HistoryProfile;
    now: Date;
  },
): FinalizeResult {
  const index = buildRatedTitleIndex(options.ratedRows);
  const updatedAt = options.now.toISOString();
  const byId = new Map<string, RecommendationRecord>();
  let excluded = 0;
  for (const candidate of candidates) {
    const title = candidate.title.trim();
    if (!title) continue;
    const kind: RecKind = candidate.kind ?? "film";
    const imdbId = normalizeImdbId(
      candidate.imdbId ??
        candidate.signals.ml?.imdb ??
        candidate.signals.imdb?.tt,
    );
    const titleId = imdbId ?? localTitleId(kind, title, candidate.year);
    const aliases = [
      ...candidate.aliases,
      title,
      candidate.originalTitle ?? "",
    ];
    if (
      isRatedCandidate(index, {
        titleId,
        imdbId,
        aliases,
        year: candidate.year,
      })
    ) {
      excluded += 1;
      continue;
    }
    // Criticker PSI and Letterboxd Similar Films only amplify a candidate
    // that already has a direct personal signal (MovieLens, Kinopoisk,
    // IMDb Top Picks or MyShows). A lone PSI/similarity score does not make
    // a recommendation on its own.
    if (
      !candidate.signals.ml &&
      !candidate.signals.kp &&
      !candidate.signals.imdb &&
      !candidate.signals.ms
    ) {
      continue;
    }
    const scored = scoreRecommendation(
      candidate.signals,
      options.profile
        ? { profile: options.profile, kind, year: candidate.year }
        : undefined,
    );
    if (!scored) continue;
    const meta: RecTitleMeta = {
      id: titleId,
      title,
      kind,
      genres: candidate.genres.slice(0, 8),
      plot: candidate.plot,
    };
    if (candidate.countries.length > 0) {
      meta.countries = candidate.countries.slice(0, 8);
    }
    if (candidate.originalTitle && candidate.originalTitle !== title)
      meta.originalTitle = candidate.originalTitle;
    if (candidate.year !== undefined) meta.year = candidate.year;
    if (imdbId) meta.imdbId = imdbId;
    if (candidate.posterUrl) meta.posterUrl = candidate.posterUrl;
    if (candidate.runtime !== undefined) meta.runtime = candidate.runtime;
    const record: RecommendationRecord = {
      title: meta,
      signals: candidate.signals,
      ...scored,
      updatedAt,
    };
    const affinity = historyAffinityFor(options.profile, kind, candidate.year);
    if (affinity !== undefined) record.historyAffinity = affinity;
    const existing = byId.get(titleId);
    if (!existing || compareRecords(record, existing) < 0) {
      byId.set(titleId, record);
    }
  }
  const records = [...byId.values()].sort(compareRecords);
  return { records, excluded, candidates: candidates.length };
}
