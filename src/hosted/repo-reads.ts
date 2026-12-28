import {
  buildMetaData,
  type MetaRecommendationRow,
  type RecsMeta,
} from "../recs/meta.ts";
import {
  buildRecommendationFilter,
  parseJson,
  RECOMMENDATION_SELECT_COLUMNS,
  type SqlValue,
} from "../recs/query.ts";
import { BadRequestError } from "../recs/query-params.ts";
import { rowToRecommendation, rowToTitleMeta } from "../recs/records.ts";
import { buildHistoryProfile } from "../recs/score.ts";
import type { SnapshotMeta } from "../recs/snapshot.ts";
import type {
  HistoryProfile,
  RecommendationPage,
  RecommendationRecord,
  RecommendationsQuery,
  RecTitleMeta,
  SourceStatus,
} from "../recs/types.ts";
import type { D1Database } from "./d1.ts";
import { getAccount } from "./repo-accounts.ts";

interface ActiveSnapshot {
  uploadId: string;
  metaJson: string;
  profileJson: string;
}

interface TitleDetail {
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

const REC_FROM_SQL = `FROM user_recommendations r
  JOIN user_titles t
    ON t.user_id = r.user_id AND t.upload_id = r.upload_id AND t.id = r.title_id`;

// D1 allows at most 100 bound parameters per statement. A recommendation page
// uses 3 scope parameters + LIMIT/OFFSET (2), leaving 95 for filter values.
const D1_MAX_FILTER_PARAMS = 95;

export function assertHostedRecommendationQueryLimits(
  query: RecommendationsQuery,
): void {
  const filter = buildRecommendationFilter(query);
  if (filter.params.length > D1_MAX_FILTER_PARAMS) {
    throw new BadRequestError("Query has too many filter values");
  }
}

async function getActiveSnapshot(
  db: D1Database,
  userId: string,
): Promise<ActiveSnapshot | null> {
  const account = await getAccount(db, userId);
  if (!account?.activeUploadId) return null;
  const row = await db
    .prepare(
      `SELECT upload_id, meta_json, profile_json FROM uploads
       WHERE user_id = ? AND upload_id = ? AND committed_at IS NOT NULL`,
    )
    .bind(userId, account.activeUploadId)
    .first<Record<string, unknown>>();
  if (!row) return null;
  return {
    uploadId: String(row.upload_id),
    metaJson: String(row.meta_json),
    profileJson: String(row.profile_json),
  };
}

export async function queryActiveRecommendations(
  db: D1Database,
  userId: string,
  query: RecommendationsQuery,
): Promise<RecommendationPage> {
  const filter = buildRecommendationFilter(query);
  if (filter.params.length > D1_MAX_FILTER_PARAMS) {
    throw new BadRequestError("Query has too many filter values");
  }
  const snapshot = await getActiveSnapshot(db, userId);
  if (!snapshot) {
    return { total: 0, limit: filter.limit, offset: filter.offset, items: [] };
  }
  const where = [
    "r.user_id = ?",
    "r.upload_id = ?",
    "NOT EXISTS (SELECT 1 FROM user_skips s WHERE s.user_id = ? AND s.title_id = r.title_id)",
    ...filter.where,
  ];
  const params: SqlValue[] = [
    userId,
    snapshot.uploadId,
    userId,
    ...filter.params,
  ];
  const whereSql = `WHERE ${where.join(" AND ")}`;
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS n ${REC_FROM_SQL} ${whereSql}`)
    .bind(...params)
    .first<{ n?: unknown }>();
  const total = Number(totalRow?.n) || 0;
  const { results } = await db
    .prepare(
      `SELECT ${RECOMMENDATION_SELECT_COLUMNS} ${REC_FROM_SQL} ${whereSql}
       ORDER BY ${filter.orderBy} LIMIT ? OFFSET ?`,
    )
    .bind(...params, filter.limit, filter.offset)
    .all<Record<string, unknown>>();
  return {
    total,
    limit: filter.limit,
    offset: filter.offset,
    items: results.map((row) => rowToRecommendation(row)),
  };
}

export async function getActiveTitleDetail(
  db: D1Database,
  userId: string,
  titleId: string,
): Promise<TitleDetail | null> {
  const snapshot = await getActiveSnapshot(db, userId);
  if (!snapshot) return null;
  const titleRow = await db
    .prepare(
      `SELECT * FROM user_titles WHERE user_id = ? AND upload_id = ? AND id = ?`,
    )
    .bind(userId, snapshot.uploadId, titleId)
    .first<Record<string, unknown>>();
  if (!titleRow) return null;
  const title = rowToTitleMeta(titleRow);
  const { results: ratingRows } = await db
    .prepare(
      `SELECT site, raw_value, normalized, observed_at FROM user_ratings
       WHERE user_id = ? AND upload_id = ? AND title_id = ?
       ORDER BY site COLLATE NOCASE ASC`,
    )
    .bind(userId, snapshot.uploadId, titleId)
    .all<Record<string, unknown>>();
  const ratings = ratingRows.map((rating) => ({
    site: String(rating.site),
    rawValue: String(rating.raw_value),
    normalized: Number(rating.normalized),
    observedAt: String(rating.observed_at),
  }));
  const skipRow = await db
    .prepare(
      "SELECT 1 AS ok FROM user_skips WHERE user_id = ? AND title_id = ?",
    )
    .bind(userId, titleId)
    .first<{ ok?: unknown }>();
  const detail: TitleDetail = { title, ratings, skipped: skipRow !== null };
  const recRow = await db
    .prepare(
      `SELECT ${RECOMMENDATION_SELECT_COLUMNS} ${REC_FROM_SQL}
       WHERE r.user_id = ? AND r.upload_id = ? AND r.title_id = ?`,
    )
    .bind(userId, snapshot.uploadId, titleId)
    .first<Record<string, unknown>>();
  if (recRow) {
    const recommendation = rowToRecommendation(recRow);
    detail.recommendation = recommendation;
    if (recommendation.title.countries) {
      detail.title.countries = recommendation.title.countries;
    }
  }
  return detail;
}

export async function listActiveSkipped(
  db: D1Database,
  userId: string,
): Promise<RecommendationRecord[]> {
  const snapshot = await getActiveSnapshot(db, userId);
  if (!snapshot) return [];
  const { results } = await db
    .prepare(
      `SELECT ${RECOMMENDATION_SELECT_COLUMNS}
       FROM user_skips s
       JOIN user_recommendations r
         ON r.user_id = ? AND r.upload_id = ? AND r.title_id = s.title_id
       JOIN user_titles t
         ON t.user_id = r.user_id AND t.upload_id = r.upload_id AND t.id = r.title_id
       WHERE s.user_id = ?
       ORDER BY s.skipped_at DESC, r.rank_score DESC, t.title COLLATE NOCASE ASC, t.id ASC`,
    )
    .bind(userId, snapshot.uploadId, userId)
    .all<Record<string, unknown>>();
  return results.map((row) => rowToRecommendation(row));
}

export async function getActiveProfile(
  db: D1Database,
  userId: string,
): Promise<HistoryProfile> {
  const snapshot = await getActiveSnapshot(db, userId);
  if (!snapshot) return buildHistoryProfile([]);
  const parsed = parseJson<HistoryProfile | null>(snapshot.profileJson, null);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return buildHistoryProfile([]);
  }
  return parsed;
}

export async function getActiveMeta(
  db: D1Database,
  userId: string,
): Promise<RecsMeta> {
  const snapshot = await getActiveSnapshot(db, userId);
  if (!snapshot) {
    return buildMetaData({
      recommendations: [],
      skippedCount: 0,
      totalTitles: 0,
      totalRatings: 0,
      lastRefreshAt: null,
      recommendationsUpdatedAt: null,
      sourceStatuses: [],
    });
  }
  const stored = parseJson<Partial<SnapshotMeta> | null>(
    snapshot.metaJson,
    null,
  );
  const totalRow = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM user_recommendations
       WHERE user_id = ? AND upload_id = ?`,
    )
    .bind(userId, snapshot.uploadId)
    .first<{ n?: unknown }>();
  const total = Number(totalRow?.n) || 0;
  const { results } = await db
    .prepare(
      `SELECT t.kind AS kind, t.year AS year, t.genres AS genres,
              r.site_mask AS site_mask,
              COALESCE(json_extract(r.signals, '$.kp.countries'), '[]') AS countries
       ${REC_FROM_SQL}
       WHERE r.user_id = ? AND r.upload_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM user_skips s
           WHERE s.user_id = r.user_id AND s.title_id = r.title_id
         )`,
    )
    .bind(userId, snapshot.uploadId)
    .all<Record<string, unknown>>();
  const recommendations: MetaRecommendationRow[] = results.map((row) => ({
    kind: row.kind,
    year: row.year,
    genres: row.genres,
    countries: parseJson<unknown>(row.countries, []),
    siteMask: row.site_mask,
  }));
  const sourceStatuses = Array.isArray(stored?.sourceStatuses)
    ? (stored.sourceStatuses as SourceStatus[])
    : [];
  return buildMetaData({
    recommendations,
    skippedCount: Math.max(0, total - results.length),
    totalTitles:
      typeof stored?.totalTitles === "number" ? stored.totalTitles : 0,
    totalRatings:
      typeof stored?.totalRatings === "number" ? stored.totalRatings : 0,
    lastRefreshAt:
      typeof stored?.lastRefreshAt === "string" ? stored.lastRefreshAt : null,
    recommendationsUpdatedAt:
      typeof stored?.recommendationsUpdatedAt === "string"
        ? stored.recommendationsUpdatedAt
        : null,
    sourceStatuses,
  });
}

