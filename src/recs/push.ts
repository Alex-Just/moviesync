import { existsSync } from "node:fs";
import { RecsStore } from "./db.ts";
import {
  SNAPSHOT_LIMITS,
  type RecsSnapshot,
  type SnapshotCounts,
} from "./snapshot.ts";

export const DEFAULT_RECS_SERVER = "https://recs.alexjust.xyz";

export function normalizeRecsServerUrl(raw: string): string {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Invalid recs server URL");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("Recs server URL must not include credentials");
  }
  if (url.search !== "" || url.hash !== "") {
    throw new Error("Recs server URL must not include a query or hash");
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new Error("Recs server URL must not include a path");
  }
  const host = url.hostname.toLowerCase();
  const loopback =
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "[::1]" ||
    host === "::1";
  if (url.protocol === "http:") {
    if (!loopback) {
      throw new Error(
        "Recs server URL must use HTTPS (HTTP is only allowed for loopback)",
      );
    }
  } else if (url.protocol !== "https:") {
    throw new Error("Recs server URL must use HTTPS");
  }
  return url.origin;
}

export interface PushRecsOptions {
  server: string;
  token: string;
  snapshot: RecsSnapshot;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface PushRecsResult {
  uploadId: string;
  syncedAt: string;
  counts: SnapshotCounts;
}

export interface RunRecsPushOptions {
  dbPath: string;
  server: string;
  token: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  write?: (line: string) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSnapshotCounts(value: unknown): value is SnapshotCounts {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.recommendations === "number" &&
    typeof value.ratings === "number" &&
    typeof value.skips === "number"
  );
}

/**
 * Upload a snapshot using the hosted sync protocol. Batches are idempotent,
 * so transient network/5xx/429 failures are retried a bounded number of times.
 */
export async function pushRecsSnapshot(
  options: PushRecsOptions,
): Promise<PushRecsResult> {
  const base = normalizeRecsServerUrl(options.server);
  const token = options.token.trim();
  if (token === "" || /\s/.test(token)) {
    throw new Error("Invalid sync token");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const retryDelays = [250, 750];

  async function postJson(
    path: string,
    body: unknown,
  ): Promise<Record<string, unknown>> {
    const url = `${base}${path}`;
    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
        });
      } catch (error) {
        if (attempt < retryDelays.length) {
          await sleep(retryDelays[attempt]!);
          continue;
        }
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Could not reach ${base}: ${detail}`);
      }

      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (response.ok) {
        if (!isPlainObject(payload)) {
          throw new Error(`Invalid response from ${base}${path}`);
        }
        return payload;
      }
      if (response.status === 401) {
        throw new Error(
          "Sync token rejected. Create a new token in Profile → Sync from your computer.",
        );
      }
      const serverMessage =
        isPlainObject(payload) && typeof payload.error === "string"
          ? payload.error
          : `HTTP ${response.status}`;
      if (
        (response.status >= 500 || response.status === 429) &&
        attempt < retryDelays.length
      ) {
        lastError = new Error(
          `Sync failed (${response.status}): ${serverMessage}`,
        );
        await sleep(retryDelays[attempt]!);
        continue;
      }
      throw new Error(`Sync failed (${response.status}): ${serverMessage}`);
    }
    throw lastError ?? new Error("Sync failed");
  }

  const start = await postJson("/api/sync/start", options.snapshot.manifest);
  if (typeof start.uploadId !== "string" || start.uploadId === "") {
    throw new Error(`Invalid response from ${base}/api/sync/start`);
  }
  const uploadId = start.uploadId;
  const batchesPath = `/api/sync/${encodeURIComponent(uploadId)}/batches`;

  for (const items of chunk(
    options.snapshot.recommendations,
    SNAPSHOT_LIMITS.maxRecommendationsPerBatch,
  )) {
    await postJson(batchesPath, { kind: "recommendations", items });
  }
  for (const items of chunk(
    options.snapshot.ratings,
    SNAPSHOT_LIMITS.maxRatingsPerBatch,
  )) {
    await postJson(batchesPath, { kind: "ratings", items });
  }
  for (const items of chunk(
    options.snapshot.skips,
    SNAPSHOT_LIMITS.maxSkipsPerBatch,
  )) {
    await postJson(batchesPath, { kind: "skips", items });
  }

  const commit = await postJson(
    `/api/sync/${encodeURIComponent(uploadId)}/commit`,
    {},
  );
  if (typeof commit.syncedAt !== "string" || !isSnapshotCounts(commit.counts)) {
    throw new Error(
      `Invalid response from ${base}/api/sync/${uploadId}/commit`,
    );
  }
  return { uploadId, syncedAt: commit.syncedAt, counts: commit.counts };
}

export async function runRecsPush(
  options: RunRecsPushOptions,
): Promise<PushRecsResult> {
  const server = normalizeRecsServerUrl(options.server);
  const token = options.token.trim();
  if (token === "" || /\s/.test(token)) {
    throw new Error("Invalid sync token");
  }
  if (!existsSync(options.dbPath)) {
    throw new Error(
      `No recommendations database found at ${options.dbPath}. Run moviesync recs refresh first.`,
    );
  }
  const store = new RecsStore(options.dbPath);
  let snapshot: RecsSnapshot;
  try {
    snapshot = store.exportRecsSnapshot();
  } finally {
    store.close();
  }
  const result = await pushRecsSnapshot({
    server,
    token,
    snapshot,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
  const write = options.write ?? ((line: string) => console.log(line));
  write(
    `Synced to ${server}: ${result.counts.recommendations} picks, ${result.counts.ratings} ratings, ${result.counts.skips} skips.`,
  );
  return result;
}
