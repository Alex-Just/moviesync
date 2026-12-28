import test from "node:test";
import assert from "node:assert/strict";
import { RecsStore } from "../src/recs/db.ts";
import { SNAPSHOT_LIMITS, type RecsSnapshot } from "../src/recs/snapshot.ts";
import type { RecommendationRecord } from "../src/recs/types.ts";
import type { D1Database } from "../src/hosted/d1.ts";
import {
  commitUpload as repoCommitUpload,
  startUpload as repoStartUpload,
} from "../src/hosted/repo-sync.ts";
import {
  HOSTED_ORIGIN,
  clerkHeaders,
  createHostedTestApp,
  hostedRequest,
} from "./helpers/hosted-app.ts";
import type { HostedTestApp } from "./helpers/hosted-app.ts";

const NOW = "2026-12-28T00:00:00.000Z";

function makeRecord(
  id: string,
  title: string,
  year: number,
  kind: "film" | "tv",
): RecommendationRecord {
  return {
    title: {
      id,
      imdbId: id,
      title,
      year,
      kind,
      genres: ["Drama"],
      plot: `Plot for ${title}`,
    },
    signals: {
      ml: {
        title,
        movieId: id,
        prediction: 4.5,
        fallback: 4.5,
        blend: 9,
        genres: [],
        plot: "",
      },
    },
    rankScore: 9,
    score: 8.8,
    baseScore: 8.7,
    sourceCount: 1,
    baseSourceCount: 1,
    updatedAt: "2026-12-27T12:00:00.000Z",
  };
}

function makeSnapshot(): RecsSnapshot {
  const store = new RecsStore(":memory:");
  try {
    for (const [id, title, year, kind] of [
      ["tt0000001", "Pick One", 1999, "film"],
      ["tt0000002", "Pick Two", 2020, "tv"],
    ] as const) {
      store.upsertTitle({ id, title, year, kind, genres: ["Drama"], plot: "" });
    }
    store.replaceRecommendations(
      [
        makeRecord("tt0000001", "Pick One", 1999, "film"),
        makeRecord("tt0000002", "Pick Two", 2020, "tv"),
      ],
      "2026-12-27T12:00:00.000Z",
    );
    store.replaceRatingsForSite(
      "imdb",
      [
        {
          titleId: "tt0000001",
          rawValue: "8",
          normalized: 8,
          siteKey: "tt0000001",
        },
      ],
      "2026-12-27T11:00:00.000Z",
    );
    store.skipTitle("tt0000001", "2026-12-27T13:00:00.000Z");
    store.skipTitle("tt0000002", "2026-12-27T13:01:00.000Z");
    store.setMetaValue("last_refresh_at", "2026-12-27T12:00:00.000Z");
    return store.exportRecsSnapshot("2026-12-28T00:00:00.000Z");
  } finally {
    store.close();
  }
}

function syncHeaders(token: string, extra: Record<string, string> = {}) {
  return {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    ...extra,
  };
}

