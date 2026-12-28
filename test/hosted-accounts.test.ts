import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  HOSTED_ORIGIN,
  clerkHeaders,
  createHostedTestApp,
  hostedRequest,
} from "./helpers/hosted-app.ts";
import type { HostedTestApp } from "./helpers/hosted-app.ts";
import {
  createSyncToken,
  listSyncTokens,
  verifySyncToken,
  wipeUserData,
} from "../src/hosted/repo-accounts.ts";

const NOW = "2026-12-28T00:00:00.000Z";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function countRows(ctx: HostedTestApp, table: string, userId: string): number {
  return Number(
    ctx.sql(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`, [
      userId,
    ])[0]!.n,
  );
}

async function seedSnapshotRows(
  ctx: HostedTestApp,
  userId: string,
): Promise<string> {
  const uploadId = `upload-${userId}`;
  const now = "2026-12-27T12:00:00.000Z";
  await ctx.db.db
    .prepare(
      `INSERT OR IGNORE INTO accounts(user_id, active_upload_id, created_at, updated_at)
       VALUES(?, ?, ?, ?)`,
    )
    .bind(userId, null, now, now)
    .run();
  await ctx.db.db
    .prepare(`UPDATE accounts SET active_upload_id = ? WHERE user_id = ?`)
    .bind(uploadId, userId)
    .run();
  await ctx.db.db
    .prepare(
      `INSERT INTO uploads(user_id, upload_id, schema_version, expected_recommendations,
        expected_ratings, expected_skips, generated_at, meta_json, profile_json, created_at)
       VALUES(?, ?, 1, 1, 1, 1, ?, '{}', '{}', ?)`,
    )
    .bind(userId, uploadId, now, now)
    .run();
  await ctx.db.db
    .prepare(
      `INSERT INTO user_titles(user_id, upload_id, id, title, kind, genres, plot)
       VALUES(?, ?, ?, ?, 'film', '[]', '')`,
    )
    .bind(userId, uploadId, `${userId}-tt1`, "Title")
    .run();
  await ctx.db.db
    .prepare(
      `INSERT INTO user_ratings(user_id, upload_id, title_id, site, raw_value, normalized, observed_at)
       VALUES(?, ?, ?, 'imdb', '8', 8, ?)`,
    )
    .bind(userId, uploadId, `${userId}-tt1`, now)
    .run();
  await ctx.db.db
    .prepare(
      `INSERT INTO user_recommendations(user_id, upload_id, title_id, rank_score, score,
        base_score, source_count, site_mask, genres_text, signals, updated_at)
       VALUES(?, ?, ?, 9, 9, 8.8, 1, 1, '', '{}', ?)`,
    )
    .bind(userId, uploadId, `${userId}-tt1`, now)
    .run();
  await ctx.db.db
    .prepare(
      `INSERT INTO upload_skips(user_id, upload_id, title_id, skipped_at)
       VALUES(?, ?, ?, ?)`,
    )
    .bind(userId, uploadId, `${userId}-tt1`, now)
    .run();
  await ctx.db.db
    .prepare(
      `INSERT INTO user_skips(user_id, title_id, skipped_at) VALUES(?, ?, ?)`,
    )
    .bind(userId, `${userId}-tt1`, now)
    .run();
  return uploadId;
}

async function seedUserData(
  ctx: HostedTestApp,
  token: string,
  userId: string,
): Promise<void> {
  const userHeaders = clerkHeaders(token);
  const criteriaRes = await hostedRequest(
    ctx.app,
    ctx.env,
    "/api/me/criteria",
    {
      method: "PUT",
      headers: userHeaders,
      body: JSON.stringify({ criteria: `q=${userId}` }),
    },
  );
  assert.equal(criteriaRes.status, 200);
  const tokenRes = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ label: "Seed", consent: true, consentVersion: 1 }),
  });
  assert.equal(tokenRes.status, 200);
  await seedSnapshotRows(ctx, userId);
}

test("account routes require a valid Clerk bearer token", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    for (const [pathname, init] of [
      ["/api/me", {}],
      ["/api/me/tokens", {}],
      [
        "/api/me/criteria",
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            origin: HOSTED_ORIGIN,
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ criteria: "sort=title" }),
        },
      ],
      [
        "/api/me/tokens",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: HOSTED_ORIGIN,
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ consent: true, consentVersion: 1 }),
        },
      ],
    ] as const) {
      const res = await hostedRequest(ctx.app, ctx.env, pathname, init);
      assert.equal(res.status, 401, `${init.method ?? "GET"} ${pathname}`);
      assert.deepEqual(await res.json(), { error: "Unauthorized" });
    }

    const invalid = await hostedRequest(ctx.app, ctx.env, "/api/me", {
      headers: { authorization: "Bearer bogus" },
    });
    assert.equal(invalid.status, 401);
    const basic = await hostedRequest(ctx.app, ctx.env, "/api/me", {
      headers: { authorization: "Basic abc" },
    });
    assert.equal(basic.status, 401);

    const me = await hostedRequest(ctx.app, ctx.env, "/api/me", {
      headers: { authorization: "Bearer alice" },
    });
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), {
      user: {
        id: "user_alice",
        email: "alice@example.test",
        name: "Alice Example",
      },
      criteria: "",
      activePresetId: null,
      presets: [],
      hasSnapshot: false,
      lastSyncAt: null,
      syncConsentAt: null,
      consentVersion: null,
      requiredConsentVersion: 1,
    });
    assert.equal(ctx.sql("SELECT COUNT(*) AS n FROM accounts")[0]!.n, 0);
  } finally {
    ctx.close();
  }
});

test("criteria persist canonically and enforce input/origin guards", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const headers = clerkHeaders("alice");
    const criteria = "sort=title&yearFrom=1990&genres=Drama&limit=24";
    const put = await hostedRequest(ctx.app, ctx.env, "/api/me/criteria", {
      method: "PUT",
      headers,
      body: JSON.stringify({ criteria }),
    });
    assert.equal(put.status, 200);
    assert.deepEqual(await put.json(), { criteria });

    const me = await hostedRequest(ctx.app, ctx.env, "/api/me", {
      headers: { authorization: "Bearer alice" },
    });
    const meBody = (await me.json()) as { criteria: string };
    assert.equal(meBody.criteria, criteria);

    const invalidCases: Array<{ body: unknown; status: number }> = [
      { body: { criteria: "yearFrom=2020&yearTo=2010" }, status: 400 },
      { body: { criteria: "sort=bogus" }, status: 400 },
      { body: { criteria: `q=${"a".repeat(4097)}` }, status: 400 },
    ];
    for (const entry of invalidCases) {
      const res = await hostedRequest(ctx.app, ctx.env, "/api/me/criteria", {
        method: "PUT",
        headers,
        body: JSON.stringify(entry.body),
      });
      assert.equal(res.status, entry.status);
    }

    const noJson = await hostedRequest(ctx.app, ctx.env, "/api/me/criteria", {
      method: "PUT",
      headers: {
        authorization: "Bearer alice",
        "content-type": "text/plain",
        origin: HOSTED_ORIGIN,
      },
      body: JSON.stringify({ criteria: "sort=title" }),
    });
    assert.equal(noJson.status, 415);
    const noOrigin = await hostedRequest(ctx.app, ctx.env, "/api/me/criteria", {
      method: "PUT",
      headers: {
        authorization: "Bearer alice",
        "content-type": "application/json",
      },
      body: JSON.stringify({ criteria: "sort=title" }),
    });
    assert.equal(noOrigin.status, 403);
    const wrongOrigin = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/me/criteria",
      {
        method: "PUT",
        headers: { ...headers, origin: "https://evil.example" },
        body: JSON.stringify({ criteria: "sort=title" }),
      },
    );
    assert.equal(wrongOrigin.status, 403);
    const crossSite = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/me/criteria",
      {
        method: "PUT",
        headers: { ...headers, "sec-fetch-site": "cross-site" },
        body: JSON.stringify({ criteria: "sort=title" }),
      },
    );
    assert.equal(crossSite.status, 403);

    const meAfter = await hostedRequest(ctx.app, ctx.env, "/api/me", {
      headers: { authorization: "Bearer alice" },
    });
    assert.equal(
      ((await meAfter.json()) as { criteria: string }).criteria,
      criteria,
    );
  } finally {
    ctx.close();
  }
});

test("tokens require first-time consent, store only hashes, enforce limits, and revoke", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const headers = clerkHeaders("alice");
    const missingConsent = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/me/tokens",
      {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      },
    );
    assert.equal(missingConsent.status, 400);
    assert.deepEqual(await missingConsent.json(), {
      error: "Sync consent is required",
    });
    assert.equal(ctx.sql("SELECT COUNT(*) AS n FROM sync_tokens")[0]!.n, 0);

    const first = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
      method: "POST",
      headers,
      body: JSON.stringify({
        label: "Laptop",
        consent: true,
        consentVersion: 1,
      }),
    });
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as {
      token: string;
      item: {
        id: string;
        label: string;
        prefix: string;
        createdAt: string;
        lastUsedAt: string | null;
      };
    };
    assert.match(firstBody.token, /^msr_[A-Za-z0-9_-]{43}$/);
    assert.equal(firstBody.item.prefix, firstBody.token.slice(0, 12));
    assert.equal(firstBody.item.label, "Laptop");
    assert.equal(firstBody.item.createdAt, NOW);
    assert.equal(firstBody.item.lastUsedAt, null);
    const stored = ctx.sql(
      "SELECT id, user_id, token_hash, prefix, label, created_at, last_used_at FROM sync_tokens",
    );
    assert.equal(stored.length, 1);
    assert.equal(stored[0]!.token_hash, sha256Hex(firstBody.token));
    assert.equal(JSON.stringify(stored).includes(firstBody.token), false);
    const account = ctx.sql(
      "SELECT sync_consent_at, consent_version FROM accounts WHERE user_id = ?",
      ["user_alice"],
    )[0]!;
    assert.equal(account.sync_consent_at, NOW);
    assert.equal(account.consent_version, 1);

    const me = await hostedRequest(ctx.app, ctx.env, "/api/me", {
      headers: { authorization: "Bearer alice" },
    });
    assert.equal(
      ((await me.json()) as { syncConsentAt: string }).syncConsentAt,
      NOW,
    );

    const second = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(second.status, 200);
    const secondBody = (await second.json()) as typeof firstBody;
    assert.equal(secondBody.item.label, "CLI token");
    assert.equal(secondBody.item.prefix, secondBody.token.slice(0, 12));

    for (let index = 0; index < 18; index += 1) {
      const res = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
        method: "POST",
        headers,
        body: JSON.stringify({ label: `Token ${index + 3}` }),
      });
      assert.equal(res.status, 200);
    }
    const limitRes = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
      method: "POST",
      headers,
      body: JSON.stringify({ label: "One too many" }),
    });
    assert.equal(limitRes.status, 409);
    assert.deepEqual(await limitRes.json(), { error: "Token limit reached" });
    assert.equal(
      ctx.sql("SELECT COUNT(*) AS n FROM sync_tokens WHERE user_id = ?", [
        "user_alice",
      ])[0]!.n,
      20,
    );

    const list = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
      headers: { authorization: "Bearer alice" },
    });
    assert.equal(list.status, 200);
    const listText = await list.text();
    assert.equal(listText.includes(firstBody.token), false);
    assert.equal(listText.includes("token_hash"), false);
    const listBody = JSON.parse(listText) as {
      tokens: (typeof firstBody.item)[];
    };
    assert.equal(listBody.tokens.length, 20);

    const badLabel = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
      method: "POST",
      headers,
      body: JSON.stringify({ label: "x".repeat(61) }),
    });
    assert.equal(badLabel.status, 400);

    const verifyBefore = await verifySyncToken(
      ctx.db.db,
      secondBody.token,
      "2026-12-28T01:00:00.000Z",
      false,
    );
    assert.deepEqual(verifyBefore, {
      userId: "user_alice",
      tokenId: secondBody.item.id,
    });
    assert.equal(
      ctx.sql("SELECT last_used_at FROM sync_tokens WHERE id = ?", [
        secondBody.item.id,
      ])[0]!.last_used_at,
      null,
    );
    const verifiedTouch = await verifySyncToken(
      ctx.db.db,
      secondBody.token,
      "2026-12-28T01:00:00.000Z",
      true,
    );
    assert.deepEqual(verifiedTouch, verifyBefore);
    assert.equal(
      ctx.sql("SELECT last_used_at FROM sync_tokens WHERE id = ?", [
        secondBody.item.id,
      ])[0]!.last_used_at,
      "2026-12-28T01:00:00.000Z",
    );

    const revoke = await hostedRequest(
      ctx.app,
      ctx.env,
      `/api/me/tokens/${firstBody.item.id}`,
      { method: "DELETE", headers },
    );
    assert.equal(revoke.status, 200);
    assert.deepEqual(await revoke.json(), { revoked: true });
    const bobRevoke = await hostedRequest(
      ctx.app,
      ctx.env,
      `/api/me/tokens/${secondBody.item.id}`,
      { method: "DELETE", headers: clerkHeaders("bob") },
    );
    assert.equal(bobRevoke.status, 404);
    const unknownRevoke = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/me/tokens/nope",
      { method: "DELETE", headers },
    );
    assert.equal(unknownRevoke.status, 404);
    assert.equal(
      await verifySyncToken(
        ctx.db.db,
        firstBody.token,
        "2026-12-28T01:00:00.000Z",
        false,
      ),
      null,
    );
    assert.ok(
      await verifySyncToken(
        ctx.db.db,
        secondBody.token,
        "2026-12-28T01:00:00.000Z",
        false,
      ),
    );
  } finally {
    ctx.close();
  }
});

test("Clerk user.deleted webhook wipes only that user's data", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    await seedUserData(ctx, "alice", "user_alice");
    await seedUserData(ctx, "bob", "user_bob");

    const invalid = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/webhooks/clerk",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
    );
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: "Invalid webhook" });

    const badSig = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/webhooks/clerk",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-test-webhook-signature": "nope",
        },
        body: "{}",
      },
    );
    assert.equal(badSig.status, 400);

    const ignored = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/webhooks/clerk",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-test-webhook-signature": "valid:user.created:user_alice",
        },
        body: "{}",
      },
    );
    assert.equal(ignored.status, 200);
    assert.deepEqual(await ignored.json(), { received: true });
    assert.equal(countRows(ctx, "uploads", "user_alice"), 1);

    const deleted = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/webhooks/clerk",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-test-webhook-signature": "valid:user.deleted:user_alice",
        },
        body: "{}",
      },
    );
    assert.equal(deleted.status, 200);
    assert.deepEqual(await deleted.json(), { received: true });
    for (const table of [
      "accounts",
      "uploads",
      "user_titles",
      "user_ratings",
      "user_recommendations",
      "upload_skips",
      "user_skips",
      "sync_tokens",
    ]) {
      assert.equal(countRows(ctx, table, "user_alice"), 0, table);
      assert.ok(countRows(ctx, table, "user_bob") > 0, `${table} bob kept`);
    }

    const oversized = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/webhooks/clerk",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-test-webhook-signature": "valid:user.created:",
        },
        body: "x".repeat(140_000),
      },
    );
    assert.equal(oversized.status, 413);
  } finally {
    ctx.close();
  }
});

test("delete synced data wipes the caller only and enforces mutation guards", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    await seedUserData(ctx, "alice", "user_alice");
    await seedUserData(ctx, "bob", "user_bob");

    const noJson = await hostedRequest(ctx.app, ctx.env, "/api/me/data", {
      method: "DELETE",
      headers: {
        authorization: "Bearer alice",
        origin: HOSTED_ORIGIN,
        "sec-fetch-site": "same-origin",
      },
    });
    assert.equal(noJson.status, 415);
    const wrongOrigin = await hostedRequest(ctx.app, ctx.env, "/api/me/data", {
      method: "DELETE",
      headers: {
        authorization: "Bearer alice",
        "content-type": "application/json",
        origin: "https://evil.example",
      },
    });
    assert.equal(wrongOrigin.status, 403);

    const wiped = await hostedRequest(ctx.app, ctx.env, "/api/me/data", {
      method: "DELETE",
      headers: clerkHeaders("alice"),
    });
    assert.equal(wiped.status, 200);
    assert.deepEqual(await wiped.json(), { deleted: true });
    for (const table of [
      "accounts",
      "uploads",
      "user_titles",
      "user_ratings",
      "user_recommendations",
      "upload_skips",
      "user_skips",
      "sync_tokens",
    ]) {
      assert.equal(countRows(ctx, table, "user_alice"), 0, table);
      assert.ok(countRows(ctx, table, "user_bob") > 0, `${table} bob kept`);
    }
    const me = await hostedRequest(ctx.app, ctx.env, "/api/me", {
      headers: { authorization: "Bearer alice" },
    });
    assert.deepEqual(await me.json(), {
      user: {
        id: "user_alice",
        email: "alice@example.test",
        name: "Alice Example",
      },
      criteria: "",
      activePresetId: null,
      presets: [],
      hasSnapshot: false,
      lastSyncAt: null,
      syncConsentAt: null,
      consentVersion: null,
      requiredConsentVersion: 1,
    });
  } finally {
    ctx.close();
  }
});

test("consent version changes require re-consent and refresh stored version", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const headers = clerkHeaders("alice");
    const initial = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
      method: "POST",
      headers,
      body: JSON.stringify({
        label: "Initial",
        consent: true,
        consentVersion: 1,
      }),
    });
    assert.equal(initial.status, 200);
    const oldConsentAt = "2026-01-01T00:00:00.000Z";
    await ctx.db.db
      .prepare(
        "UPDATE accounts SET consent_version = 0, sync_consent_at = ? WHERE user_id = ?",
      )
      .bind(oldConsentAt, "user_alice")
      .run();

    const me = await hostedRequest(ctx.app, ctx.env, "/api/me", {
      headers: { authorization: "Bearer alice" },
    });
    const meBody = (await me.json()) as {
      syncConsentAt: string;
      consentVersion: number;
      requiredConsentVersion: number;
    };
    assert.equal(meBody.syncConsentAt, oldConsentAt);
    assert.equal(meBody.consentVersion, 0);
    assert.equal(meBody.requiredConsentVersion, 1);

    const missing = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
      method: "POST",
      headers,
      body: JSON.stringify({ label: "No consent" }),
    });
    assert.equal(missing.status, 400);
    const wrongVersion = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/me/tokens",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          label: "Old version",
          consent: true,
          consentVersion: 2,
        }),
      },
    );
    assert.equal(wrongVersion.status, 400);

    const reconsent = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
      method: "POST",
      headers,
      body: JSON.stringify({
        label: "Reconsented",
        consent: true,
        consentVersion: 1,
      }),
    });
    assert.equal(reconsent.status, 200);
    const account = ctx.sql(
      "SELECT sync_consent_at, consent_version FROM accounts WHERE user_id = ?",
      ["user_alice"],
    )[0]!;
    assert.equal(account.sync_consent_at, NOW);
    assert.equal(account.consent_version, 1);
  } finally {
    ctx.close();
  }
});

test("account repo helpers are scoped by user and preserve hashes", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const scheduled = await createSyncToken(
      ctx.db.db,
      "user_alice",
      "Direct",
      1,
      NOW,
    );
    assert.match(scheduled.token, /^msr_[A-Za-z0-9_-]{43}$/);
    const listed = await listSyncTokens(ctx.db.db, "user_alice");
    assert.equal(listed.length, 1);
    assert.equal(JSON.stringify(listed).includes(scheduled.token), false);
    assert.equal((await listSyncTokens(ctx.db.db, "user_bob")).length, 0);

    await wipeUserData(ctx.db.db, "user_bob");
    assert.equal((await listSyncTokens(ctx.db.db, "user_alice")).length, 1);
  } finally {
    ctx.close();
  }
});
