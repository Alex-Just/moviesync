import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RecsStore } from "../src/recs/db.ts";
import {
  DEFAULT_RECS_SERVER,
  normalizeRecsServerUrl,
  pushRecsSnapshot,
  runRecsPush,
} from "../src/recs/push.ts";
import {
  SNAPSHOT_LIMITS,
  type RecsSnapshot,
  type SnapshotRating,
  type SnapshotSkip,
} from "../src/recs/snapshot.ts";
import { SnapshotValidationError } from "../src/recs/snapshot-validate.ts";
import type { RecommendationRecord, RecSignals } from "../src/recs/types.ts";

test("default hosted recs server is movies.alexjust.xyz", () => {
  assert.equal(DEFAULT_RECS_SERVER, "https://movies.alexjust.xyz");
  assert.equal(
    normalizeRecsServerUrl(DEFAULT_RECS_SERVER),
    DEFAULT_RECS_SERVER,
  );
});

interface CapturedRequest {
  url: string;
  method: string;
  authorization: string | null;
  contentType: string | null;
  body: unknown;
  bodyBytes: number;
}

function makeRec(i: number): RecommendationRecord {
  const signals: RecSignals = {};
  return {
    title: {
      id: `tt${String(i).padStart(7, "0")}`,
      title: `Title ${i}`,
      kind: "film",
      genres: [],
      plot: "",
    },
    signals,
    rankScore: 1,
    score: 1,
    baseScore: 1,
    sourceCount: 0,
    baseSourceCount: 0,
    updatedAt: "2026-12-27T12:00:00.000Z",
  };
}

