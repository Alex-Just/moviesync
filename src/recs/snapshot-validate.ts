import { BadRequestError, parseRecommendationsQuery } from "./query-params.ts";
import {
  SNAPSHOT_LIMITS,
  SNAPSHOT_SCHEMA_VERSION,
  type SnapshotBatchKind,
  type SnapshotCounts,
  type SnapshotManifest,
  type SnapshotMeta,
  type SnapshotRating,
  type SnapshotSkip,
  type SnapshotSourceStatus,
} from "./snapshot.ts";
import {
  REC_SITES,
  type HistoryProfile,
  type RecommendationRecord,
  type RecSignals,
  type RecSite,
  type RecTitleMeta,
} from "./types.ts";

export class SnapshotValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotValidationError";
  }
}

export type ValidatedSnapshotBatch =
  | { kind: "recommendations"; items: RecommendationRecord[] }
  | { kind: "ratings"; items: SnapshotRating[] }
  | { kind: "skips"; items: SnapshotSkip[] };

function fail(message: string): never {
  throw new SnapshotValidationError(message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function requireObject(value: unknown, name: string): Record<string, unknown> {
  if (!isPlainObject(value)) fail(`${name} must be an object`);
  return value;
}

function requireString(
  value: unknown,
  name: string,
  maxLength: number,
  options: { allowEmpty?: boolean } = {},
): string {
  if (typeof value !== "string") fail(`${name} must be a string`);
  if (value.length > maxLength) {
    fail(`${name} must be at most ${maxLength} characters`);
  }
  if (!options.allowEmpty && value.length === 0) {
    fail(`${name} must not be empty`);
  }
  return value;
}

function requireDateString(value: unknown, name: string): string {
  const text = requireString(value, name, 40);
  if (!Number.isFinite(Date.parse(text))) fail(`${name} must be a date`);
  return text;
}

function requireFiniteNumber(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(`${name} must be a finite number`);
  }
  return value;
}

function requireInteger(
  value: unknown,
  name: string,
  min: number,
  max: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    fail(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function cloneJson<T>(value: unknown, name: string, maxBytes: number): T {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    fail(`${name} must be JSON-serializable`);
  }
  if (typeof text !== "string") fail(`${name} must be JSON-serializable`);
  if (new TextEncoder().encode(text).length > maxBytes) {
    fail(`${name} must be at most ${maxBytes} bytes`);
  }
  return JSON.parse(text) as T;
}

function parseCounts(value: unknown): SnapshotCounts {
  const counts = requireObject(value, "counts");
  return {
    recommendations: requireInteger(
      counts.recommendations,
      "counts.recommendations",
      0,
      SNAPSHOT_LIMITS.maxRecommendations,
    ),
    ratings: requireInteger(
      counts.ratings,
      "counts.ratings",
      0,
      SNAPSHOT_LIMITS.maxRatings,
    ),
    skips: requireInteger(
      counts.skips,
      "counts.skips",
      0,
      SNAPSHOT_LIMITS.maxSkips,
    ),
  };
}

function parseSourceStatus(
  value: unknown,
  index: number,
): SnapshotSourceStatus {
  const name = `meta.sourceStatuses[${index}]`;
  const status = requireObject(value, name);
  const out: SnapshotSourceStatus = {
    task: requireString(status.task, `${name}.task`, 80),
    ok: false,
    lastAttemptAt: requireString(
      status.lastAttemptAt,
      `${name}.lastAttemptAt`,
      40,
      { allowEmpty: true },
    ),
    itemCount: requireInteger(
      status.itemCount,
      `${name}.itemCount`,
      0,
      1_000_000_000,
    ),
  };
  if (typeof status.ok !== "boolean") fail(`${name}.ok must be a boolean`);
  out.ok = status.ok;
  if (status.lastSuccessAt !== undefined) {
    out.lastSuccessAt = requireString(
      status.lastSuccessAt,
      `${name}.lastSuccessAt`,
      40,
      { allowEmpty: true },
    );
  }
  if (status.error !== undefined) {
    out.error = requireString(status.error, `${name}.error`, 300, {
      allowEmpty: true,
    });
  }
  return out;
}

function parseNullableDate(value: unknown, name: string): string | null {
  if (value === null) return null;
  return requireDateString(value, name);
}

function parseMeta(value: unknown): SnapshotMeta {
  const meta = requireObject(value, "meta");
  const sourceStatuses = meta.sourceStatuses;
  if (!Array.isArray(sourceStatuses)) {
    fail("meta.sourceStatuses must be an array");
  }
  if (sourceStatuses.length > 30) {
    fail("meta.sourceStatuses must have at most 30 entries");
  }
  const parsed: SnapshotMeta = {
    totalTitles: requireInteger(
      meta.totalTitles,
      "meta.totalTitles",
      0,
      1_000_000_000,
    ),
    totalRatings: requireInteger(
      meta.totalRatings,
      "meta.totalRatings",
      0,
      1_000_000_000,
    ),
    lastRefreshAt: parseNullableDate(meta.lastRefreshAt, "meta.lastRefreshAt"),
    recommendationsUpdatedAt: parseNullableDate(
      meta.recommendationsUpdatedAt,
      "meta.recommendationsUpdatedAt",
    ),
    sourceStatuses: sourceStatuses.map((entry, index) =>
      parseSourceStatus(entry, index),
    ),
  };
  // Keep the metadata snapshot bounded as well; it is stored as one JSON column.
  cloneJson<SnapshotMeta>(parsed, "meta", 65_536);
  return parsed;
}

export function parseSnapshotManifest(value: unknown): SnapshotManifest {
  const manifest = requireObject(value, "manifest");
  if (manifest.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
    fail(`manifest.schemaVersion must be ${SNAPSHOT_SCHEMA_VERSION}`);
  }
  const generatedAt = requireDateString(
    manifest.generatedAt,
    "manifest.generatedAt",
  );
  const counts = parseCounts(manifest.counts);
  const meta = parseMeta(manifest.meta);
  const profile = cloneJson<HistoryProfile>(
    requireObject(manifest.profile, "manifest.profile"),
    "manifest.profile",
    65_536,
  );
  const parsedManifest: SnapshotManifest = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    generatedAt,
    counts,
    meta,
    profile,
  };
  const encodedBytes = new TextEncoder().encode(
    JSON.stringify(parsedManifest),
  ).byteLength;
  if (encodedBytes > SNAPSHOT_LIMITS.maxStartBodyBytes) {
    fail(
      `manifest must be at most ${SNAPSHOT_LIMITS.maxStartBodyBytes} bytes when encoded`,
    );
  }
  return parsedManifest;
}

function parseTitle(value: unknown, index: number): RecTitleMeta {
  const name = `recommendations[${index}].title`;
  const title = requireObject(value, name);
  const genresValue = title.genres;
  if (!Array.isArray(genresValue)) fail(`${name}.genres must be an array`);
  if (genresValue.length > 50) {
    fail(`${name}.genres must have at most 50 items`);
  }
  const genres = genresValue.map((genre, genreIndex) =>
    requireString(genre, `${name}.genres[${genreIndex}]`, 60, {
      allowEmpty: true,
    }),
  );
  const kind = title.kind;
  if (kind !== "film" && kind !== "tv") fail(`${name}.kind must be film or tv`);
  const meta: RecTitleMeta = {
    id: requireString(title.id, `${name}.id`, 300),
    title: requireString(title.title, `${name}.title`, 500),
    kind,
    genres,
    plot: requireString(title.plot, `${name}.plot`, 10_000, {
      allowEmpty: true,
    }),
  };
  if (title.originalTitle !== undefined) {
    meta.originalTitle = requireString(
      title.originalTitle,
      `${name}.originalTitle`,
      500,
      { allowEmpty: true },
    );
  }
  if (title.year !== undefined) {
    meta.year = requireInteger(title.year, `${name}.year`, 1800, 2200);
  }
  if (title.imdbId !== undefined) {
    meta.imdbId = requireString(title.imdbId, `${name}.imdbId`, 40, {
      allowEmpty: true,
    });
  }
  if (title.posterUrl !== undefined) {
    meta.posterUrl = requireString(title.posterUrl, `${name}.posterUrl`, 2000, {
      allowEmpty: true,
    });
  }
  if (title.runtime !== undefined) {
    const runtime = requireFiniteNumber(title.runtime, `${name}.runtime`);
    if (runtime < 0 || runtime > 100_000) {
      fail(`${name}.runtime must be between 0 and 100000`);
    }
    meta.runtime = runtime;
  }
  return meta;
}

const SIGNAL_KEYS = new Set(["ml", "cr", "kp", "imdb", "ms", "lb"]);
const SIGNAL_STRING_ARRAYS = [
  ["ml", "genres", 50, 60],
  ["imdb", "genres", 50, 60],
  ["ms", "genres", 50, 60],
  ["kp", "countries", 50, 120],
] as const;
const MAX_LB_HITS = 100;

function requireSignalsShape(value: unknown, name: string): RecSignals {
  const raw = requireObject(value, name);
  for (const key of Object.keys(raw)) {
    if (!SIGNAL_KEYS.has(key)) fail(`${name}.${key} is not supported`);
  }
  for (const [key, signal] of Object.entries(raw)) {
    requireObject(signal, `${name}.${key}`);
  }
  const signals = cloneJson<RecSignals>(
    raw,
    name,
    SNAPSHOT_LIMITS.maxSignalsBytes,
  );
  const record = signals as Record<string, Record<string, unknown>>;
  for (const [site, field, maxItems, maxLength] of SIGNAL_STRING_ARRAYS) {
    const entries = record[site]?.[field];
    if (entries === undefined) continue;
    const path = `${name}.${site}.${field}`;
    if (!Array.isArray(entries)) fail(`${path} must be an array`);
    if (entries.length > maxItems) {
      fail(`${path} must have at most ${maxItems} items`);
    }
    entries.forEach((entry, index) => {
      if (typeof entry !== "string") {
        fail(`${path}[${index}] must be a string`);
      }
      if (entry.length > maxLength) {
        fail(`${path}[${index}] must be at most ${maxLength} characters`);
      }
    });
  }
  const hits = record.lb?.hits;
  if (hits !== undefined) {
    const path = `${name}.lb.hits`;
    if (!Array.isArray(hits)) fail(`${path} must be an array`);
    if (hits.length > MAX_LB_HITS) {
      fail(`${path} must have at most ${MAX_LB_HITS} items`);
    }
    hits.forEach((hit, index) => {
      requireObject(hit, `${path}[${index}]`);
    });
  }
  return signals;
}

function parseRecommendationItem(
  value: unknown,
  index: number,
): RecommendationRecord {
  const name = `recommendations[${index}]`;
  const item = requireObject(value, name);
  const title = parseTitle(item.title, index);
  const signals = requireSignalsShape(item.signals, `${name}.signals`);
  const record: RecommendationRecord = {
    title,
    signals,
    rankScore: requireFiniteNumber(item.rankScore, `${name}.rankScore`),
    score: requireFiniteNumber(item.score, `${name}.score`),
    baseScore: requireFiniteNumber(item.baseScore, `${name}.baseScore`),
    sourceCount: requireInteger(
      item.sourceCount,
      `${name}.sourceCount`,
      0,
      100,
    ),
    baseSourceCount: 0,
    updatedAt: requireString(item.updatedAt, `${name}.updatedAt`, 40, {
      allowEmpty: true,
    }),
  };
  if (item.quality !== undefined) {
    record.quality = requireFiniteNumber(item.quality, `${name}.quality`);
  }
  if (item.historyAffinity !== undefined) {
    record.historyAffinity = requireFiniteNumber(
      item.historyAffinity,
      `${name}.historyAffinity`,
    );
  }
  record.baseSourceCount = [
    signals.ml,
    signals.cr,
    signals.kp,
    signals.imdb,
    signals.ms,
  ].filter((signal) => signal != null).length;
  return record;
}

function parseRatingItem(value: unknown, index: number): SnapshotRating {
  const name = `ratings[${index}]`;
  const item = requireObject(value, name);
  const site = item.site;
  if (typeof site !== "string" || !REC_SITES.includes(site as RecSite)) {
    fail(`${name}.site must be one of: ${REC_SITES.join(", ")}`);
  }
  const normalized = requireFiniteNumber(item.normalized, `${name}.normalized`);
  if (normalized < 0 || normalized > 10) {
    fail(`${name}.normalized must be between 0 and 10`);
  }
  return {
    titleId: requireString(item.titleId, `${name}.titleId`, 300),
    site: site as RecSite,
    rawValue: requireString(item.rawValue, `${name}.rawValue`, 200, {
      allowEmpty: true,
    }),
    normalized,
    observedAt: requireString(item.observedAt, `${name}.observedAt`, 40, {
      allowEmpty: true,
    }),
  };
}

function parseSkipItem(value: unknown, index: number): SnapshotSkip {
  const name = `skips[${index}]`;
  const item = requireObject(value, name);
  return {
    titleId: requireString(item.titleId, `${name}.titleId`, 300),
    skippedAt: requireString(item.skippedAt, `${name}.skippedAt`, 40, {
      allowEmpty: true,
    }),
  };
}

export function parseSnapshotBatch(value: unknown): ValidatedSnapshotBatch {
  const body = requireObject(value, "batch");
  const kind = body.kind;
  if (kind !== "recommendations" && kind !== "ratings" && kind !== "skips") {
    fail("batch.kind must be recommendations, ratings, or skips");
  }
  const items = body.items;
  if (!Array.isArray(items)) fail("batch.items must be an array");
  const typedKind = kind as SnapshotBatchKind;
  if (typedKind === "recommendations") {
    if (items.length > SNAPSHOT_LIMITS.maxRecommendationsPerBatch) {
      fail(
        `batch.items must have at most ${SNAPSHOT_LIMITS.maxRecommendationsPerBatch} recommendations`,
      );
    }
    return {
      kind: "recommendations",
      items: items.map((item, index) => parseRecommendationItem(item, index)),
    };
  }
  if (typedKind === "ratings") {
    if (items.length > SNAPSHOT_LIMITS.maxRatingsPerBatch) {
      fail(
        `batch.items must have at most ${SNAPSHOT_LIMITS.maxRatingsPerBatch} ratings`,
      );
    }
    return {
      kind: "ratings",
      items: items.map((item, index) => parseRatingItem(item, index)),
    };
  }
  if (items.length > SNAPSHOT_LIMITS.maxSkipsPerBatch) {
    fail(
      `batch.items must have at most ${SNAPSHOT_LIMITS.maxSkipsPerBatch} skips`,
    );
  }
  return {
    kind: "skips",
    items: items.map((item, index) => parseSkipItem(item, index)),
  };
}

export function parseCommitBody(value: unknown): Record<string, never> {
  requireObject(value, "commit body");
  return {};
}

export function parseCriteriaBody(value: unknown): string {
  const body = requireObject(value, "criteria body");
  const criteria = body.criteria;
  if (typeof criteria !== "string") fail("criteria must be a string");
  if (criteria.length > SNAPSHOT_LIMITS.maxCriteriaLength) {
    fail(
      `criteria must be at most ${SNAPSHOT_LIMITS.maxCriteriaLength} characters`,
    );
  }
  const params = new URLSearchParams(criteria);
  try {
    parseRecommendationsQuery(params);
  } catch (error) {
    if (error instanceof BadRequestError) {
      fail(error.message);
    }
    throw error;
  }
  return params.toString();
}

export function parseTokenCreateBody(value: unknown): {
  label: string;
  consent: boolean;
  consentVersion?: number;
} {
  const body = requireObject(value, "token body");
  let label = "CLI token";
  if (body.label !== undefined) {
    if (typeof body.label !== "string") fail("label must be a string");
    const trimmed = body.label.trim();
    if (trimmed.length > SNAPSHOT_LIMITS.maxTokenLabelLength) {
      fail(
        `label must be at most ${SNAPSHOT_LIMITS.maxTokenLabelLength} characters`,
      );
    }
    if (trimmed !== "") label = trimmed;
  }
  let consent = false;
  if (body.consent !== undefined) {
    if (typeof body.consent !== "boolean") fail("consent must be a boolean");
    consent = body.consent;
  }
  const out: { label: string; consent: boolean; consentVersion?: number } = {
    label,
    consent,
  };
  if (body.consentVersion !== undefined) {
    out.consentVersion = requireInteger(
      body.consentVersion,
      "consentVersion",
      1,
      1000,
    );
  }
  return out;
}
