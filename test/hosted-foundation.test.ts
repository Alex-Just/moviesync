import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createHostedApp } from "../src/hosted/app.ts";
import type { AuthService } from "../src/hosted/auth.ts";
import type { HostedEnv } from "../src/hosted/env.ts";
import { HttpError } from "../src/hosted/errors.ts";
import {
  HOSTED_SECURITY_HEADERS,
  assertSameOriginJson,
  readBoundedJson,
  readBoundedText,
} from "../src/hosted/http.ts";
import { createTestDb } from "./helpers/d1-sqlite.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const ORIGIN = "https://movies.alexjust.xyz";

function fakeAuth(): AuthService {
  return {
    authenticate: async () => null,
    getUser: async (userId) => ({ id: userId }),
    verifyWebhook: async () => null,
  };
}

function makeEnv(db: HostedEnv["DB"]): HostedEnv {
  return {
    DB: db,
    APP_ORIGIN: ORIGIN,
    CLERK_ACCOUNTS_URL: "https://accounts.movies.alexjust.xyz",
    CLERK_FRONTEND_API: "https://clerk.movies.alexjust.xyz",
    CLERK_PUBLISHABLE_KEY: "pk_test_example",
    CLERK_SECRET_KEY: "sk_test_example",
  };
}

function parseHeadersFile(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s+([^:]+):\s*(.+?)\s*$/.exec(line);
    if (!match) continue;
    headers[match[1]!.trim().toLowerCase()] = match[2]!;
  }
  return headers;
}

test("hosted security headers match the Pages _headers file and differ from local CSP", () => {
  const csp = HOSTED_SECURITY_HEADERS["content-security-policy"];
  assert.ok(csp);
  assert.match(csp, /https:\/\/clerk\.movies\.alexjust\.xyz/);
  assert.match(
    csp,
    /script-src 'self' https:\/\/clerk\.movies\.alexjust\.xyz https:\/\/challenges\.cloudflare\.com https:\/\/\*\.protect\.clerk\.com;/,
  );
  assert.match(csp, /style-src 'self' 'unsafe-inline'/);
  assert.match(csp, /img-src 'self' https: data: https:\/\/img\.clerk\.com/);
  assert.match(csp, /worker-src 'self' blob:/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.notEqual(
    csp,
    "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
  );
  const fileHeaders = parseHeadersFile(
    readFileSync(path.join(ROOT, "src/recs/web/_headers"), "utf8"),
  );
  assert.deepEqual(fileHeaders, HOSTED_SECURITY_HEADERS);

  const wrangler = readFileSync(path.join(ROOT, "wrangler.toml"), "utf8");
  const frontendApi = /CLERK_FRONTEND_API\s*=\s*"([^"]+)"/.exec(wrangler)?.[1];
  const appOrigin = /APP_ORIGIN\s*=\s*"([^"]+)"/.exec(wrangler)?.[1];
  assert.equal(frontendApi, "https://clerk.movies.alexjust.xyz");
  assert.equal(appOrigin, ORIGIN);
  assert.ok(
    frontendApi !== undefined && csp.includes(frontendApi),
    "hosted CSP must allow the configured Clerk Frontend API origin",
  );
  assert.match(
    wrangler,
    /CLERK_ACCOUNTS_URL = "https:\/\/accounts\.movies\.alexjust\.xyz"/,
  );
});

test("test D1 schema creates all hosted tables and indexes", () => {
  const db = createTestDb();
  try {
    const tables = db
      .sql("SELECT name FROM sqlite_master WHERE type = 'table'")
      .map((row) => String(row.name));
    for (const table of [
      "accounts",
      "uploads",
      "user_titles",
      "user_ratings",
      "user_recommendations",
      "upload_skips",
      "user_skips",
      "sync_tokens",
      "criteria_presets",
    ]) {
      assert.ok(tables.includes(table), `missing table ${table}`);
    }
    const indexes = db
      .sql("SELECT name FROM sqlite_master WHERE type = 'index'")
      .map((row) => String(row.name));
    assert.ok(indexes.includes("idx_user_recs_rank"));
    assert.ok(indexes.includes("idx_sync_tokens_user"));
    assert.ok(indexes.includes("idx_criteria_presets_name"));
    assert.ok(indexes.includes("idx_criteria_presets_user"));
  } finally {
    db.close();
  }
});