function makeSnapshot(
  recommendationCount: number,
  ratingCount: number,
  skipCount: number,
): RecsSnapshot {
  const recommendations = Array.from(
    { length: recommendationCount },
    (_, index) => makeRec(index),
  );
  const ratings: SnapshotRating[] = Array.from(
    { length: ratingCount },
    (_, index) => ({
      titleId: `tt${String(index).padStart(7, "0")}`,
      site: "imdb",
      rawValue: "8",
      normalized: 8,
      observedAt: "2026-12-27T11:00:00.000Z",
    }),
  );
  const skips: SnapshotSkip[] = Array.from(
    { length: skipCount },
    (_, index) => ({
      titleId: `skip-${index}`,
      skippedAt: "2026-12-27T13:00:00.000Z",
    }),
  );
  return {
    manifest: {
      schemaVersion: 1,
      generatedAt: "2026-12-28T00:00:00.000Z",
      counts: {
        recommendations: recommendationCount,
        ratings: ratingCount,
        skips: skipCount,
      },
      meta: {
        totalTitles: recommendationCount,
        totalRatings: ratingCount,
        lastRefreshAt: "2026-12-27T12:00:00.000Z",
        recommendationsUpdatedAt: "2026-12-27T12:00:00.000Z",
        sourceStatuses: [],
      },
      profile: {
        totalTitles: 0,
        totalRatings: 0,
        siteCounts: [],
        kindCounts: { film: 0, tv: 0, unknown: 0 },
        ratingDistribution: [],
        decades: [],
        kindDecades: [],
      },
    },
    recommendations,
    ratings,
    skips,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeFetch(
  snapshot: RecsSnapshot,
  captured: CapturedRequest[],
  options: {
    before?: (input: {
      url: string;
      call: number;
      body: unknown;
    }) => Response | undefined;
  } = {},
): typeof fetch {
  let call = 0;
  return async (input, init) => {
    const url = String(input);
    const rawBody = init?.body ? String(init.body) : "";
    const body = rawBody ? JSON.parse(rawBody) : undefined;
    const bodyBytes = new TextEncoder().encode(rawBody).byteLength;
    const headers = new Headers(init?.headers);
    captured.push({
      url,
      method: init?.method ?? "GET",
      authorization: headers.get("authorization"),
      contentType: headers.get("content-type"),
      body,
      bodyBytes,
    });
    call += 1;
    const override = options.before?.({ url, call, body });
    if (override) return override;
    if (url.endsWith("/api/sync/start")) {
      return jsonResponse(200, {
        uploadId: "upload-1",
        limits: {},
      });
    }
    if (url.endsWith("/api/sync/upload-1/batches")) {
      return jsonResponse(200, { ok: true });
    }
    if (url.endsWith("/api/sync/upload-1/commit")) {
      return jsonResponse(200, {
        ok: true,
        syncedAt: "2026-12-28T00:00:01.000Z",
        counts: snapshot.manifest.counts,
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
}

test("normalizeRecsServerUrl accepts HTTPS and loopback HTTP only", () => {
  assert.equal(
    normalizeRecsServerUrl("https://movies.alexjust.xyz/"),
    "https://movies.alexjust.xyz",
  );
  assert.equal(
    normalizeRecsServerUrl("  https://movies.alexjust.xyz/  "),
    "https://movies.alexjust.xyz",
  );
  assert.equal(
    normalizeRecsServerUrl("http://127.0.0.1:8788/"),
    "http://127.0.0.1:8788",
  );
  assert.equal(
    normalizeRecsServerUrl("http://localhost:8788"),
    "http://localhost:8788",
  );
  assert.equal(
    normalizeRecsServerUrl("http://[::1]:8788/"),
    "http://[::1]:8788",
  );
  for (const raw of [
    "http://example.com",
    "https://user:pass@example.com",
    "https://example.com/path",
    "https://example.com/?q=1",
    "https://example.com/#frag",
    "not a url",
    "",
  ]) {
    assert.throws(() => normalizeRecsServerUrl(raw), /server/i, raw);
  }
});

test("pushRecsSnapshot batches recommendations, ratings, and skips then commits", async () => {
  const snapshot = makeSnapshot(205, 501, 1200);
  const captured: CapturedRequest[] = [];
  const result = await pushRecsSnapshot({
    server: "https://recs.example.test",
    token: "msr_test",
    snapshot,
    fetchImpl: makeFetch(snapshot, captured),
    sleep: async () => {},
  });

  assert.deepEqual(result, {
    uploadId: "upload-1",
    syncedAt: "2026-12-28T00:00:01.000Z",
    counts: { recommendations: 205, ratings: 501, skips: 1200 },
  });
  assert.equal(captured.length, 10);
  assert.ok(captured.every((request) => request.method === "POST"));
  assert.ok(
    captured.every((request) => request.authorization === "Bearer msr_test"),
  );
  assert.ok(
    captured.every((request) =>
      (request.contentType ?? "").startsWith("application/json"),
    ),
  );
  assert.equal(captured[0]!.url, "https://recs.example.test/api/sync/start");
  assert.deepEqual(captured[0]!.body, snapshot.manifest);
  const batches = captured
    .filter((request) => request.url.endsWith("/batches"))
    .map((request) => {
      const body = request.body as { kind: string; items: unknown[] };
      return [body.kind, body.items.length];
    });
  assert.deepEqual(batches, [
    ["recommendations", 100],
    ["recommendations", 100],
    ["recommendations", 5],
    ["ratings", 500],
    ["ratings", 1],
    ["skips", 500],
    ["skips", 500],
    ["skips", 200],
  ]);
  assert.equal(
    captured.at(-1)!.url,
    "https://recs.example.test/api/sync/upload-1/commit",
  );
  assert.deepEqual(captured.at(-1)!.body, {});
});

test("pushRecsSnapshot retries 5xx and 429 with bounded backoff", async () => {
  for (const status of [503, 429]) {
    const snapshot = makeSnapshot(1, 0, 0);
    const captured: CapturedRequest[] = [];
    const sleeps: number[] = [];
    let batchAttempts = 0;
    const fetchImpl = makeFetch(snapshot, captured, {
      before: ({ url }) => {
        if (url.endsWith("/batches")) {
          batchAttempts += 1;
          if (batchAttempts === 1) {
            return jsonResponse(status, { error: "try later" });
          }
        }
        return undefined;
      },
    });
    const result = await pushRecsSnapshot({
      server: "https://recs.example.test",
      token: "msr_retry",
      snapshot,
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    assert.equal(result.uploadId, "upload-1");
    assert.deepEqual(sleeps, [250]);
    assert.equal(batchAttempts, 2);
  }
});

test("pushRecsSnapshot fails immediately on non-retryable errors without leaking the token", async () => {
  const snapshot = makeSnapshot(1, 0, 0);
  const captured: CapturedRequest[] = [];
  const sleeps: number[] = [];
  await assert.rejects(
    () =>
      pushRecsSnapshot({
        server: "https://recs.example.test",
        token: "msr_secret_token",
        snapshot,
        fetchImpl: makeFetch(snapshot, captured, {
          before: ({ url }) => {
            if (url.endsWith("/batches")) {
              return jsonResponse(400, { error: "bad batch" });
            }
            return undefined;
          },
        }),
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /bad batch/);
      assert.equal(error.message.includes("msr_secret_token"), false);
      return true;
    },
  );
  assert.equal(captured.length, 2);
  assert.deepEqual(sleeps, []);

  const authCaptured: CapturedRequest[] = [];
  await assert.rejects(
    () =>
      pushRecsSnapshot({
        server: "https://recs.example.test",
        token: "msr_secret_token",
        snapshot,
        fetchImpl: makeFetch(snapshot, authCaptured, {
          before: ({ url }) =>
            url.endsWith("/api/sync/start")
              ? jsonResponse(401, { error: "Unauthorized" })
              : undefined,
        }),
        sleep: async () => {},
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /new token/i);
      assert.equal(error.message.includes("msr_secret_token"), false);
      return true;
    },
  );
  assert.equal(authCaptured.length, 1);
});

test("pushRecsSnapshot splits batches by encoded byte budget including Cyrillic", async () => {
  const snapshot = makeSnapshot(0, 0, 0);
  const file = snapshot.manifest;
  file.counts.recommendations = 12;
  for (let index = 0; index < 12; index += 1) {
    const rec = makeRec(index);
    rec.title.plot = "Ж".repeat(10000);
    rec.signals = {
      imdb: { description: "d".repeat(6000) },
    } as unknown as RecSignals;
    snapshot.recommendations.push(rec);
  }
  const captured: CapturedRequest[] = [];
  await pushRecsSnapshot({
    server: "https://recs.example.test",
    token: "msr_bytes",
    snapshot,
    fetchImpl: makeFetch(snapshot, captured),
    sleep: async () => {},
  });
  const recBatches = captured.filter(
    (request) =>
      request.url.endsWith("/batches") &&
      (request.body as { kind: string }).kind === "recommendations",
  );
  assert.ok(recBatches.length > 1, "byte budget must force multiple batches");
  let total = 0;
  for (const batch of recBatches) {
    assert.ok(
      batch.bodyBytes <= SNAPSHOT_LIMITS.maxBatchBodyBytes,
      `batch was ${batch.bodyBytes} bytes`,
    );
    total += (batch.body as { items: unknown[] }).items.length;
  }
  assert.equal(total, 12);
});

test("pushRecsSnapshot validates locally before making any request", async () => {
  const snapshot = makeSnapshot(1, 0, 0);
  snapshot.recommendations[0]!.title.year = 1700;
  let called = false;
  await assert.rejects(
    () =>
      pushRecsSnapshot({
        server: "https://recs.example.test",
        token: "msr_invalid_snapshot",
        snapshot,
        fetchImpl: (async () => {
          called = true;
          throw new Error("should not fetch");
        }) as typeof fetch,
        sleep: async () => {},
      }),
    (error: unknown) =>
      error instanceof SnapshotValidationError && /year/.test(error.message),
  );
  assert.equal(called, false);
});

test("runRecsPush reports missing DB, uploads a real snapshot, and writes a safe summary", async () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "moviesync-push-"));
  try {
    const missingPath = path.join(temp, "missing.sqlite3");
    let called = false;
    await assert.rejects(
      () =>
        runRecsPush({
          dbPath: missingPath,
          server: "https://recs.example.test",
          token: "msr_missing",
          fetchImpl: (async () => {
            called = true;
            throw new Error("should not fetch");
          }) as typeof fetch,
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /moviesync recs refresh/);
        return true;
      },
    );
    assert.equal(called, false);
    assert.equal(existsSync(missingPath), false);

    const dbPath = path.join(temp, "recs.sqlite3");
    const store = new RecsStore(dbPath);
    store.upsertTitle({
      id: "tt0000001",
      title: "Pick One",
      year: 1999,
      kind: "film",
      genres: ["Drama"],
      plot: "",
    });
    store.replaceRecommendations([makeRec(1)], "2026-12-27T12:00:00.000Z");
    store.close();

    const captured: CapturedRequest[] = [];
    const writes: string[] = [];
    const snapshot = makeSnapshot(1, 0, 0);
    const result = await runRecsPush({
      dbPath,
      server: "https://recs.example.test/",
      token: "msr_secret_token",
      fetchImpl: makeFetch(snapshot, captured),
      sleep: async () => {},
      write: (line) => writes.push(line),
    });
    assert.equal(result.uploadId, "upload-1");
    assert.deepEqual(writes, [
      "Synced to https://recs.example.test: 1 picks, 0 ratings, 0 skips.",
    ]);
    assert.equal(writes.join("\n").includes("msr_secret_token"), false);
    assert.equal(captured[0]!.url, "https://recs.example.test/api/sync/start");
    const startBody = captured[0]!.body as { counts: unknown };
    assert.deepEqual(startBody.counts, {
      recommendations: 1,
      ratings: 0,
      skips: 0,
    });
    const recBatch = captured[1]!.body as {
      kind: string;
      items: { title: { id: string } }[];
    };
    assert.equal(recBatch.kind, "recommendations");
    assert.equal(recBatch.items[0]!.title.id, "tt0000001");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