async function syncPost(
  ctx: HostedTestApp,
  pathname: string,
  token: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  return hostedRequest(ctx.app, ctx.env, pathname, {
    method: "POST",
    headers: syncHeaders(token, extraHeaders),
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function createToken(
  ctx: HostedTestApp,
  userToken = "alice",
): Promise<{ token: string; id: string }> {
  const res = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
    method: "POST",
    headers: clerkHeaders(userToken),
    body: JSON.stringify({ label: "Sync", consent: true, consentVersion: 1 }),
  });
  assert.equal(res.status, 200);
  const payload = (await res.json()) as {
    token: string;
    item: { id: string };
  };
  return { token: payload.token, id: payload.item.id };
}

async function startUpload(
  ctx: HostedTestApp,
  token: string,
  manifest: RecsSnapshot["manifest"],
): Promise<string> {
  const res = await syncPost(ctx, "/api/sync/start", token, manifest);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { uploadId: string };
  assert.match(body.uploadId, /^[0-9a-f-]{36}$/);
  return body.uploadId;
}

async function sendBatch(
  ctx: HostedTestApp,
  token: string,
  uploadId: string,
  kind: string,
  items: unknown[],
): Promise<Response> {
  return syncPost(ctx, `/api/sync/${uploadId}/batches`, token, {
    kind,
    items,
  });
}

async function uploadAll(
  ctx: HostedTestApp,
  token: string,
  snapshot: RecsSnapshot,
): Promise<string> {
  const uploadId = await startUpload(ctx, token, snapshot.manifest);
  const recRes = await sendBatch(
    ctx,
    token,
    uploadId,
    "recommendations",
    snapshot.recommendations,
  );
  assert.equal(recRes.status, 200);
  const ratingRes = await sendBatch(
    ctx,
    token,
    uploadId,
    "ratings",
    snapshot.ratings,
  );
  assert.equal(ratingRes.status, 200);
  const skipRes = await sendBatch(
    ctx,
    token,
    uploadId,
    "skips",
    snapshot.skips,
  );
  assert.equal(skipRes.status, 200);
  return uploadId;
}

async function commitUpload(
  ctx: HostedTestApp,
  token: string,
  uploadId: string,
): Promise<Response> {
  return syncPost(ctx, `/api/sync/${uploadId}/commit`, token, {});
}

function withBatchPause(db: D1Database, hook: () => Promise<void>): D1Database {
  let used = false;
  return {
    prepare: (sql) => db.prepare(sql),
    async batch(statements) {
      if (!used) {
        used = true;
        await hook();
      }
      return db.batch(statements);
    },
  };
}

function count(
  ctx: HostedTestApp,
  table: string,
  where = "",
  params: Array<string | number> = [],
): number {
  return Number(
    ctx.sql(
      `SELECT COUNT(*) AS n FROM ${table} ${where ? `WHERE ${where}` : ""}`,
      params,
    )[0]!.n,
  );
}

test("sync protocol uploads batches, commits atomically, and is idempotent", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const { token } = await createToken(ctx);
    const snapshot = makeSnapshot();
    const startRes = await syncPost(
      ctx,
      "/api/sync/start",
      token,
      snapshot.manifest,
    );
    assert.equal(startRes.status, 200);
    const startBody = (await startRes.json()) as {
      uploadId: string;
      limits: typeof SNAPSHOT_LIMITS;
    };
    assert.match(startBody.uploadId, /^[0-9a-f-]{36}$/);
    assert.equal(startBody.limits.maxRecommendations, 2000);
    assert.equal(startBody.limits.maxBatchBodyBytes, 262144);
    const uploadId = startBody.uploadId;
    assert.equal(
      ctx.sql("SELECT last_used_at FROM sync_tokens WHERE user_id = ?", [
        "user_alice",
      ])[0]!.last_used_at,
      NOW,
    );
    // Batches must not touch last_used_at.
    await ctx.db.db
      .prepare("UPDATE sync_tokens SET last_used_at = ? WHERE user_id = ?")
      .bind("sentinel", "user_alice")
      .run();

    const recRes = await sendBatch(
      ctx,
      token,
      uploadId,
      "recommendations",
      snapshot.recommendations,
    );
    assert.equal(recRes.status, 200);
    assert.deepEqual(await recRes.json(), {
      ok: true,
      kind: "recommendations",
      count: 2,
    });
    const ratingRes = await sendBatch(
      ctx,
      token,
      uploadId,
      "ratings",
      snapshot.ratings,
    );
    assert.equal(ratingRes.status, 200);
    assert.deepEqual(await ratingRes.json(), {
      ok: true,
      kind: "ratings",
      count: 1,
    });
    const skipRes = await sendBatch(
      ctx,
      token,
      uploadId,
      "skips",
      snapshot.skips,
    );
    assert.equal(skipRes.status, 200);
    assert.deepEqual(await skipRes.json(), {
      ok: true,
      kind: "skips",
      count: 2,
    });
    assert.equal(
      ctx.sql("SELECT last_used_at FROM sync_tokens WHERE user_id = ?", [
        "user_alice",
      ])[0]!.last_used_at,
      "sentinel",
    );

    const commitRes = await commitUpload(ctx, token, uploadId);
    assert.equal(commitRes.status, 200);
    const commitBody = (await commitRes.json()) as {
      ok: boolean;
      syncedAt: string;
      counts: { recommendations: number; ratings: number; skips: number };
    };
    assert.deepEqual(commitBody, {
      ok: true,
      syncedAt: NOW,
      counts: { recommendations: 2, ratings: 1, skips: 2 },
    });
    const account = ctx.sql(
      "SELECT active_upload_id, last_sync_at FROM accounts WHERE user_id = ?",
      ["user_alice"],
    )[0]!;
    assert.equal(account.active_upload_id, uploadId);
    assert.equal(account.last_sync_at, NOW);
    assert.equal(
      ctx.sql(
        "SELECT committed_at FROM uploads WHERE user_id = ? AND upload_id = ?",
        ["user_alice", uploadId],
      )[0]!.committed_at,
      NOW,
    );
    assert.equal(
      count(ctx, "user_recommendations", "user_id = ?", ["user_alice"]),
      2,
    );
    assert.equal(count(ctx, "user_titles", "user_id = ?", ["user_alice"]), 2);
    assert.equal(count(ctx, "user_ratings", "user_id = ?", ["user_alice"]), 1);
    assert.equal(count(ctx, "user_skips", "user_id = ?", ["user_alice"]), 2);

    const replay = await commitUpload(ctx, token, uploadId);
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), commitBody);

    const afterCommit = await sendBatch(
      ctx,
      token,
      uploadId,
      "skips",
      snapshot.skips,
    );
    assert.equal(afterCommit.status, 409);

    const bob = await createToken(ctx, "bob");
    const bobBatch = await sendBatch(
      ctx,
      bob.token,
      uploadId,
      "skips",
      snapshot.skips,
    );
    assert.equal(bobBatch.status, 404);
    const bobCommit = await commitUpload(ctx, bob.token, uploadId);
    assert.equal(bobCommit.status, 404);
    const unknown = await commitUpload(
      ctx,
      token,
      "00000000-0000-0000-0000-000000000000",
    );
    assert.equal(unknown.status, 404);
    assert.equal(count(ctx, "user_skips", "user_id = ?", ["user_bob"]), 0);
  } finally {
    ctx.close();
  }
});

