import { genresText } from "../recs/query.ts";
import { siteMaskForSignals } from "../recs/records.ts";
import {
  SNAPSHOT_LIMITS,
  type SnapshotCounts,
  type SnapshotManifest,
} from "../recs/snapshot.ts";
import type { ValidatedSnapshotBatch } from "../recs/snapshot-validate.ts";
import type { D1Database, D1PreparedStatement } from "./d1.ts";
import { HttpError } from "./errors.ts";
import { ensureAccount, getAccount } from "./repo-accounts.ts";

const STAGING_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const STAGING_OPEN_ERROR = "UPLOAD_NOT_STAGING";
const STAGING_LIMIT_ERROR = "STAGING_LIMIT_EXCEEDED";

function stagingErrorCode(error: unknown): "open" | "limit" | null {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes(STAGING_OPEN_ERROR)) return "open";
  if (message.includes(STAGING_LIMIT_ERROR)) return "limit";
  return null;
}

export interface UploadRow {
  userId: string;
  uploadId: string;
  expectedRecommendations: number;
  expectedRatings: number;
  expectedSkips: number;
  generatedAt: string;
  metaJson: string;
  profileJson: string;
  createdAt: string;
  committedAt: string | null;
}

function rowToUpload(row: Record<string, unknown>): UploadRow {
  return {
    userId: String(row.user_id),
    uploadId: String(row.upload_id),
    expectedRecommendations: Number(row.expected_recommendations),
    expectedRatings: Number(row.expected_ratings),
    expectedSkips: Number(row.expected_skips),
    generatedAt: String(row.generated_at),
    metaJson: String(row.meta_json),
    profileJson: String(row.profile_json),
    createdAt: String(row.created_at),
    committedAt: row.committed_at == null ? null : String(row.committed_at),
  };
}

export async function getUpload(
  db: D1Database,
  userId: string,
  uploadId: string,
): Promise<UploadRow | null> {
  const row = await db
    .prepare(
      `SELECT user_id, upload_id, expected_recommendations, expected_ratings,
              expected_skips, generated_at, meta_json, profile_json, created_at, committed_at
       FROM uploads WHERE user_id = ? AND upload_id = ?`,
    )
    .bind(userId, uploadId)
    .first<Record<string, unknown>>();
  return row ? rowToUpload(row) : null;
}