test("deleting an upload cascades child rows and batched writes roll back on failure", async () => {
  const db = createTestDb();
  try {
    const now = "2026-12-28T00:00:00.000Z";
    await db.db
      .prepare(
        `INSERT INTO uploads(user_id, upload_id, schema_version, expected_recommendations,
          expected_ratings, expected_skips, generated_at, meta_json, profile_json, created_at)
         VALUES(?, ?, 1, 1, 1, 1, ?, '{}', '{}', ?)`,
      )
      .bind("u1", "up1", now, now)
      .run();
    await db.db
      .prepare(
        `INSERT INTO user_titles(user_id, upload_id, id, title, kind, genres, plot)
         VALUES(?, ?, ?, ?, 'film', '[]', '')`,
      )
      .bind("u1", "up1", "tt1", "Title")
      .run();
    await db.db
      .prepare(
        `INSERT INTO user_ratings(user_id, upload_id, title_id, site, raw_value, normalized, observed_at)
         VALUES(?, ?, ?, 'imdb', '8', 8, ?)`,
      )
      .bind("u1", "up1", "tt1", now)
      .run();
    await db.db
      .prepare(
        `INSERT INTO user_recommendations(user_id, upload_id, title_id, rank_score, score,
          base_score, source_count, site_mask, genres_text, signals, updated_at)
         VALUES(?, ?, ?, 9, 9, 8.8, 1, 1, '', '{}', ?)`,
      )
      .bind("u1", "up1", "tt1", now)
      .run();
    await db.db
      .prepare(
        `INSERT INTO upload_skips(user_id, upload_id, title_id, skipped_at)
         VALUES(?, ?, ?, ?)`,
      )
      .bind("u1", "up1", "tt1", now)
      .run();

    await db.db
      .prepare("DELETE FROM uploads WHERE user_id = ? AND upload_id = ?")
      .bind("u1", "up1")
      .run();
    for (const table of [
      "user_titles",
      "user_ratings",
      "user_recommendations",
      "upload_skips",
    ]) {
      const row = db.sql(`SELECT COUNT(*) AS n FROM ${table}`)[0]!;
      assert.equal(row.n, 0, `${table} should cascade`);
    }

    const good = db.db
      .prepare(
        "INSERT INTO accounts(user_id, created_at, updated_at) VALUES(?, ?, ?)",
      )
      .bind("u2", now, now);
    const duplicate = db.db
      .prepare(
        "INSERT INTO accounts(user_id, created_at, updated_at) VALUES(?, ?, ?)",
      )
      .bind("u2", now, now);
    await assert.rejects(() => db.db.batch([good, duplicate]));
    assert.equal(db.sql("SELECT COUNT(*) AS n FROM accounts")[0]!.n, 0);
  } finally {
    db.close();
  }
});

test("hosted app exposes public config/health with headers and JSON 404/405", async () => {
  const db = createTestDb();
  try {
    const env = makeEnv(db.db);
    const app = createHostedApp({ authFor: fakeAuth });
    const fetchApp = (urlPath: string, init?: RequestInit) =>
      app.fetch(new Request(`${ORIGIN}${urlPath}`, init), env);

    const configRes = await fetchApp("/api/config");
    assert.equal(configRes.status, 200);
    assert.deepEqual(await configRes.json(), {
      hosted: true,
      accountsUrl: "https://accounts.movies.alexjust.xyz",
      clerkFrontendApi: "https://clerk.movies.alexjust.xyz",
      clerkPublishableKey: "pk_test_example",
    });
    assert.equal(
      configRes.headers.get("content-security-policy"),
      HOSTED_SECURITY_HEADERS["content-security-policy"],
    );
    assert.equal(configRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(configRes.headers.get("cache-control"), "no-store");

    const healthRes = await fetchApp("/api/health");
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true });

    const missingRes = await fetchApp("/api/nope");
    assert.equal(missingRes.status, 401);
    assert.deepEqual(await missingRes.json(), { error: "Unauthorized" });
    assert.equal(missingRes.headers.get("cache-control"), "no-store");

    const nonApiMissingRes = await fetchApp("/nope");
    assert.equal(nonApiMissingRes.status, 404);
    assert.deepEqual(await nonApiMissingRes.json(), { error: "Not found" });
    assert.equal(nonApiMissingRes.headers.get("cache-control"), "no-store");

    const methodRes = await fetchApp("/api/config", { method: "POST" });
    assert.equal(methodRes.status, 405);
    assert.deepEqual(await methodRes.json(), { error: "Method not allowed" });
    assert.equal(methodRes.headers.get("allow"), "GET");

    const healthMethod = await fetchApp("/api/health", { method: "DELETE" });
    assert.equal(healthMethod.status, 405);
    assert.equal(healthMethod.headers.get("allow"), "GET");
  } finally {
    db.close();
  }
});

