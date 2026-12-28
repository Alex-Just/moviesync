import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RecsStore } from "../src/recs/db.ts";
import { pushRecsSnapshot } from "../src/recs/push.ts";
import type { RecsSnapshot } from "../src/recs/snapshot.ts";
import type { RecommendationRecord, RecSignals } from "../src/recs/types.ts";
import {
  createHostedTestApp,
  createSyncTokenViaApi,
} from "./helpers/hosted-app.ts";
import type { HostedTestApp } from "./helpers/hosted-app.ts";
import {
  startHostedBridge,
  type HostedBridge,
} from "./helpers/hosted-bridge.ts";

const CLI = path.resolve(import.meta.dirname, "../src/cli.ts");
const APP_ORIGIN = "https://movies.alexjust.xyz";

function makeRecord(input: {
  id: string;
  title: string;
  year: number;
  kind?: "film" | "tv";
  score: number;
}): RecommendationRecord {
  const signals: RecSignals = {
    kp: {
      rank: 1,
      kpId: input.id,
      title: input.title,
      countries: ["США"],
    },
  };
  return {
    title: {
      id: input.id,
      imdbId: input.id,
      title: input.title,
      year: input.year,
      kind: input.kind ?? "film",
      genres: ["Drama"],
      plot: `Plot for ${input.title}`,
    },
    signals,
    rankScore: input.score,
    score: input.score - 0.1,
    baseScore: input.score - 0.2,
    sourceCount: 1,
    baseSourceCount: 1,
    updatedAt: "2026-12-27T12:00:00.000Z",
  };
}

function seedLocalDb(homeDir: string): string {
  const dbPath = path.join(homeDir, "recs.sqlite3");
  const store = new RecsStore(dbPath);
  try {
    for (const [id, title, year, kind] of [
      ["tt0000001", "Pick One", 1999, "film"],
      ["tt0000002", "Pick Two", 2020, "tv"],
      ["tt0000003", "Skipped One", 2001, "film"],
    ] as const) {
      store.upsertTitle({ id, title, year, kind, genres: ["Drama"], plot: "" });
    }
    store.replaceRecommendations(
      [
        makeRecord({
          id: "tt0000001",
          title: "Pick One",
          year: 1999,
          score: 9.2,
        }),
        makeRecord({
          id: "tt0000002",
          title: "Pick Two",
          year: 2020,
          kind: "tv",
          score: 8.8,
        }),
        makeRecord({
          id: "tt0000003",
          title: "Skipped One",
          year: 2001,
          score: 8.5,
        }),
      ],
      "2026-12-27T12:00:00.000Z",
    );
    store.replaceRatingsForSite(
      "imdb",
      [
        {
          titleId: "tt0000001",
          rawValue: "9",
          normalized: 9,
          siteKey: "tt0000001",
        },
      ],
      "2026-12-27T11:00:00.000Z",
    );
    store.skipTitle("tt0000003", "2026-12-27T13:00:00.000Z");
    store.setMetaValue("last_refresh_at", "2026-12-27T12:00:00.000Z");
  } finally {
    store.close();
  }
  return dbPath;
}

function addLocalPick(dbPath: string): void {
  const store = new RecsStore(dbPath);
  try {
    const existing = store.exportRecsSnapshot().recommendations;
    store.upsertTitle({
      id: "tt0000004",
      title: "New Pick",
      year: 2022,
      kind: "film",
      genres: ["Drama"],
      plot: "",
    });
    store.replaceRecommendations(
      [
        ...existing,
        makeRecord({
          id: "tt0000004",
          title: "New Pick",
          year: 2022,
          score: 9.5,
        }),
      ],
      "2026-12-28T01:00:00.000Z",
    );
  } finally {
    store.close();
  }
}

