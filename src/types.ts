import type { ChromeSession } from "./browser.ts";
import type { Config } from "./config.ts";
import type { Site } from "./scales.ts";
import type { StateStore } from "./state.ts";

export type { Site };

export type FilmKind = "film" | "tv" | "unknown";

export interface RatedRow {
  site: Site;
  nativeKey: string;
  rawValue: number | string;
  normalized: number;
  imdbId?: string;
  kind: FilmKind;
  title: string;
  originalTitle?: string;
  year?: number;
  siteRef?: Record<string, string>;
}

export interface UnresolvedItem {
  site: Site;
  title: string;
  year?: number;
  nativeKey?: string;
  imdbId?: string;
  target?: Site;
  reason: string;
}

export interface SiteSnapshot {
  site: Site;
  ratedRows: RatedRow[];
  nativeKeys: Set<string>;
  filmsByImdb: Map<string, RatedRow[]>;
  tvByImdb: Map<string, RatedRow[]>;
  ignoredUnrated: number;
  /** Number of TV rows in ratedRows; kept for reporting and snapshot stats. */
  excludedTv: number;
  unresolved: UnresolvedItem[];
}

export interface FilmQuery {
  imdbId: string;
  title: string;
  originalTitle?: string;
  year?: number;
  /** Defaults to "film"; "tv" is set when planning a TV show. */
  kind?: "film" | "tv";
}

export interface TargetRef {
  site: Site;
  imdbId: string;
  nativeKey: string;
  titleId?: string;
  filmId?: string;
  showId?: string;
  slug?: string;
  url?: string;
}

export type ResolveTargetResult =
  | { ok: true; ref: TargetRef }
  | { ok: false; reason: string };

export interface AddAction {
  imdbId: string;
  title: string;
  year?: number;
  target: Site;
  source: Site;
  normalized: number;
  targetValue: number;
  targetRef: TargetRef;
  /** Present only for TV additions; omitted for films to keep film plans unchanged. */
  kind?: "film" | "tv";
}

export interface DifferingFilm {
  imdbId: string;
  title: string;
  year?: number;
  ratings: Partial<Record<Site, number | "conflict">>;
}

export interface PlanResult {
  actions: AddAction[];
  allPlannedCount: number;
  filmsConsidered: number;
  tvConsidered: number;
  complete: number;
  tvComplete: number;
  differingComplete: DifferingFilm[];
  differingTvComplete: DifferingFilm[];
  alreadyRatedNative: number;
  perTargetPlanned: Record<Site, number>;
  perSourcePlanned: Record<Site, number>;
  conflicts: UnresolvedItem[];
  unresolved: UnresolvedItem[];
}

export interface LinkRecord {
  site: Site;
  siteKey: string;
  imdbId: string;
  tmdbId?: string;
  title?: string;
  originalTitle?: string;
  year?: number;
  kind?: FilmKind;
  siteRef?: Record<string, string>;
}

export interface IdentityResult {
  ok: boolean;
  observed?: string;
  reason?: string;
  detail?: string;
}

export interface SiteAdapter {
  site: Site;
  loginUrl(config: Config): string;
  checkIdentity(
    session: ChromeSession,
    config: Config,
  ): Promise<IdentityResult>;
  read(
    session: ChromeSession,
    config: Config,
    store: StateStore,
  ): Promise<SiteSnapshot>;
  resolveTarget(
    session: ChromeSession,
    film: FilmQuery,
    store: StateStore,
    config: Config,
  ): Promise<ResolveTargetResult>;
  write(
    session: ChromeSession,
    ref: TargetRef,
    value: number,
    config: Config,
  ): Promise<void>;
}