export async function startUpload(
  db: D1Database,
  userId: string,
  manifest: SnapshotManifest,
  now: string,
): Promise<{ uploadId: string }> {
  await ensureAccount(db, userId, now);
  const uploadId = crypto.randomUUID();
  const staleCutoff = new Date(
    Date.parse(now) - STAGING_UPLOAD_TTL_MS,
  ).toISOString();
  await db.batch([
    db
      .prepare(
        "DELETE FROM uploads WHERE committed_at IS NULL AND created_at < ?",
      )
      .bind(staleCutoff),
    db
      .prepare(
        `DELETE FROM uploads
         WHERE user_id = ?
           AND committed_at IS NULL
           AND upload_id <> COALESCE(
             (SELECT active_upload_id FROM accounts WHERE user_id = ?),
             ''
           )`,
      )
      .bind(userId, userId),
    db
      .prepare(
        `INSERT INTO uploads(user_id, upload_id, schema_version, expected_recommendations,
          expected_ratings, expected_skips, generated_at, meta_json, profile_json, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        userId,
        uploadId,
        manifest.schemaVersion,
        manifest.counts.recommendations,
        manifest.counts.ratings,
        manifest.counts.skips,
        manifest.generatedAt,
        JSON.stringify(manifest.meta),
        JSON.stringify(manifest.profile),
        now,
      ),
    db
      .prepare("UPDATE accounts SET updated_at = ? WHERE user_id = ?")
      .bind(now, userId),
  ]);
  return { uploadId };
}

function recommendationStatements(
  db: D1Database,
  userId: string,
  uploadId: string,
  batch: Extract<ValidatedSnapshotBatch, { kind: "recommendations" }>,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  const titleStatement = db.prepare(
    `INSERT INTO user_titles(user_id, upload_id, id, imdb_id, title,
      original_title, year, kind, genres, plot, poster_url, runtime)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, upload_id, id) DO UPDATE SET
       imdb_id = excluded.imdb_id,
       title = excluded.title,
       original_title = excluded.original_title,
       year = excluded.year,
       kind = excluded.kind,
       genres = excluded.genres,
       plot = excluded.plot,
       poster_url = excluded.poster_url,
       runtime = excluded.runtime`,
  );
  const recStatement = db.prepare(
    `INSERT INTO user_recommendations(user_id, upload_id, title_id,
      rank_score, score, base_score, quality, source_count, site_mask, genres_text,
      signals, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, upload_id, title_id) DO UPDATE SET
       rank_score = excluded.rank_score,
       score = excluded.score,
       base_score = excluded.base_score,
       quality = excluded.quality,
       source_count = excluded.source_count,
       site_mask = excluded.site_mask,
       genres_text = excluded.genres_text,
       signals = excluded.signals,
       updated_at = excluded.updated_at`,
  );
  for (const record of batch.items) {
    const title = record.title;
    statements.push(
      titleStatement.bind(
        userId,
        uploadId,
        title.id,
        title.imdbId ?? null,
        title.title,
        title.originalTitle ?? null,
        title.year ?? null,
        title.kind,
        JSON.stringify(title.genres),
        title.plot,
        title.posterUrl ?? null,
        title.runtime ?? null,
      ),
      recStatement.bind(
        userId,
        uploadId,
        title.id,
        record.rankScore,
        record.score,
        record.baseScore,
        record.quality ?? null,
        record.sourceCount,
        siteMaskForSignals(record.signals),
        genresText(title.genres),
        JSON.stringify(record.signals),
        record.updatedAt,
      ),
    );
  }
  return statements;
}

export async function addUploadBatch(
  db: D1Database,
  userId: string,
  uploadId: string,
  batch: ValidatedSnapshotBatch,
  _now: string,
): Promise<void> {
  const upload = await getUpload(db, userId, uploadId);
  if (!upload) throw new HttpError(404, "Upload not found");
  if (upload.committedAt !== null) {
    throw new HttpError(409, "Upload already committed");
  }
  if (batch.items.length === 0) return;

  const batchBytes = new TextEncoder().encode(JSON.stringify(batch)).byteLength;
  const reserved = await db
    .prepare(
      `UPDATE uploads
       SET staged_bytes = staged_bytes + ?
       WHERE user_id = ? AND upload_id = ? AND committed_at IS NULL
         AND staged_bytes + ? <= ?`,
    )
    .bind(
      batchBytes,
      userId,
      uploadId,
      batchBytes,
      SNAPSHOT_LIMITS.maxStagedBytes,
    )
    .run();
  if (Number(reserved.meta?.changes ?? 0) === 0) {
    const latest = await getUpload(db, userId, uploadId);
    if (!latest) throw new HttpError(404, "Upload not found");
    if (latest.committedAt !== null) {
      throw new HttpError(409, "Upload already committed");
    }
    throw new HttpError(409, "Upload staging limit exceeded");
  }

  let statements: D1PreparedStatement[];
  if (batch.kind === "recommendations") {
    statements = recommendationStatements(db, userId, uploadId, batch);
  } else if (batch.kind === "ratings") {
    const statement = db.prepare(
      `INSERT INTO user_ratings(user_id, upload_id, title_id, site,
        raw_value, normalized, observed_at)
       VALUES(?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, upload_id, title_id, site) DO UPDATE SET
         raw_value = excluded.raw_value,
         normalized = excluded.normalized,
         observed_at = excluded.observed_at`,
    );
    statements = batch.items.map((item) =>
      statement.bind(
        userId,
        uploadId,
        item.titleId,
        item.site,
        item.rawValue,
        item.normalized,
        item.observedAt,
      ),
    );
  } else {
    const statement = db.prepare(
      `INSERT INTO upload_skips(user_id, upload_id, title_id, skipped_at)
       VALUES(?, ?, ?, ?)
       ON CONFLICT(user_id, upload_id, title_id) DO UPDATE SET
         skipped_at = excluded.skipped_at`,
    );
    statements = batch.items.map((item) =>
      statement.bind(userId, uploadId, item.titleId, item.skippedAt),
    );
  }
  try {
    await db.batch(statements);
  } catch (error) {
    const code = stagingErrorCode(error);
    if (code === "limit") {
      await db
        .prepare(
          `UPDATE uploads
           SET staged_bytes = MAX(0, staged_bytes - ?)
           WHERE user_id = ? AND upload_id = ? AND committed_at IS NULL`,
        )
        .bind(batchBytes, userId, uploadId)
        .run()
        .catch(() => undefined);
      throw new HttpError(409, "Upload exceeds manifest limits");
    }
    if (code === "open") {
      const latest = await getUpload(db, userId, uploadId);
      if (!latest) throw new HttpError(404, "Upload not found");
      throw new HttpError(409, "Upload already committed");
    }
    throw error;
  }
}

async function countForUpload(
  db: D1Database,
  table:
    | "user_recommendations"
    | "user_titles"
    | "user_ratings"
    | "upload_skips",
  userId: string,
  uploadId: string,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ? AND upload_id = ?`,
    )
    .bind(userId, uploadId)
    .first<{ n?: unknown }>();
  return Number(row?.n) || 0;
}

export async function commitUpload(
  db: D1Database,
  userId: string,
  uploadId: string,
  now: string,
): Promise<{ syncedAt: string; counts: SnapshotCounts }> {
  const upload = await getUpload(db, userId, uploadId);
  if (!upload) throw new HttpError(404, "Upload not found");
  const account = await getAccount(db, userId);

  if (upload.committedAt !== null) {
    if (account?.activeUploadId === uploadId) {
      return {
        syncedAt: upload.committedAt,
        counts: {
          recommendations: upload.expectedRecommendations,
          ratings: upload.expectedRatings,
          skips: upload.expectedSkips,
        },
      };
    }
    throw new HttpError(409, "Upload already committed");
  }

  const [recs, titles, ratings, skips, orphanRow] = await Promise.all([
    countForUpload(db, "user_recommendations", userId, uploadId),
    countForUpload(db, "user_titles", userId, uploadId),
    countForUpload(db, "user_ratings", userId, uploadId),
    countForUpload(db, "upload_skips", userId, uploadId),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM user_ratings x
         WHERE x.user_id = ? AND x.upload_id = ?
           AND NOT EXISTS (
             SELECT 1 FROM user_titles t
             WHERE t.user_id = x.user_id AND t.upload_id = x.upload_id
               AND t.id = x.title_id
           )`,
      )
      .bind(userId, uploadId)
      .first<{ n?: unknown }>(),
  ]);
  const orphanRatings = Number(orphanRow?.n) || 0;
  if (
    recs !== upload.expectedRecommendations ||
    titles !== upload.expectedRecommendations ||
    ratings !== upload.expectedRatings ||
    skips !== upload.expectedSkips ||
    orphanRatings > 0
  ) {
    throw new HttpError(409, "Upload incomplete");
  }

  const counts: SnapshotCounts = {
    recommendations: upload.expectedRecommendations,
    ratings: upload.expectedRatings,
    skips: upload.expectedSkips,
  };
  // All claim/switch/cleanup decisions are made inside one D1 batch against
  // current rows, so a concurrent start/commit can never activate or delete a
  // missing snapshot.
  const results = await db.batch([
    db
      .prepare(
        `UPDATE uploads SET committed_at = ?
         WHERE user_id = ? AND upload_id = ? AND committed_at IS NULL`,
      )
      .bind(now, userId, uploadId),
    db
      .prepare(
        `INSERT OR IGNORE INTO user_skips(user_id, title_id, skipped_at)
         SELECT user_id, title_id, skipped_at FROM upload_skips
         WHERE user_id = ? AND upload_id = ?
           AND EXISTS (
             SELECT 1 FROM uploads
             WHERE user_id = ? AND upload_id = ? AND committed_at = ?
           )
           AND EXISTS (
             SELECT 1 FROM accounts
             WHERE user_id = ? AND active_upload_id IS NULL
           )`,
      )
      .bind(userId, uploadId, userId, uploadId, now, userId),
    db
      .prepare(
        `UPDATE accounts
         SET active_upload_id = ?, last_sync_at = ?, updated_at = ?
         WHERE user_id = ?
           AND EXISTS (
             SELECT 1 FROM uploads
             WHERE user_id = ? AND upload_id = ? AND committed_at = ?
           )`,
      )
      .bind(uploadId, now, now, userId, userId, uploadId, now),
    db
      .prepare(
        `DELETE FROM uploads
         WHERE user_id = ? AND upload_id <> ?
           AND EXISTS (
             SELECT 1 FROM accounts
             WHERE user_id = ? AND active_upload_id = ?
           )
           AND EXISTS (
             SELECT 1 FROM uploads
             WHERE user_id = ? AND upload_id = ? AND committed_at IS NOT NULL
           )`,
      )
      .bind(userId, uploadId, userId, uploadId, userId, uploadId),
  ]);
  const claimed = Number(results[0]?.meta?.changes ?? 0) > 0;
  if (claimed) {
    return { syncedAt: now, counts };
  }
  const latestUpload = await getUpload(db, userId, uploadId);
  if (!latestUpload) throw new HttpError(404, "Upload not found");
  const latestAccount = await getAccount(db, userId);
  if (
    latestUpload.committedAt !== null &&
    latestAccount?.activeUploadId === uploadId
  ) {
    return { syncedAt: latestUpload.committedAt, counts };
  }
  throw new HttpError(409, "Upload conflict");
}