function waitForExit(
  child: ReturnType<typeof spawn>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", reject);
    child.once("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

async function runCli(
  args: string[],
  token?: string,
  extraEnv: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.MOVIESYNC_RECS_TOKEN;
  delete env.MOVIESYNC_RECS_SERVER;
  if (token !== undefined) env.MOVIESYNC_RECS_TOKEN = token;
  Object.assign(env, extraEnv);
  const child = spawn(process.execPath, [CLI, ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return waitForExit(child);
}

async function bridgeGet(
  bridge: HostedBridge,
  pathname: string,
  userToken = "alice",
): Promise<{
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: tests assert arbitrary JSON response shapes
  body: any;
}> {
  const res = await fetch(`${bridge.url}${pathname}`, {
    headers: { authorization: `Bearer ${userToken}` },
  });
  return { status: res.status, body: await res.json() };
}

async function bridgeMutation(
  bridge: HostedBridge,
  pathname: string,
  method: string,
): Promise<Response> {
  return fetch(`${bridge.url}${pathname}`, {
    method,
    headers: {
      authorization: "Bearer alice",
      "content-type": "application/json",
      origin: APP_ORIGIN,
      "sec-fetch-site": "same-origin",
    },
  });
}

async function setupE2E(): Promise<{
  ctx: HostedTestApp;
  bridge: HostedBridge;
  token: string;
  homeDir: string;
  dbPath: string;
}> {
  const ctx = createHostedTestApp();
  const bridge = await startHostedBridge(ctx.app, ctx.env);
  const { token } = await createSyncTokenViaApi(ctx, "alice");
  const homeDir = mkdtempSync(path.join(os.tmpdir(), "moviesync-push-e2e-"));
  const dbPath = seedLocalDb(homeDir);
  return { ctx, bridge, token, homeDir, dbPath };
}

async function teardownE2E(setup: {
  ctx: HostedTestApp;
  bridge: HostedBridge;
  homeDir: string;
}): Promise<void> {
  await setup.bridge.close();
  setup.ctx.close();
  rmSync(setup.homeDir, { recursive: true, force: true });
}

test("pushRecsSnapshot uploads a local snapshot through the loopback bridge", async () => {
  const setup = await setupE2E();
  try {
    const store = new RecsStore(setup.dbPath);
    let snapshot: RecsSnapshot;
    try {
      snapshot = store.exportRecsSnapshot("2026-12-28T00:00:00.000Z");
    } finally {
      store.close();
    }
    const result = await pushRecsSnapshot({
      server: setup.bridge.url,
      token: setup.token,
      snapshot,
    });
    assert.equal(result.counts.recommendations, 3);
    assert.equal(result.counts.ratings, 1);
    assert.equal(result.counts.skips, 1);

    const recs = await bridgeGet(setup.bridge, "/api/recommendations");
    assert.equal(recs.status, 200);
    assert.equal(recs.body.total, 2);
    assert.deepEqual(
      recs.body.items
        .map((item: { title: { id: string } }) => item.title.id)
        .sort(),
      ["tt0000001", "tt0000002"],
    );
    const skipped = await bridgeGet(setup.bridge, "/api/skipped");
    assert.equal(skipped.body.total, 1);
    assert.equal(skipped.body.items[0].title.id, "tt0000003");
    const meta = await bridgeGet(setup.bridge, "/api/meta");
    assert.equal(meta.body.totalRecommendations, 2);
    assert.equal(meta.body.skippedCount, 1);
    assert.equal(meta.body.totalTitles, 1);
    const profile = await bridgeGet(setup.bridge, "/api/profile");
    assert.equal(profile.body.totalTitles, 1);
  } finally {
    await teardownE2E(setup);
  }
});

test("moviesync recs push CLI syncs via MOVIESYNC_RECS_TOKEN and prints a safe summary", async () => {
  const setup = await setupE2E();
  try {
    const run = await runCli(
      ["recs", "push", "--home", setup.homeDir, "--server", setup.bridge.url],
      setup.token,
    );
    assert.equal(run.code, 0, run.stderr);
    const summary = `Synced to ${setup.bridge.url}: 3 picks, 1 ratings, 1 skips.`;
    assert.equal(run.stdout.trim(), summary);
    assert.equal(run.stdout.includes(setup.token), false);
    assert.equal(run.stderr.includes(setup.token), false);

    const recs = await bridgeGet(setup.bridge, "/api/recommendations");
    assert.equal(recs.status, 200);
    assert.equal(recs.body.total, 2);
    const meta = await bridgeGet(setup.bridge, "/api/meta");
    assert.equal(meta.body.skippedCount, 1);
  } finally {
    await teardownE2E(setup);
  }
});

test("CLI uses MOVIESYNC_RECS_SERVER when --server is omitted", async () => {
  const setup = await setupE2E();
  try {
    const run = await runCli(
      ["recs", "push", "--home", setup.homeDir],
      setup.token,
      { MOVIESYNC_RECS_SERVER: setup.bridge.url },
    );
    assert.equal(run.code, 0, run.stderr);
    assert.equal(
      run.stdout.trim(),
      `Synced to ${setup.bridge.url}: 3 picks, 1 ratings, 1 skips.`,
    );
  } finally {
    await teardownE2E(setup);
  }
});

test("CLI reports missing token, missing DB, and invalid token without leaking the token", async () => {
  const setup = await setupE2E();
  const emptyHome = mkdtempSync(
    path.join(os.tmpdir(), "moviesync-push-empty-"),
  );
  try {
    const missingToken = await runCli([
      "recs",
      "push",
      "--home",
      setup.homeDir,
      "--server",
      setup.bridge.url,
    ]);
    assert.equal(missingToken.code, 2);
    assert.match(missingToken.stderr, /MOVIESYNC_RECS_TOKEN/);
    assert.match(missingToken.stderr, /recs push/);

    const missingDb = await runCli(
      ["recs", "push", "--home", emptyHome, "--server", setup.bridge.url],
      setup.token,
    );
    assert.equal(missingDb.code, 1);
    assert.match(missingDb.stderr, /moviesync recs refresh/);
    assert.equal(missingDb.stderr.includes(setup.token), false);

    const invalidToken = "msr_invalid_token_value";
    const invalid = await runCli(
      ["recs", "push", "--home", setup.homeDir, "--server", setup.bridge.url],
      invalidToken,
    );
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /new token/i);
    assert.equal(invalid.stderr.includes(invalidToken), false);
    assert.equal(invalid.stdout.includes(invalidToken), false);
  } finally {
    rmSync(emptyHome, { recursive: true, force: true });
    await teardownE2E(setup);
  }
});

test("web skips stay account-owned across a later CLI push and snapshot updates apply", async () => {
  const setup = await setupE2E();
  try {
    const first = await runCli(
      ["recs", "push", "--home", setup.homeDir, "--server", setup.bridge.url],
      setup.token,
    );
    assert.equal(first.code, 0, first.stderr);

    const webSkip = await bridgeMutation(
      setup.bridge,
      "/api/titles/tt0000002/skip",
      "POST",
    );
    assert.equal(webSkip.status, 200);
    const webUnskip = await bridgeMutation(
      setup.bridge,
      "/api/titles/tt0000003/skip",
      "DELETE",
    );
    assert.equal(webUnskip.status, 200);

    addLocalPick(setup.dbPath);
    const second = await runCli(
      ["recs", "push", "--home", setup.homeDir, "--server", setup.bridge.url],
      setup.token,
    );
    assert.equal(second.code, 0, second.stderr);
    assert.equal(
      second.stdout.trim(),
      `Synced to ${setup.bridge.url}: 4 picks, 1 ratings, 1 skips.`,
    );

    const recs = await bridgeGet(setup.bridge, "/api/recommendations");
    assert.equal(recs.body.total, 3);
    assert.deepEqual(
      recs.body.items
        .map((item: { title: { id: string } }) => item.title.id)
        .sort(),
      ["tt0000001", "tt0000003", "tt0000004"],
    );
    const skipped = await bridgeGet(setup.bridge, "/api/skipped");
    assert.equal(skipped.body.total, 1);
    assert.equal(skipped.body.items[0].title.id, "tt0000002");
    const meta = await bridgeGet(setup.bridge, "/api/meta");
    assert.equal(meta.body.totalRecommendations, 3);
    assert.equal(meta.body.skippedCount, 1);
  } finally {
    await teardownE2E(setup);
  }
});