test("incomplete uploads are rejected and never replace the active snapshot", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const { token } = await createToken(ctx);
    const snapshot = makeSnapshot();
    const firstUpload = await uploadAll(ctx, token, snapshot);
    const firstCommit = await commitUpload(ctx, token, firstUpload);
    assert.equal(firstCommit.status, 200);

    // Partial upload without batches.
    const partialUpload = await startUpload(ctx, token, snapshot.manifest);
    const incomplete = await commitUpload(ctx, token, partialUpload);
    assert.equal(incomplete.status, 409);
    assert.deepEqual(await incomplete.json(), { error: "Upload incomplete" });
    let account = ctx.sql(
      "SELECT active_upload_id FROM accounts WHERE user_id = ?",
      ["user_alice"],
    )[0]!;
    assert.equal(account.active_upload_id, firstUpload);
    assert.equal(
      count(ctx, "user_recommendations", "upload_id = ?", [firstUpload]),
      2,
    );
    assert.equal(count(ctx, "user_skips", "user_id = ?", ["user_alice"]), 2);

    // Same manifest, but only one of the two skips uploaded.
    const wrongSkipUpload = await startUpload(ctx, token, snapshot.manifest);
    assert.equal(
      count(ctx, "uploads", "upload_id = ?", [partialUpload]),
      0,
      "starting a new upload discards the previous partial upload",
    );
    await sendBatch(
      ctx,
      token,
      wrongSkipUpload,
      "recommendations",
      snapshot.recommendations,
    );
    await sendBatch(ctx, token, wrongSkipUpload, "ratings", snapshot.ratings);
    await sendBatch(
      ctx,
      token,
      wrongSkipUpload,
      "skips",
      snapshot.skips.slice(0, 1),
    );
    const wrongCount = await commitUpload(ctx, token, wrongSkipUpload);
    assert.equal(wrongCount.status, 409);
    account = ctx.sql(
      "SELECT active_upload_id FROM accounts WHERE user_id = ?",
      ["user_alice"],
    )[0]!;
    assert.equal(account.active_upload_id, firstUpload);
    assert.equal(count(ctx, "uploads", "user_id = ?", ["user_alice"]), 2);
    // The previous active upload remains readable.
    assert.equal(
      count(ctx, "user_recommendations", "upload_id = ?", [firstUpload]),
      2,
    );
  } finally {
    ctx.close();
  }
});