async function hasActiveRecommendation(
  db: D1Database,
  userId: string,
  snapshot: ActiveSnapshot,
  titleId: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS ok FROM user_recommendations
       WHERE user_id = ? AND upload_id = ? AND title_id = ?`,
    )
    .bind(userId, snapshot.uploadId, titleId)
    .first<{ ok?: unknown }>();
  return row !== null;
}

export async function skipActiveTitle(
  db: D1Database,
  userId: string,
  titleId: string,
  now: string,
): Promise<string | null> {
  const snapshot = await getActiveSnapshot(db, userId);
  if (!snapshot) return null;
  if (!(await hasActiveRecommendation(db, userId, snapshot, titleId))) {
    return null;
  }
  await db
    .prepare(
      `INSERT INTO user_skips(user_id, title_id, skipped_at) VALUES(?, ?, ?)
       ON CONFLICT(user_id, title_id) DO UPDATE SET skipped_at = excluded.skipped_at`,
    )
    .bind(userId, titleId, now)
    .run();
  return now;
}

export async function unskipActiveTitle(
  db: D1Database,
  userId: string,
  titleId: string,
): Promise<boolean> {
  const snapshot = await getActiveSnapshot(db, userId);
  if (!snapshot) return false;
  if (!(await hasActiveRecommendation(db, userId, snapshot, titleId))) {
    return false;
  }
  await db
    .prepare("DELETE FROM user_skips WHERE user_id = ? AND title_id = ?")
    .bind(userId, titleId)
    .run();
  return true;
}