test("all non-public API routes default to auth and errors keep security headers", async () => {
  const db = createTestDb();
  try {
    const env = makeEnv(db.db);
    const app = createHostedApp({ authFor: fakeAuth });
    const fetchApp = (urlPath: string, init?: RequestInit) =>
      app.fetch(new Request(`${ORIGIN}${urlPath}`, init), env);
    const cases: Array<[string, string]> = [
      ["GET", "/api/me"],
      ["GET", "/api/me/tokens"],
      ["POST", "/api/me/tokens"],
      ["PUT", "/api/me/criteria"],
      ["GET", "/api/me/presets"],
      ["POST", "/api/me/presets"],
      ["PUT", "/api/me/presets/p1"],
      ["DELETE", "/api/me/presets/p1"],
      ["PUT", "/api/me/active-preset"],
      ["DELETE", "/api/me/data"],
      ["GET", "/api/recommendations"],
      ["GET", "/api/titles/tt1"],
      ["GET", "/api/skipped"],
      ["GET", "/api/profile"],
      ["GET", "/api/meta"],
      ["POST", "/api/titles/tt1/skip"],
      ["DELETE", "/api/titles/tt1/skip"],
      ["POST", "/api/sync/start"],
      ["POST", "/api/sync/u1/batches"],
      ["POST", "/api/sync/u1/commit"],
      ["GET", "/api/not-a-route"],
    ];
    for (const [method, pathname] of cases) {
      const res = await fetchApp(pathname, { method });
      assert.equal(res.status, 401, `${method} ${pathname}`);
      assert.equal(
        res.headers.get("cache-control"),
        "no-store",
        `${method} ${pathname}`,
      );
      assert.equal(
        res.headers.get("content-security-policy"),
        HOSTED_SECURITY_HEADERS["content-security-policy"],
        `${method} ${pathname}`,
      );
      if (pathname.startsWith("/api/sync/")) {
        assert.equal(res.headers.get("www-authenticate"), "Bearer");
      }
    }
    const config = await fetchApp("/api/config");
    assert.equal(config.status, 200);
    const health = await fetchApp("/api/health");
    assert.equal(health.status, 200);
    const webhook = await fetchApp("/api/webhooks/clerk", {
      method: "POST",
      body: "{}",
    });
    assert.equal(webhook.status, 400);
  } finally {
    db.close();
  }
});

test("bounded request readers enforce size caps and JSON parsing", async () => {
  const ok = await readBoundedJson(
    new Request("https://example.test/", {
      method: "POST",
      body: JSON.stringify({ a: 1 }),
    }),
    16,
  );
  assert.deepEqual(ok, { a: 1 });

  await assert.rejects(
    () =>
      readBoundedJson(
        new Request("https://example.test/", {
          method: "POST",
          body: JSON.stringify({ a: "too long" }),
        }),
        10,
      ),
    (error: unknown) =>
      error instanceof HttpError &&
      error.status === 413 &&
      error.message === "Request body too large",
  );

  await assert.rejects(
    () =>
      readBoundedJson(
        new Request("https://example.test/", { method: "POST", body: "{bad" }),
        100,
      ),
    (error: unknown) =>
      error instanceof HttpError &&
      error.status === 400 &&
      error.message === "Invalid JSON body",
  );

  assert.equal(
    await readBoundedText(
      new Request("https://example.test/", { method: "POST", body: "hello" }),
      5,
    ),
    "hello",
  );
  await assert.rejects(
    () =>
      readBoundedText(
        new Request("https://example.test/", { method: "POST", body: "hello" }),
        4,
      ),
    (error: unknown) => error instanceof HttpError && error.status === 413,
  );
});

test("assertSameOriginJson requires JSON and matching Origin/fetch-site", async () => {
  const base = {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
    },
    body: "{}",
  };
  await assert.doesNotReject(() =>
    assertSameOriginJson(
      new Request(`${ORIGIN}/api/me/criteria`, base),
      ORIGIN,
    ),
  );
  await assert.doesNotReject(() =>
    assertSameOriginJson(
      new Request(`${ORIGIN}/api/me/criteria`, {
        ...base,
        headers: { "content-type": "application/json", origin: ORIGIN },
      }),
      ORIGIN,
    ),
  );
  await assert.doesNotReject(() =>
    assertSameOriginJson(
      new Request(`${ORIGIN}/api/me/criteria`, {
        ...base,
        headers: {
          "content-type": "application/json; charset=utf-8",
          origin: ORIGIN,
          "sec-fetch-site": "none",
        },
      }),
      `${ORIGIN}/`,
    ),
  );

  const cases: Array<[RequestInit, number]> = [
    [
      { ...base, headers: { ...base.headers, "content-type": "text/plain" } },
      415,
    ],
    [
      {
        ...base,
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
        },
      },
      403,
    ],
    [
      {
        ...base,
        headers: { ...base.headers, origin: "https://evil.example" },
      },
      403,
    ],
    [
      {
        ...base,
        headers: { ...base.headers, "sec-fetch-site": "cross-site" },
      },
      403,
    ],
  ];
  for (const [init, status] of cases) {
    await assert.rejects(
      () =>
        assertSameOriginJson(
          new Request(`${ORIGIN}/api/me/criteria`, init),
          ORIGIN,
        ),
      (error: unknown) => error instanceof HttpError && error.status === status,
    );
  }
});