test("later uploads replace snapshot rows but keep web-owned skips", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const { token } = await createToken(ctx);
    const snapshotA = makeSnapshot();
    const uploadA = await uploadAll(ctx, token, snapshotA);
    assert.equal((await commitUpload(ctx, token, uploadA)).status, 200);

    // Simulate web unskip of tt1 and a web skip of a title outside the snapshot.
    await ctx.db.db
      .prepare("DELETE FROM user_skips WHERE user_id = ? AND title_id = ?")
      .bind("user_alice", "tt0000001")
      .run();
    await ctx.db.db
      .prepare(
        "INSERT INTO user_skips(user_id, title_id, skipped_at) VALUES(?, ?, ?)",
      )
      .bind("user_alice", "web-only:title", "2026-12-28T01:00:00.000Z")
      .run();

    const snapshotB = makeSnapshot();
    snapshotB.manifest.generatedAt = "2026-12-28T02:00:00.000Z";
    snapshotB.recommendations[0]!.score = 9.9;
    snapshotB.recommendations[0]!.signals = {
      ...snapshotB.recommendations[0]!.signals,
      cr: { psi: 97 },
    };
    const uploadB = await uploadAll(ctx, token, snapshotB);
    assert.notEqual(uploadB, uploadA);
    const commitB = await commitUpload(ctx, token, uploadB);
    assert.equal(commitB.status, 200);

    assert.equal(
      ctx.sql("SELECT active_upload_id FROM accounts WHERE user_id = ?", [
        "user_alice",
      ])[0]!.active_upload_id,
      uploadB,
    );
    assert.equal(count(ctx, "uploads", "user_id = ?", ["user_alice"]), 1);
    assert.equal(
      count(ctx, "user_recommendations", "upload_id = ?", [uploadA]),
      0,
    );
    assert.equal(
      count(ctx, "user_recommendations", "upload_id = ?", [uploadB]),
      2,
    );
    assert.equal(
      ctx.sql(
        "SELECT score FROM user_recommendations WHERE user_id = ? AND upload_id = ? AND title_id = ?",
        ["user_alice", uploadB, "tt0000001"],
      )[0]!.score,
      9.9,
    );
    const skips = ctx
      .sql(
        "SELECT title_id FROM user_skips WHERE user_id = ? ORDER BY title_id",
        ["user_alice"],
      )
      .map((row) => row.title_id);
    assert.deepEqual(skips, ["tt0000002", "web-only:title"]);
  } finally {
    ctx.close();
  }
});

