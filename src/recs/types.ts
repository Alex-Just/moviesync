import type { Site } from "../scales.ts";

export type RecKind = "film" | "tv";

/** Sites that can contribute recommendations or recommendation signals. */
export type RecSite = Site;

export const REC_SITES: readonly RecSite[] = [
  "movielens",
  "criticker",
  "kinopoisk",
  "imdb",
  "myshows",
  "letterboxd",
];

export const REC_SITE_LABELS: Record<RecSite, string> = {
  letterboxd: "Letterboxd",
  kinopoisk: "Kinopoisk",
  criticker: "Criticker",
  imdb: "IMDb",
  movielens: "MovieLens",
  myshows: "MyShows",
};

/** Bit flags for filtering by recommending site. */
export const REC_SITE_BITS: Record<RecSite, number> = {
  movielens: 1 << 0,
  criticker: 1 << 1,
  kinopoisk: 1 << 2,
  imdb: 1 << 3,
  myshows: 1 << 4,
  letterboxd: 1 << 5,
};

export interface MlSignal {
  title: string;
  originalTitle?: string;
  year?: number;
  movieId: string;
  imdb?: string;
  prediction: number;
  fallback: number;
  blend: number;
  avg?: number;
  numRatings?: number;
  genres: string[];
  plot: string;
  posterPath?: string;
  runtime?: number;
  rank?: number;
  section?: string;
  url?: string;
}

export interface CrSignal {
  psi: number;
  url?: string;
}

export interface CrFeedItem {
  title: string;
  year?: number;
  kind: RecKind;
  psi: number;
  url: string;
  poster?: string;
}

export interface KpSignal {
  rank: number;
  kpId: string;
  title: string;
  rating?: number;
  countries?: string[];
  url?: string;
}

export interface ImdbSignal {
  rank: number;
  tt: string;
  title: string;
  rating?: number;
  votes?: number;
  image?: string;
  imdbType?: string;
  genres: string[];
  description?: string;
  url?: string;
}

export interface MsSignal {
  rank: number;
  percent: number;
  showId: string;
  title: string;
  rating?: number;
  voted?: number;
  image?: string;
  genres: string[];
  url?: string;
}

export interface LbHit {
  seed: string;
  seedSlug: string;
  rank: number;
  slug: string;
  title: string;
  year?: number;
}

export interface LbSignal {
  slug: string;
  title: string;
  year?: number;
  score: number;
  hits: LbHit[];
  url?: string;
}

export interface RecSignals {
  ml?: MlSignal;
  cr?: CrSignal;
  kp?: KpSignal;
  imdb?: ImdbSignal;
  ms?: MsSignal;
  lb?: LbSignal;
}

export interface RecTitleMeta {
  id: string;
  title: string;
  originalTitle?: string;
  year?: number;
  kind: RecKind;
  imdbId?: string;
  justwatchUrl?: string;
  genres: string[];
  countries?: string[];
  plot: string;
  posterUrl?: string;
  runtime?: number;
}

export interface ScoredTitle {
  rankScore: number;
  score: number;
  baseScore: number;
  quality?: number;
  sourceCount: number;
  baseSourceCount: number;
}

export interface RecommendationRecord extends ScoredTitle {
  title: RecTitleMeta;
  signals: RecSignals;
  historyAffinity?: number;
  updatedAt: string;
}

/** Source item payloads saved by refresh and later merged into candidates. */

export interface MlFeedItem {
  movieId: string;
  title: string;
  originalTitle?: string;
  year?: number;
  imdb?: string;
  prediction: number;
  fallback: number;
  blend: number;
  avg?: number;
  numRatings?: number;
  genres: string[];
  plot: string;
  posterPath?: string;
  runtime?: number;
  rank?: number;
  section?: string;
}

export interface KpFeedItem {
  rank: number;
  kpId: string;
  title: string;
  originalTitle?: string;
  year?: number;
  kind: RecKind;
  rating?: number;
  countries?: string[];
  url?: string;
}

export interface ImdbFeedItem extends ImdbSignal {
  year?: number;
  kind: RecKind;
}

export interface MsFeedItem extends MsSignal {
  titleOriginal?: string;
  year?: number;
}

export interface LbFeedItem {
  slug: string;
  title: string;
  year?: number;
  score: number;
  hits: LbHit[];
}

