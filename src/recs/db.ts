import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  buildMetaData,
  type MetaRecommendationRow,
  type RecsMeta,
} from "./meta.ts";
import {
  buildRecommendationFilter,
  genresText,
  optionalNumber,
  parseJson,
  RECOMMENDATION_SELECT_COLUMNS,
} from "./query.ts";
import { rowToRecommendation, rowToTitleMeta } from "./records.ts";
import { buildHistoryProfile } from "./score.ts";
import {
  SNAPSHOT_LIMITS,
  SNAPSHOT_SCHEMA_VERSION,
  type RecsSnapshot,
  type SnapshotManifest,
  type SnapshotRating,
  type SnapshotSkip,
  type SnapshotSourceStatus,
} from "./snapshot.ts";
import {
  REC_SITE_BITS,
  REC_SITES,
  type HistoryProfile,
  type LetterboxdSeed,
  type ProfileRatingInput,
  type RatedTitleRef,
  type RecKind,
  type RecSignals,
  type RecSite,
  type RecommendationPage,
  type RecommendationRecord,
  type RecommendationsQuery,
  type RecTitleMeta,
  type SourceStatus,
  type StoredSourceItem,
} from "./types.ts";
import type { Site } from "../scales.ts";

export class RecsStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON");
    if (dbPath !== ":memory:") {
      try {
        this.db.exec("PRAGMA journal_mode = WAL");
      } catch {
        // WAL is best-effort; the default journal still works.
      }
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS source_status (
        task TEXT PRIMARY KEY,
        ok INTEGER NOT NULL,
        last_attempt_at TEXT NOT NULL,
        last_success_at TEXT,
        item_count INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );

      CREATE TABLE IF NOT EXISTS titles (
        id TEXT PRIMARY KEY,
        imdb_id TEXT,
        tmdb_id TEXT,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        original_title TEXT,
        year INTEGER,
        genres TEXT NOT NULL DEFAULT '[]',
        plot TEXT,
        poster_url TEXT,
        runtime INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_titles_imdb ON titles(imdb_id);
      CREATE INDEX IF NOT EXISTS idx_titles_kind_year ON titles(kind, year);

      CREATE TABLE IF NOT EXISTS ratings (
        site TEXT NOT NULL,
        title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
        raw_value TEXT NOT NULL,
        normalized REAL NOT NULL,
        observed_at TEXT NOT NULL,
        site_key TEXT NOT NULL DEFAULT '',
        site_ref TEXT,
        PRIMARY KEY (site, title_id)
      );
      CREATE INDEX IF NOT EXISTS idx_ratings_title ON ratings(title_id);

      CREATE TABLE IF NOT EXISTS rating_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site TEXT NOT NULL,
        title_id TEXT NOT NULL,
        raw_value TEXT NOT NULL,
        normalized REAL NOT NULL,
        observed_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_rating_history_title
        ON rating_history(title_id, observed_at);

      CREATE TABLE IF NOT EXISTS source_items (
        site TEXT NOT NULL,
        item_key TEXT NOT NULL,
        title TEXT NOT NULL,
        original_title TEXT,
        year INTEGER,
        kind TEXT,
        imdb_id TEXT,
        payload TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        PRIMARY KEY (site, item_key)
      );
      CREATE INDEX IF NOT EXISTS idx_source_items_site ON source_items(site);

      CREATE TABLE IF NOT EXISTS lookup_cache (
        key TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        fetched_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS recommendations (
        title_id TEXT PRIMARY KEY REFERENCES titles(id) ON DELETE CASCADE,
        rank_score REAL NOT NULL,
        score REAL NOT NULL,
        base_score REAL NOT NULL,
        quality REAL,
        source_count INTEGER NOT NULL,
        site_mask INTEGER NOT NULL,
        genres_text TEXT NOT NULL DEFAULT '',
        signals TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_recs_rank ON recommendations(rank_score DESC);

      CREATE TABLE IF NOT EXISTS skipped_titles (
        title_id TEXT PRIMARY KEY REFERENCES titles(id) ON DELETE CASCADE,
        skipped_at TEXT NOT NULL
      );
    `);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO meta(key, value) VALUES('schema_version', '1')",
      )
      .run();
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Preserve the original failure.
      }
      throw error;
    }
  }

  getMetaValue(key: string): string | undefined {
    const row = this.db
      .prepare("SELECT value FROM meta WHERE key = ?")
      .get(key) as { value?: unknown } | undefined;
    return typeof row?.value === "string" ? row.value : undefined;
  }

  setMetaValue(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  setSourceStatus(status: SourceStatus): void {
    this.db
      .prepare(
        `INSERT INTO source_status(task, ok, last_attempt_at, last_success_at, item_count, error)
         VALUES(?, ?, ?, ?, ?, ?)
         ON CONFLICT(task) DO UPDATE SET
           ok = excluded.ok,
           last_attempt_at = excluded.last_attempt_at,
           last_success_at = COALESCE(excluded.last_success_at, source_status.last_success_at),
           item_count = excluded.item_count,
           error = excluded.error`,
      )
      .run(
        status.task,
        status.ok ? 1 : 0,
        status.lastAttemptAt,
        status.lastSuccessAt ?? null,
        status.itemCount,
        status.error ?? null,
      );
  }

  listSourceStatuses(): SourceStatus[] {
    const rows = this.db
      .prepare("SELECT * FROM source_status ORDER BY task COLLATE NOCASE ASC")
      .all() as Record<string, unknown>[];
    return rows.map((row) => {
      const status: SourceStatus = {
        task: String(row.task),
        ok: Number(row.ok) === 1,
        lastAttemptAt: String(row.last_attempt_at),
        itemCount: Number(row.item_count) || 0,
      };
      if (row.last_success_at != null)
        status.lastSuccessAt = String(row.last_success_at);
      if (row.error != null) status.error = String(row.error);
      return status;
    });
  }

  upsertTitle(title: {
    id: string;
    imdbId?: string;
    tmdbId?: string;
    kind: RecKind | "unknown";
    title: string;
    originalTitle?: string;
    year?: number;
    genres?: string[];
    plot?: string;
    posterUrl?: string;
    runtime?: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO titles
          (id, imdb_id, tmdb_id, kind, title, original_title, year, genres, plot, poster_url, runtime)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           imdb_id = COALESCE(excluded.imdb_id, titles.imdb_id),
           tmdb_id = COALESCE(excluded.tmdb_id, titles.tmdb_id),
           kind = CASE
             WHEN titles.kind IN ('film', 'tv') THEN titles.kind
             WHEN excluded.kind IN ('film', 'tv') THEN excluded.kind
             ELSE excluded.kind
           END,
           title = CASE WHEN excluded.title != '' THEN excluded.title ELSE titles.title END,
           original_title = COALESCE(excluded.original_title, titles.original_title),
           year = COALESCE(excluded.year, titles.year),
           genres = CASE WHEN excluded.genres != '[]' THEN excluded.genres ELSE titles.genres END,
           plot = COALESCE(NULLIF(excluded.plot, ''), titles.plot),
           poster_url = COALESCE(excluded.poster_url, titles.poster_url),
           runtime = COALESCE(excluded.runtime, titles.runtime)`,
      )
      .run(
        title.id,
        title.imdbId ?? null,
        title.tmdbId ?? null,
        title.kind,
        title.title,
        title.originalTitle ?? null,
        title.year ?? null,
        JSON.stringify(title.genres ?? []),
        title.plot ?? null,
        title.posterUrl ?? null,
        title.runtime ?? null,
      );
  }

  /**
   * Replace one site's current ratings and append changed values to history.
   * Caller should wrap title upserts + this call in a transaction.
   */
  replaceRatingsForSite(
    site: Site,
    entries: {
      titleId: string;
      rawValue: string;
      normalized: number;
      siteKey: string;
      siteRef?: Record<string, string>;
    }[],
    observedAt: string,
  ): number {
    const previous = new Map<string, { raw: string; normalized: number }>();
    const oldRows = this.db
      .prepare(
        "SELECT title_id, raw_value, normalized FROM ratings WHERE site = ?",
      )
      .all(site) as Record<string, unknown>[];
    for (const row of oldRows) {
      previous.set(String(row.title_id), {
        raw: String(row.raw_value),
        normalized: Number(row.normalized),
      });
    }

    this.db.prepare("DELETE FROM ratings WHERE site = ?").run(site);
    const insert = this.db.prepare(
      `INSERT INTO ratings(site, title_id, raw_value, normalized, observed_at, site_key, site_ref)
       VALUES(?, ?, ?, ?, ?, ?, ?)`,
    );
    const history = this.db.prepare(
      `INSERT INTO rating_history(site, title_id, raw_value, normalized, observed_at)
       VALUES(?, ?, ?, ?, ?)`,
    );
    let changed = 0;
    const seen = new Set<string>();
    for (const entry of entries) {
      if (seen.has(entry.titleId)) continue;
      seen.add(entry.titleId);
      insert.run(
        site,
        entry.titleId,
        entry.rawValue,
        entry.normalized,
        observedAt,
        entry.siteKey,
        entry.siteRef ? JSON.stringify(entry.siteRef) : null,
      );
      const before = previous.get(entry.titleId);
      if (
        !before ||
        before.raw !== entry.rawValue ||
        before.normalized !== entry.normalized
      ) {
        history.run(
          site,
          entry.titleId,
          entry.rawValue,
          entry.normalized,
          observedAt,
        );
        changed += 1;
      }
    }
    return changed;
  }

  getLetterboxdFavoriteSeeds(limit = 10): LetterboxdSeed[] {
    const rows = this.db
      .prepare(
        `SELECT r.title_id, r.normalized, r.site_ref, t.title, t.year
         FROM ratings r JOIN titles t ON t.id = r.title_id
         WHERE r.site = 'letterboxd' AND t.kind = 'film' AND r.normalized >= 9
         ORDER BY r.normalized DESC, t.title COLLATE NOCASE ASC, t.id ASC
         LIMIT ?`,
      )
      .all(limit * 3) as Record<string, unknown>[];
    const seeds: LetterboxdSeed[] = [];
    for (const row of rows) {
      if (seeds.length >= limit) break;
      const ref = parseJson<Record<string, unknown>>(row.site_ref, {});
      if (typeof ref.slug !== "string" || ref.slug === "") continue;
      const seed: (typeof seeds)[number] = {
        titleId: String(row.title_id),
        title: String(row.title),
        normalized: Number(row.normalized),
        slug: ref.slug,
      };
      const year = optionalNumber(row.year);
      if (year !== undefined) seed.year = year;
      seeds.push(seed);
    }
    return seeds;
  }

  replaceSourceItems(
    site: RecSite,
    items: StoredSourceItem[],
    fetchedAt: string,
  ): void {
    this.db.prepare("DELETE FROM source_items WHERE site = ?").run(site);
    const insert = this.db.prepare(
      `INSERT INTO source_items
        (site, item_key, title, original_title, year, kind, imdb_id, payload, fetched_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(site, item_key) DO UPDATE SET
         title = excluded.title,
         original_title = excluded.original_title,
         year = excluded.year,
         kind = excluded.kind,
         imdb_id = excluded.imdb_id,
         payload = excluded.payload,
         fetched_at = excluded.fetched_at`,
    );
    for (const item of items) {
      insert.run(
        site,
        item.itemKey,
        item.title,
        item.originalTitle ?? null,
        item.year ?? null,
        item.kind ?? null,
        item.imdbId ?? null,
        JSON.stringify(item.payload),
        fetchedAt,
      );
    }
  }

  listSourceItems(site?: RecSite): StoredSourceItem[] {
    const rows = (
      site
        ? this.db
            .prepare(
              "SELECT * FROM source_items WHERE site = ? ORDER BY item_key ASC",
            )
            .all(site)
        : this.db
            .prepare(
              "SELECT * FROM source_items ORDER BY site ASC, item_key ASC",
            )
            .all()
    ) as Record<string, unknown>[];
    return rows.map((row) => {
      const item: StoredSourceItem = {
        site: String(row.site) as RecSite,
        itemKey: String(row.item_key),
        title: String(row.title),
        payload: parseJson<unknown>(row.payload, null),
        fetchedAt: String(row.fetched_at),
      };
      if (row.original_title != null)
        item.originalTitle = String(row.original_title);
      const year = optionalNumber(row.year);
      if (year !== undefined) item.year = year;
      if (row.kind === "film" || row.kind === "tv") item.kind = row.kind;
      if (row.imdb_id != null) item.imdbId = String(row.imdb_id);
      return item;
    });
  }

  getLookup<T>(key: string): T | undefined {
    const row = this.db
      .prepare("SELECT payload FROM lookup_cache WHERE key = ?")
      .get(key) as { payload?: unknown } | undefined;
    if (row === undefined) return undefined;
    return parseJson<T | undefined>(row.payload, undefined);
  }

  putLookup(key: string, value: unknown, fetchedAt: string): void {
    this.db
      .prepare(
        `INSERT INTO lookup_cache(key, payload, fetched_at) VALUES(?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`,
      )
      .run(key, JSON.stringify(value), fetchedAt);
  }

  /** Replace the scored recommendation table (upserts titles first). */
  replaceRecommendations(
    records: RecommendationRecord[],
    updatedAt: string,
  ): void {
    this.db.exec("DELETE FROM recommendations");
    const insert = this.db.prepare(
      `INSERT INTO recommendations
        (title_id, rank_score, score, base_score, quality, source_count, site_mask, genres_text, signals, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const record of records) {
      const meta = record.title;
      this.upsertTitle({
        id: meta.id,
        imdbId: meta.imdbId,
        kind: meta.kind,
        title: meta.title,
        originalTitle: meta.originalTitle,
        year: meta.year,
        genres: meta.genres,
        plot: meta.plot,
        posterUrl: meta.posterUrl,
        runtime: meta.runtime,
      });
      let mask = 0;
      for (const site of REC_SITES) {
        if (record.signals[signalKey(site)] != null)
          mask |= REC_SITE_BITS[site];
      }
      insert.run(
        meta.id,
        record.rankScore,
        record.score,
        record.baseScore,
        record.quality ?? null,
        record.sourceCount,
        mask,
        genresText(meta.genres),
        JSON.stringify(record.signals),
        updatedAt,
      );
    }
  }

  queryRecommendations(query: RecommendationsQuery = {}): RecommendationPage {
    const filter = buildRecommendationFilter(query);
    const where = [
      "NOT EXISTS (SELECT 1 FROM skipped_titles s WHERE s.title_id = r.title_id)",
      ...filter.where,
    ];
    const whereSql = `WHERE ${where.join(" AND ")}`;
    const totalRow = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM recommendations r JOIN titles t ON t.id = r.title_id ${whereSql}`,
      )
      .get(...filter.params) as { n?: unknown } | undefined;
    const total = Number(totalRow?.n) || 0;
    const rows = this.db
      .prepare(
        `SELECT ${RECOMMENDATION_SELECT_COLUMNS}
         FROM recommendations r JOIN titles t ON t.id = r.title_id
         ${whereSql}
         ORDER BY ${filter.orderBy}
         LIMIT ? OFFSET ?`,
      )
      .all(...filter.params, filter.limit, filter.offset) as Record<
      string,
      unknown
    >[];
    return {
      total,
      limit: filter.limit,
      offset: filter.offset,
      items: rows.map((row) => rowToRecommendation(row)),
    };
  }

  /**
   * Read-only export of the current account snapshot for hosted sync.
   * Includes all current picks (including skipped ones), ratings attached to
   * those picks, local skips, aggregate profile/meta, and no config or
   * browser data.
   */
  exportRecsSnapshot(generatedAt = new Date().toISOString()): RecsSnapshot {
    const recRows = this.db
      .prepare(
        `SELECT ${RECOMMENDATION_SELECT_COLUMNS}
         FROM recommendations r JOIN titles t ON t.id = r.title_id
         ORDER BY r.rank_score DESC, r.score DESC, t.title COLLATE NOCASE ASC, t.id ASC`,
      )
      .all() as Record<string, unknown>[];
    const recommendations = recRows.map((row) => rowToRecommendation(row));

    const ratingRows = this.db
      .prepare(
        `SELECT x.title_id, x.site, x.raw_value, x.normalized, x.observed_at
         FROM ratings x JOIN recommendations r ON r.title_id = x.title_id
         ORDER BY x.title_id ASC, x.site ASC`,
      )
      .all() as Record<string, unknown>[];
    const ratings: SnapshotRating[] = ratingRows.map((row) => ({
      titleId: String(row.title_id),
      site: String(row.site) as RecSite,
      rawValue: String(row.raw_value),
      normalized: Number(row.normalized),
      observedAt: String(row.observed_at),
    }));

    const skipRows = this.db
      .prepare(
        `SELECT title_id, skipped_at FROM skipped_titles
         ORDER BY skipped_at DESC, title_id ASC`,
      )
      .all() as Record<string, unknown>[];
    const skips: SnapshotSkip[] = skipRows.map((row) => ({
      titleId: String(row.title_id),
      skippedAt: String(row.skipped_at),
    }));

    if (recommendations.length > SNAPSHOT_LIMITS.maxRecommendations) {
      throw new Error(
        `Snapshot too large: ${recommendations.length} recommendations exceeds limit ${SNAPSHOT_LIMITS.maxRecommendations}`,
      );
    }
    if (ratings.length > SNAPSHOT_LIMITS.maxRatings) {
      throw new Error(
        `Snapshot too large: ${ratings.length} ratings exceeds limit ${SNAPSHOT_LIMITS.maxRatings}`,
      );
    }
    if (skips.length > SNAPSHOT_LIMITS.maxSkips) {
      throw new Error(
        `Snapshot too large: ${skips.length} skips exceeds limit ${SNAPSHOT_LIMITS.maxSkips}`,
      );
    }

    const meta = this.getMetaData();
    const sourceStatuses: SnapshotSourceStatus[] =
      this.listSourceStatuses().map((status) => {
        const out: SnapshotSourceStatus = {
          task: status.task,
          ok: status.ok,
          lastAttemptAt: status.lastAttemptAt,
          itemCount: status.itemCount,
        };
        if (status.lastSuccessAt !== undefined) {
          out.lastSuccessAt = status.lastSuccessAt;
        }
        if (status.error !== undefined) {
          out.error = status.error.slice(0, 300);
        }
        return out;
      });
    const manifest: SnapshotManifest = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      generatedAt,
      counts: {
        recommendations: recommendations.length,
        ratings: ratings.length,
        skips: skips.length,
      },
      meta: {
        totalTitles: meta.totalTitles,
        totalRatings: meta.totalRatings,
        lastRefreshAt: meta.lastRefreshAt,
        recommendationsUpdatedAt: meta.recommendationsUpdatedAt,
        sourceStatuses,
      },
      profile: this.getProfile(),
    };
    return { manifest, recommendations, ratings, skips };
  }

  /**
   * Hide a current recommendation locally. Returns the skip timestamp, or
   * undefined when the title is not a current recommendation.
   */
  skipTitle(
    titleId: string,
    skippedAt = new Date().toISOString(),
  ): string | undefined {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM recommendations WHERE title_id = ?")
      .get(titleId) as { ok?: unknown } | undefined;
    if (!row) return undefined;
    this.db
      .prepare(
        `INSERT INTO skipped_titles(title_id, skipped_at) VALUES(?, ?)
         ON CONFLICT(title_id) DO UPDATE SET skipped_at = excluded.skipped_at`,
      )
      .run(titleId, skippedAt);
    return skippedAt;
  }

  unskipTitle(titleId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM skipped_titles WHERE title_id = ?")
      .run(titleId);
    return Number(result.changes) > 0;
  }

  isSkipped(titleId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM skipped_titles WHERE title_id = ?")
      .get(titleId) as { ok?: unknown } | undefined;
    return row !== undefined;
  }

  /** Number of currently skipped titles that are still recommendations. */
  getSkippedCount(): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM skipped_titles s
         JOIN recommendations r ON r.title_id = s.title_id`,
      )
      .get() as { n?: unknown } | undefined;
    return Number(row?.n) || 0;
  }

  /** Skipped recommendations, most recently skipped first. */
  listSkippedRecommendations(): RecommendationRecord[] {
    const rows = this.db
      .prepare(
        `SELECT r.*, t.title, t.original_title, t.year, t.kind, t.imdb_id,
                t.genres, t.plot, t.poster_url, t.runtime
         FROM skipped_titles s
         JOIN recommendations r ON r.title_id = s.title_id
         JOIN titles t ON t.id = r.title_id
         ORDER BY s.skipped_at DESC, r.rank_score DESC, t.title COLLATE NOCASE ASC, t.id ASC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((row) => rowToRecommendation(row));
  }

  getRecommendation(titleId: string): RecommendationRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT r.*, t.title, t.original_title, t.year, t.kind, t.imdb_id,
                t.genres, t.plot, t.poster_url, t.runtime
         FROM recommendations r JOIN titles t ON t.id = r.title_id
         WHERE r.title_id = ?`,
      )
      .get(titleId) as Record<string, unknown> | undefined;
    return row ? rowToRecommendation(row) : undefined;
  }

  getTitleDetail(titleId: string):
    | {
        title: RecTitleMeta;
        ratings: {
          site: string;
          rawValue: string;
          normalized: number;
          observedAt: string;
        }[];
        skipped: boolean;
        recommendation?: RecommendationRecord;
      }
    | undefined {
    const row = this.db
      .prepare("SELECT * FROM titles WHERE id = ?")
      .get(titleId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const title = rowToTitleMeta(row);
    const ratingRows = this.db
      .prepare(
        "SELECT site, raw_value, normalized, observed_at FROM ratings WHERE title_id = ? ORDER BY site COLLATE NOCASE ASC",
      )
      .all(titleId) as Record<string, unknown>[];
    const ratings = ratingRows.map((rating) => ({
      site: String(rating.site),
      rawValue: String(rating.raw_value),
      normalized: Number(rating.normalized),
      observedAt: String(rating.observed_at),
    }));
    const detail: {
      title: RecTitleMeta;
      ratings: typeof ratings;
      skipped: boolean;
      recommendation?: RecommendationRecord;
    } = { title, ratings, skipped: this.isSkipped(titleId) };
    const recommendation = this.getRecommendation(titleId);
    if (recommendation) {
      detail.recommendation = recommendation;
      if (recommendation.title.countries) {
        detail.title.countries = recommendation.title.countries;
      }
    }
    return detail;
  }

  /** Current rated titles (one row per title with at least one rating). */
  listRatedTitleRefs(): RatedTitleRef[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT t.id, t.imdb_id, t.title, t.original_title, t.year, t.kind
         FROM ratings r JOIN titles t ON t.id = r.title_id
         ORDER BY t.id ASC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((row) => {
      const ref: RatedTitleRef = {
        titleId: String(row.id),
        title: String(row.title),
        kind: String(row.kind),
      };
      if (row.imdb_id != null) ref.imdbId = String(row.imdb_id);
      if (row.original_title != null)
        ref.originalTitle = String(row.original_title);
      const year = optionalNumber(row.year);
      if (year !== undefined) ref.year = year;
      return ref;
    });
  }

  getProfile(): HistoryProfile {
    const rows = this.db
      .prepare(
        `SELECT r.title_id, r.site, r.normalized, t.kind, t.year, t.title
         FROM ratings r JOIN titles t ON t.id = r.title_id`,
      )
      .all() as Record<string, unknown>[];
    const inputs: ProfileRatingInput[] = rows.map((row) => ({
      titleId: String(row.title_id),
      site: String(row.site) as Site,
      normalized: Number(row.normalized),
      kind: row.kind != null ? String(row.kind) : undefined,
      year: optionalNumber(row.year),
      title: row.title != null ? String(row.title) : undefined,
    }));
    return buildHistoryProfile(inputs);
  }

  getMetaData(): RecsMeta {
    const rows = this.db
      .prepare(
        `SELECT r.site_mask, r.signals, t.kind, t.year, t.genres
         FROM recommendations r JOIN titles t ON t.id = r.title_id
         WHERE NOT EXISTS (
           SELECT 1 FROM skipped_titles s WHERE s.title_id = r.title_id
         )`,
      )
      .all() as Record<string, unknown>[];
    const recommendations: MetaRecommendationRow[] = rows.map((row) => {
      const signals = parseJson<RecSignals>(row.signals, {});
      return {
        kind: row.kind,
        year: row.year,
        genres: row.genres,
        countries: signals.kp?.countries ?? [],
        siteMask: row.site_mask,
      };
    });
    const ratingsRow = this.db
      .prepare(
        "SELECT COUNT(*) AS n, COUNT(DISTINCT title_id) AS titles FROM ratings",
      )
      .get() as { n?: unknown; titles?: unknown } | undefined;
    const updatedRow = this.db
      .prepare("SELECT MAX(updated_at) AS updated FROM recommendations")
      .get() as { updated?: unknown } | undefined;
    return buildMetaData({
      recommendations,
      skippedCount: this.getSkippedCount(),
      totalTitles: Number(ratingsRow?.titles) || 0,
      totalRatings: Number(ratingsRow?.n) || 0,
      lastRefreshAt: this.getMetaValue("last_refresh_at") ?? null,
      recommendationsUpdatedAt:
        updatedRow?.updated != null ? String(updatedRow.updated) : null,
      sourceStatuses: this.listSourceStatuses(),
    });
  }
}

export function signalKey(site: RecSite): keyof RecSignals {
  switch (site) {
    case "movielens":
      return "ml";
    case "criticker":
      return "cr";
    case "kinopoisk":
      return "kp";
    case "imdb":
      return "imdb";
    case "myshows":
      return "ms";
    case "letterboxd":
      return "lb";
  }
}

export function isRecKind(value: unknown): value is RecKind {
  return value === "film" || value === "tv";
}