test("orphan ratings fail commit and retried batches stay idempotent", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const { token } = await createToken(ctx);
    const snapshot = makeSnapshot();
    const orphanUpload = await startUpload(ctx, token, snapshot.manifest);
    await sendBatch(
      ctx,
      token,
      orphanUpload,
      "recommendations",
      snapshot.recommendations,
    );
    await sendBatch(ctx, token, orphanUpload, "ratings", [
      {
        titleId: "missing-title",
        site: "imdb",
        rawValue: "8",
        normalized: 8,
        observedAt: "2026-12-27T11:00:00.000Z",
      },
    ]);
    await sendBatch(ctx, token, orphanUpload, "skips", snapshot.skips);
    const orphanCommit = await commitUpload(ctx, token, orphanUpload);
    assert.equal(orphanCommit.status, 409);
    assert.equal(
      ctx.sql("SELECT active_upload_id FROM accounts WHERE user_id = ?", [
        "user_alice",
      ])[0]!.active_upload_id,
      null,
    );

    const retryUpload = await startUpload(ctx, token, snapshot.manifest);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.equal(
        (
          await sendBatch(
            ctx,
            token,
            retryUpload,
            "recommendations",
            snapshot.recommendations,
          )
        ).status,
        200,
      );
      assert.equal(
        (await sendBatch(ctx, token, retryUpload, "ratings", snapshot.ratings))
          .status,
        200,
      );
      assert.equal(
        (await sendBatch(ctx, token, retryUpload, "skips", snapshot.skips))
          .status,
        200,
      );
    }
    assert.equal(
      count(ctx, "user_recommendations", "upload_id = ?", [retryUpload]),
      2,
    );
    assert.equal(count(ctx, "user_ratings", "upload_id = ?", [retryUpload]), 1);
    assert.equal(count(ctx, "upload_skips", "upload_id = ?", [retryUpload]), 2);
    const retryCommit = await commitUpload(ctx, token, retryUpload);
    assert.equal(retryCommit.status, 200);
  } finally {
    ctx.close();
  }
});

test("startUpload does not delete a snapshot committed while start is between read and batch", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const { token } = await createToken(ctx);
    const snapshot = makeSnapshot();
    const firstUpload = await uploadAll(ctx, token, snapshot);
    assert.equal((await commitUpload(ctx, token, firstUpload)).status, 200);
    const secondUpload = await uploadAll(ctx, token, snapshot);

    let committedDuringPause = false;
    const wrapped = withBatchPause(ctx.db.db, async () => {
      await repoCommitUpload(
        ctx.db.db,
        "user_alice",
        secondUpload,
        "2026-12-28T00:01:00.000Z",
      );
      committedDuringPause = true;
    });
    const third = await repoStartUpload(
      wrapped,
      "user_alice",
      snapshot.manifest,
      NOW,
    );
    assert.equal(committedDuringPause, true);
    const account = ctx.sql(
      "SELECT active_upload_id FROM accounts WHERE user_id = ?",
      ["user_alice"],
    )[0]!;
    assert.equal(account.active_upload_id, secondUpload);
    assert.equal(
      count(
        ctx,
        "uploads",
        "user_id = ? AND upload_id = ? AND committed_at IS NOT NULL",
        ["user_alice", secondUpload],
      ),
      1,
    );
    assert.equal(
      count(ctx, "user_recommendations", "user_id = ? AND upload_id = ?", [
        "user_alice",
        secondUpload,
      ]),
      2,
    );
    assert.equal(
      count(ctx, "uploads", "user_id = ? AND upload_id = ?", [
        "user_alice",
        third.uploadId,
      ]),
      1,
    );
  } finally {
    ctx.close();
  }
});