export interface StoredSourceItem {
  site: RecSite;
  itemKey: string;
  title: string;
  originalTitle?: string;
  year?: number;
  kind?: RecKind;
  imdbId?: string;
  payload: unknown;
  fetchedAt: string;
}

/** Parser-level resolve result for MovieLens / Criticker lookups. */
export interface MlLookupResult {
  found: boolean;
  item?: MlFeedItem & { matchedYear?: number; matchedTitle?: string };
}

export interface CrLookupResult {
  found: boolean;
  psi?: number;
  url?: string;
  matchedTitle?: string;
  matchedYear?: number;
  kind?: RecKind;
}

export interface SourceStatus {
  task: string;
  ok: boolean;
  lastAttemptAt: string;
  lastSuccessAt?: string;
  itemCount: number;
  error?: string;
}

export interface LetterboxdSeed {
  titleId: string;
  title: string;
  year?: number;
  normalized: number;
  slug: string;
}

export interface RatedTitleRef {
  titleId: string;
  imdbId?: string;
  title: string;
  originalTitle?: string;
  year?: number;
  kind: string;
}

export interface RefreshTaskResult {
  task: string;
  ok: boolean;
  itemCount: number;
  error?: string;
}

export interface LookupStats {
  targets: number;
  cached: number;
  fetched: number;
  hits: number;
  error?: string;
}

export interface RefreshReport {
  ok: boolean;
  finishedAt: string;
  candidates: number;
  recommendations: number;
  excludedRated: number;
  tasks: RefreshTaskResult[];
  failedTasks: RefreshTaskResult[];
  lookups: {
    criticker: LookupStats;
    movielens: LookupStats;
  };
}

export interface RatingRow {
  site: Site;
  titleId: string;
  rawValue: string;
  normalized: number;
  observedAt: string;
  siteKey: string;
  siteRef?: Record<string, string>;
}

export interface ProfileRatingInput {
  titleId: string;
  site: Site;
  normalized: number;
  kind?: string;
  year?: number;
  title?: string;
}

export interface DecadeStat {
  decade: number;
  count: number;
  avg: number;
}

export interface KindDecadeStat extends DecadeStat {
  kind: RecKind;
}

export interface HistoryProfile {
  totalTitles: number;
  totalRatings: number;
  overallAverage?: number;
  siteCounts: { site: Site; count: number; average?: number }[];
  kindCounts: { film: number; tv: number; unknown: number };
  ratingDistribution: { score: number; count: number }[];
  decades: DecadeStat[];
  kindDecades: KindDecadeStat[];
}

export type RecSort =
  | "score"
  | "year_desc"
  | "year_asc"
  | "title"
  | "community"
  | "sources";

export type VotesSource = "any" | "imdb" | "movielens" | "myshows";

export interface RecommendationsQuery {
  q?: string;
  kind?: RecKind;
  /** Exclusive lower year bound (legacy). */
  after?: number;
  /** Exclusive upper year bound (legacy). */
  before?: number;
  /** Exact production year. */
  year?: number;
  /** Inclusive lower year bound. */
  yearFrom?: number;
  /** Inclusive upper year bound. */
  yearTo?: number;
  /** Decade start, e.g. 1990 for 1990–1999. */
  decade?: number;
  /** Legacy single-genre include filter. */
  genre?: string;
  /** Multi-genre include filter, matched case-insensitively. */
  genres?: string[];
  genreMode?: "any" | "all";
  excludeGenres?: string[];
  /** Production countries from Kinopoisk cards; any listed country matches. */
  countries?: string[];
  excludeCountries?: string[];
  minImdbRating?: number;
  maxImdbRating?: number;
  minKpRating?: number;
  maxKpRating?: number;
  minCritickerPsi?: number;
  maxCritickerPsi?: number;
  minMlAvg?: number;
  maxMlAvg?: number;
  minMsPercent?: number;
  maxMsPercent?: number;
  minQuality?: number;
  maxQuality?: number;
  minVotes?: number;
  votesSource?: VotesSource;
  sources?: RecSite[];
  sourceMode?: "any" | "all";
  minSources?: number;
  minScore?: number;
  maxScore?: number;
  sort?: RecSort;
  limit?: number;
  offset?: number;
}

export interface RecommendationPage {
  total: number;
  limit: number;
  offset: number;
  items: RecommendationRecord[];
}
