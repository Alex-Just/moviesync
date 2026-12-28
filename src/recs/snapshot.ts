import type { HistoryProfile, RecommendationRecord, RecSite } from "./types.ts";

export const SNAPSHOT_SCHEMA_VERSION = 1;

export const SNAPSHOT_LIMITS = {
  maxRecommendations: 2000,
  maxRatings: 12000,
  maxSkips: 5000,
  maxRecommendationsPerBatch: 100,
  maxRatingsPerBatch: 500,
  maxSkipsPerBatch: 500,
  maxStartBodyBytes: 131072,
  maxBatchBodyBytes: 262144,
  maxCommitBodyBytes: 8192,
  maxSignalsBytes: 8192,
  maxStagedBytes: 12 * 1024 * 1024,
  maxCriteriaLength: 4096,
  maxTokensPerUser: 20,
  maxTokenLabelLength: 60,
  consentVersion: 1,
} as const;

export interface SnapshotSourceStatus {
  task: string;
  ok: boolean;
  lastAttemptAt: string;
  lastSuccessAt?: string;
  itemCount: number;
  error?: string;
}

export interface SnapshotMeta {
  totalTitles: number;
  totalRatings: number;
  lastRefreshAt: string | null;
  recommendationsUpdatedAt: string | null;
  sourceStatuses: SnapshotSourceStatus[];
}

export interface SnapshotRating {
  titleId: string;
  site: RecSite;
  rawValue: string;
  normalized: number;
  observedAt: string;
}

export interface SnapshotSkip {
  titleId: string;
  skippedAt: string;
}

export interface SnapshotCounts {
  recommendations: number;
  ratings: number;
  skips: number;
}

export interface SnapshotManifest {
  schemaVersion: 1;
  generatedAt: string;
  counts: SnapshotCounts;
  meta: SnapshotMeta;
  profile: HistoryProfile;
}

export interface RecsSnapshot {
  manifest: SnapshotManifest;
  recommendations: RecommendationRecord[];
  ratings: SnapshotRating[];
  skips: SnapshotSkip[];
}

export type SnapshotBatchKind = "recommendations" | "ratings" | "skips";