test("commitUpload cannot activate an upload deleted by a concurrent start", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const { token } = await createToken(ctx);
    const snapshot = makeSnapshot();
    const firstUpload = await uploadAll(ctx, token, snapshot);
    assert.equal((await commitUpload(ctx, token, firstUpload)).status, 200);
    const secondUpload = await uploadAll(ctx, token, snapshot);

    let concurrentUploadId = "";
    const wrapped = withBatchPause(ctx.db.db, async () => {
      const started = await repoStartUpload(
        ctx.db.db,
        "user_alice",
        snapshot.manifest,
        "2026-12-28T00:01:00.000Z",
      );
      concurrentUploadId = started.uploadId;
    });
    await assert.rejects(
      () => repoCommitUpload(wrapped, "user_alice", secondUpload, NOW),
      (error: unknown) =>
        error instanceof Error &&
        (error as Error & { status?: number }).status === 404,
    );

    const account = ctx.sql(
      "SELECT active_upload_id FROM accounts WHERE user_id = ?",
      ["user_alice"],
    )[0]!;
    assert.equal(account.active_upload_id, firstUpload);
    assert.equal(
      count(ctx, "user_recommendations", "user_id = ? AND upload_id = ?", [
        "user_alice",
        firstUpload,
      ]),
      2,
    );
    assert.equal(
      count(ctx, "uploads", "user_id = ? AND upload_id = ?", [
        "user_alice",
        secondUpload,
      ]),
      0,
    );
    assert.equal(
      count(ctx, "uploads", "user_id = ? AND upload_id = ?", [
        "user_alice",
        concurrentUploadId,
      ]),
      1,
    );
  } finally {
    ctx.close();
  }
});

test("sync endpoints enforce validation, size, content-type, and bearer auth", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const { token, id: tokenId } = await createToken(ctx);
    const snapshot = makeSnapshot();

    const noAuth = await hostedRequest(ctx.app, ctx.env, "/api/sync/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(snapshot.manifest),
    });
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.headers.get("www-authenticate"), "Bearer");
    const badToken = await syncPost(
      ctx,
      "/api/sync/start",
      "msr_bad",
      snapshot.manifest,
    );
    assert.equal(badToken.status, 401);
    const clerkToken = await syncPost(
      ctx,
      "/api/sync/start",
      "alice",
      snapshot.manifest,
    );
    assert.equal(clerkToken.status, 401);

    const uploadId = await startUpload(ctx, token, snapshot.manifest);
    const nonJson = await syncPost(
      ctx,
      `/api/sync/${uploadId}/batches`,
      token,
      { kind: "skips", items: [] },
      { "content-type": "text/plain" },
    );
    assert.equal(nonJson.status, 415);
    const invalidJson = await syncPost(
      ctx,
      `/api/sync/${uploadId}/batches`,
      token,
      "{bad",
    );
    assert.equal(invalidJson.status, 400);
    const invalidCommitJson = await syncPost(
      ctx,
      `/api/sync/${uploadId}/commit`,
      token,
      "not json",
    );
    assert.equal(invalidCommitJson.status, 400);
    const oversizedStart = await syncPost(ctx, "/api/sync/start", token, {
      ...snapshot.manifest,
      padding: "x".repeat(SNAPSHOT_LIMITS.maxStartBodyBytes),
    });
    assert.equal(oversizedStart.status, 413);
    const oversizedBatch = await syncPost(
      ctx,
      `/api/sync/${uploadId}/batches`,
      token,
      {
        kind: "skips",
        items: [],
        padding: "x".repeat(SNAPSHOT_LIMITS.maxBatchBodyBytes),
      },
    );
    assert.equal(oversizedBatch.status, 413);

    const schema2 = await syncPost(ctx, "/api/sync/start", token, {
      ...snapshot.manifest,
      schemaVersion: 2,
    });
    assert.equal(schema2.status, 400);
    const overLimit = await syncPost(ctx, "/api/sync/start", token, {
      ...snapshot.manifest,
      counts: { recommendations: 2001, ratings: 1, skips: 1 },
    });
    assert.equal(overLimit.status, 400);

    assert.equal(
      (
        await sendBatch(
          ctx,
          token,
          uploadId,
          "recommendations",
          Array.from({ length: 101 }, () => snapshot.recommendations[0]),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await sendBatch(
          ctx,
          token,
          uploadId,
          "ratings",
          Array.from({ length: 501 }, () => snapshot.ratings[0]),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await sendBatch(
          ctx,
          token,
          uploadId,
          "skips",
          Array.from({ length: 501 }, () => snapshot.skips[0]),
        )
      ).status,
      400,
    );

    const getStart = await hostedRequest(ctx.app, ctx.env, "/api/sync/start", {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(getStart.status, 405);
    assert.equal(getStart.headers.get("allow"), "POST");

    const revoke = await hostedRequest(
      ctx.app,
      ctx.env,
      `/api/me/tokens/${tokenId}`,
      { method: "DELETE", headers: clerkHeaders("alice") },
    );
    assert.equal(revoke.status, 200);
    const revoked = await syncPost(
      ctx,
      "/api/sync/start",
      token,
      snapshot.manifest,
    );
    assert.equal(revoked.status, 401);

    const syncTokenOnMe = await hostedRequest(ctx.app, ctx.env, "/api/me", {
      headers: {
        authorization: `Bearer ${token}`,
        origin: HOSTED_ORIGIN,
      },
    });
    assert.equal(syncTokenOnMe.status, 401);
  } finally {
    ctx.close();
  }
});

test("staging enforces manifest counts and byte budget while retries stay idempotent", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const { token } = await createToken(ctx);
    const snapshot = makeSnapshot();
    const uploadId = await startUpload(ctx, token, snapshot.manifest);
    const extraRec = makeRecord("tt0000003", "Pick Three", 2021, "film");

    const overflow = await sendBatch(ctx, token, uploadId, "recommendations", [
      ...snapshot.recommendations,
      extraRec,
    ]);
    assert.equal(overflow.status, 409);
    assert.deepEqual(await overflow.json(), {
      error: "Upload exceeds manifest limits",
    });
    assert.equal(
      count(ctx, "user_recommendations", "upload_id = ?", [uploadId]),
      0,
    );
    assert.equal(count(ctx, "user_titles", "upload_id = ?", [uploadId]), 0);
    assert.equal(
      Number(
        ctx.sql("SELECT staged_bytes FROM uploads WHERE upload_id = ?", [
          uploadId,
        ])[0]!.staged_bytes,
      ),
      0,
      "failed over-limit batch refunds reserved bytes",
    );

    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.equal(
        (
          await sendBatch(
            ctx,
            token,
            uploadId,
            "recommendations",
            snapshot.recommendations,
          )
        ).status,
        200,
      );
    }
    assert.equal(
      count(ctx, "user_recommendations", "upload_id = ?", [uploadId]),
      2,
    );
    assert.equal(
      Number(
        ctx.sql(
          "SELECT staged_recommendations FROM uploads WHERE upload_id = ?",
          [uploadId],
        )[0]!.staged_recommendations,
      ),
      2,
    );

    const extraAfter = await sendBatch(
      ctx,
      token,
      uploadId,
      "recommendations",
      [extraRec],
    );
    assert.equal(extraAfter.status, 409);
    assert.equal(
      count(ctx, "user_recommendations", "upload_id = ?", [uploadId]),
      2,
    );

    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.equal(
        (await sendBatch(ctx, token, uploadId, "ratings", snapshot.ratings))
          .status,
        200,
      );
      assert.equal(
        (await sendBatch(ctx, token, uploadId, "skips", snapshot.skips)).status,
        200,
      );
    }
    const extraRating = await sendBatch(ctx, token, uploadId, "ratings", [
      {
        titleId: "tt0000002",
        site: "imdb",
        rawValue: "7",
        normalized: 7,
        observedAt: "2026-12-27T11:00:00.000Z",
      },
    ]);
    assert.equal(extraRating.status, 409);
    const extraSkip = await sendBatch(ctx, token, uploadId, "skips", [
      { titleId: "extra-skip", skippedAt: NOW },
    ]);
    assert.equal(extraSkip.status, 409);
    assert.equal(count(ctx, "user_ratings", "upload_id = ?", [uploadId]), 1);
    assert.equal(count(ctx, "upload_skips", "upload_id = ?", [uploadId]), 2);

    await ctx.db.db
      .prepare(
        "UPDATE uploads SET staged_bytes = ? WHERE user_id = ? AND upload_id = ?",
      )
      .bind(SNAPSHOT_LIMITS.maxStagedBytes, "user_alice", uploadId)
      .run();
    const byteLimit = await sendBatch(
      ctx,
      token,
      uploadId,
      "recommendations",
      snapshot.recommendations,
    );
    assert.equal(byteLimit.status, 409);
    assert.deepEqual(await byteLimit.json(), {
      error: "Upload staging limit exceeded",
    });
    assert.equal(
      Number(
        ctx.sql("SELECT staged_bytes FROM uploads WHERE upload_id = ?", [
          uploadId,
        ])[0]!.staged_bytes,
      ),
      SNAPSHOT_LIMITS.maxStagedBytes,
    );
  } finally {
    ctx.close();
  }
});

test("stale uncommitted uploads are pruned when a new upload starts", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const snapshot = makeSnapshot();
    const stale = await repoStartUpload(
      ctx.db.db,
      "user_bob",
      snapshot.manifest,
      "2026-12-26T00:00:00.000Z",
    );
    await ctx.db.db
      .prepare(
        "INSERT INTO upload_skips(user_id, upload_id, title_id, skipped_at) VALUES(?, ?, ?, ?)",
      )
      .bind("user_bob", stale.uploadId, "tt0000001", NOW)
      .run();
    const fresh = await repoStartUpload(
      ctx.db.db,
      "user_alice",
      snapshot.manifest,
      NOW,
    );
    assert.equal(count(ctx, "uploads", "user_id = ?", ["user_bob"]), 0);
    assert.equal(count(ctx, "upload_skips", "user_id = ?", ["user_bob"]), 0);
    assert.equal(
      count(ctx, "uploads", "user_id = ? AND upload_id = ?", [
        "user_alice",
        fresh.uploadId,
      ]),
      1,
    );
  } finally {
    ctx.close();
  }
});

test("a late batch cannot mutate an upload after it commits", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const { token } = await createToken(ctx);
    const snapshot = makeSnapshot();
    const uploadId = await uploadAll(ctx, token, snapshot);
    let committed = false;
    const wrapped = withBatchPause(ctx.db.db, async () => {
      await repoCommitUpload(
        ctx.db.db,
        "user_alice",
        uploadId,
        "2026-12-28T00:01:00.000Z",
      );
      committed = true;
    });
    const originalDb = ctx.env.DB;
    ctx.env.DB = wrapped;
    try {
      const late = await sendBatch(ctx, token, uploadId, "recommendations", [
        { ...snapshot.recommendations[0]!, score: 9.99 },
      ]);
      assert.equal(committed, true);
      assert.equal(late.status, 409);
      assert.deepEqual(await late.json(), {
        error: "Upload already committed",
      });
    } finally {
      ctx.env.DB = originalDb;
    }
    assert.equal(
      ctx.sql("SELECT active_upload_id FROM accounts WHERE user_id = ?", [
        "user_alice",
      ])[0]!.active_upload_id,
      uploadId,
    );
    assert.equal(
      Number(
        ctx.sql(
          "SELECT score FROM user_recommendations WHERE user_id = ? AND upload_id = ? AND title_id = ?",
          ["user_alice", uploadId, "tt0000001"],
        )[0]!.score,
      ),
      8.8,
    );
    assert.equal(
      count(ctx, "user_recommendations", "user_id = ? AND upload_id = ?", [
        "user_alice",
        uploadId,
      ]),
      2,
    );
  } finally {
    ctx.close();
  }
});
