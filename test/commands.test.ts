import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChromeSession } from "../src/browser.ts";
import {
  preflightAll,
  readAll,
  runCheck,
  runLogin,
  runSync,
  type CommandContext,
} from "../src/commands.ts";
import type { AppPaths, Config } from "../src/config.ts";
import { InterruptedError, SiteError } from "../src/errors.ts";
import { SITES, type Site } from "../src/scales.ts";
import { makeSnapshot } from "../src/snapshot.ts";
import { StateStore } from "../src/state.ts";
import type {
  FilmQuery,
  IdentityResult,
  RatedRow,
  ResolveTargetResult,
  SiteAdapter,
  SiteSnapshot,
  TargetRef,
} from "../src/types.ts";

const tmp = mkdtempSync(path.join(os.tmpdir(), "moviesync-commands-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));
let dbCounter = 0;
function freshDb(): string {
  dbCounter += 1;
  return path.join(tmp, `state-${dbCounter}.sqlite3`);
}

const CONFIG: Config = {
  critickerUsername: "sample_criticker",
  imdbUserId: "ur12345678",
  kinopoiskUserId: "1234567",
  letterboxdUsername: "sample_user",
  movielensUsername: "sample_movielens",
  myshowsUsername: "sample_myshows",
};

function normalizeForFake(site: Site, value: number): number {
  if (site === "letterboxd" || site === "movielens" || site === "myshows")
    return Math.round(value * 2);
  if (site === "criticker")
    return Math.min(10, Math.max(1, Math.round(value / 10)));
  return value;
}

function refFor(site: Site, film: FilmQuery): ResolveTargetResult {
  const nativeKey =
    site === "criticker"
      ? `/film/${film.imdbId}/`
      : site === "kinopoisk"
        ? `kp:${film.imdbId}`
        : site === "letterboxd"
          ? `film:${film.imdbId}`
          : film.imdbId;
  return {
    ok: true,
    ref: {
      site,
      imdbId: film.imdbId,
      nativeKey,
      filmId: site === "kinopoisk" ? film.imdbId.replace("tt", "") : undefined,
    },
  };
}

class FakeAdapter implements SiteAdapter {
  site: Site;
  present: RatedRow[] = [];
  checkQueue: IdentityResult[] = [];
  checkResult: IdentityResult;
  readError?: Error;
  writeError?: SiteError | ((ref: TargetRef, value: number) => void);
  reads = 0;
  checkCalls = 0;
  writes: { ref: TargetRef; value: number }[] = [];

  constructor(site: Site) {
    this.site = site;
    this.checkResult = { ok: true, observed: "ok" };
  }

  loginUrl(): string {
    if (this.site === "letterboxd") return "https://letterboxd.com/";
    if (this.site === "kinopoisk") return "https://www.kinopoisk.ru/";
    if (this.site === "criticker") return "https://www.criticker.com/ratings/";
    if (this.site === "movielens") return "https://movielens.org/profile";
    if (this.site === "myshows") return "https://en.myshows.me/";
    return "https://www.imdb.com/";
  }

  async checkIdentity(): Promise<IdentityResult> {
    this.checkCalls += 1;
    if (this.checkQueue.length > 0) return this.checkQueue.shift()!;
    return this.checkResult;
  }

  async read(): Promise<SiteSnapshot> {
    this.reads += 1;
    if (this.readError) throw this.readError;
    return makeSnapshot(this.site, this.present);
  }

  async resolveTarget(
    _session: unknown,
    film: FilmQuery,
  ): Promise<ResolveTargetResult> {
    return refFor(this.site, film);
  }

  async write(_session: unknown, ref: TargetRef, value: number): Promise<void> {
    this.writes.push({ ref, value });
    if (typeof this.writeError === "function") this.writeError(ref, value);
    else if (this.writeError) throw this.writeError;
    this.present.push({
      site: this.site,
      nativeKey: ref.nativeKey,
      rawValue: value,
      normalized: normalizeForFake(this.site, value),
      imdbId: ref.imdbId,
      kind: "film",
      title: `Film ${ref.imdbId}`,
      year: 2020,
    });
  }
}

interface SetupOptions {
  overrides?: Partial<Record<Site, FakeAdapter>>;
  yes?: boolean;
  verbose?: boolean;
  limit?: number;
  confirmAnswer?: boolean;
  seed?: boolean;
}

function setup(opts: SetupOptions = {}) {
  const dbPath = freshDb();
  const store = new StateStore(dbPath);
  const adapters = {} as Record<Site, FakeAdapter>;
  for (const site of SITES) {
    const fake = opts.overrides?.[site] ?? new FakeAdapter(site);
    if (opts.seed) {
      if (site === "letterboxd" && fake.present.length === 0) {
        fake.present.push({
          site: "letterboxd",
          nativeKey: "film:1",
          rawValue: 4.5,
          normalized: 9,
          imdbId: "tt1",
          kind: "film",
          title: "Dune: Part Two",
          year: 2024,
        });
      }
    }
    adapters[site] = fake;
  }
  const out: string[] = [];
  const errs: string[] = [];
  const prompts: string[] = [];
  const sleeps: number[] = [];
  const loginPages: string[] = [];
  const session = {
    newPage: async (url: string) => {
      loginPages.push(url);
      return {} as never;
    },
  } as unknown as ChromeSession;
  const ctx: CommandContext = {
    session,
    adapters,
    store,
    config: CONFIG,
    paths: {} as AppPaths,
    write: (line) => void out.push(line),
    writeErr: (line) => void errs.push(line),
    confirm: async (prompt) => {
      prompts.push(prompt);
      return opts.confirmAnswer ?? false;
    },
    sleep: async (ms) => void sleeps.push(ms),
    now: () => new Date("2026-12-20T22:15:00Z"),
    yes: opts.yes ?? false,
    limit: opts.limit,
    verbose: opts.verbose ?? false,
  };
  return {
    ctx,
    adapters,
    out,
    errs,
    prompts,
    sleeps,
    loginPages,
    store,
    dbPath,
  };
}

function rawRows(dbPath: string, table: string): Record<string, unknown>[] {
  const raw = new DatabaseSync(dbPath);
  const rows = raw.prepare(`SELECT * FROM ${table}`).all() as Record<
    string,
    unknown
  >[];
  raw.close();
  return rows.map((row) => ({ ...row }));
}

test("preflightAll reports failing identities with a login hint and performs no reads", async () => {
  const { ctx, adapters } = setup({
    overrides: {
      kinopoisk: Object.assign(new FakeAdapter("kinopoisk"), {
        checkResult: { ok: false, reason: "wrong_account", observed: "999" },
      }),
    },
  });
  await assert.rejects(preflightAll(ctx), (error: unknown) => {
    assert.ok(error instanceof SiteError);
    assert.equal(error.kind, "auth");
    assert.match(
      error.message,
      /Kinopoisk: wrong_account \(logged in as 999\)/,
    );
    assert.match(error.message, /moviesync login/);
    return true;
  });
  for (const site of SITES) assert.equal(adapters[site].reads, 0);

  adapters.kinopoisk.checkResult = { ok: true, observed: "1234567" };
  await preflightAll(ctx);
});

test("readAll stops cooperatively when its signal is aborted", async () => {
  const { ctx, adapters } = setup({ seed: true });
  ctx.signal = AbortSignal.abort();
  await assert.rejects(readAll(ctx), InterruptedError);
  for (const site of SITES) assert.equal(adapters[site].reads, 0);
});

test("readAll wraps adapter read failures with the site label", async () => {
  const imdb = new FakeAdapter("imdb");
  imdb.readError = new SiteError("schema", "page changed");
  const { ctx, adapters } = setup({ overrides: { imdb } });
  await assert.rejects(readAll(ctx), (error: unknown) => {
    assert.ok(error instanceof SiteError);
    assert.equal(error.kind, "schema");
    assert.match(error.message, /Failed to read IMDb: page changed/);
    return true;
  });
  assert.equal(adapters.letterboxd.reads, 1);
  assert.equal(adapters.imdb.reads, 1);

  imdb.readError = undefined;
  const snapshots = await readAll(ctx);
  assert.deepEqual(Object.keys(snapshots), [...SITES]);
});

test("runCheck writes the report, returns 0 and never writes ratings or creates a run", async () => {
  const { ctx, adapters, out, dbPath } = setup({ seed: true });
  const code = await runCheck(ctx);
  assert.equal(code, 0);
  for (const site of SITES) assert.equal(adapters[site].writes.length, 0);
  const text = out.join("\n");
  assert.match(text, /Moviesync — 2026-12-20 22:15 UTC/);
  assert.match(text, /Would add 5 ratings:/);
  assert.equal(rawRows(dbPath, "runs").length, 0);
});

test("runSync respects a declined confirmation and writes nothing", async () => {
  const { ctx, adapters, out, prompts, dbPath } = setup({
    seed: true,
    confirmAnswer: false,
  });
  const code = await runSync(ctx);
  assert.equal(code, 0);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0] ?? "", /Apply 5 addition\(s\)\? \[y\/N\]/);
  for (const site of SITES) assert.equal(adapters[site].writes.length, 0);
  assert.match(out.join("\n"), /Cancelled\. Nothing was changed\./);
  assert.equal(rawRows(dbPath, "runs").length, 0);
});

test("runSync revalidates account identity after confirmation before writing", async () => {
  const kinopoisk = new FakeAdapter("kinopoisk");
  kinopoisk.checkQueue = [
    { ok: true, observed: "1234567" },
    { ok: false, reason: "wrong_account", observed: "999" },
  ];
  const { ctx, adapters, out, dbPath } = setup({
    seed: true,
    confirmAnswer: true,
    overrides: { kinopoisk },
  });
  await assert.rejects(runSync(ctx), (error: unknown) => {
    assert.ok(error instanceof SiteError);
    assert.equal(error.kind, "auth");
    assert.match(
      error.message,
      /Kinopoisk: wrong_account \(logged in as 999\)/,
    );
    return true;
  });
  for (const site of SITES) assert.equal(adapters[site].writes.length, 0);
  assert.equal(rawRows(dbPath, "runs").length, 0);
  assert.equal(rawRows(dbPath, "actions").length, 0);
  assert.match(out.join("\n"), /Would add 5 ratings:/);
});

test("runSync with --yes writes, verifies, records the run and returns 0", async () => {
  const { ctx, adapters, out, prompts, dbPath } = setup({
    seed: true,
    yes: true,
  });
  const code = await runSync(ctx);
  assert.equal(code, 0);
  assert.equal(prompts.length, 0);
  assert.equal(adapters.letterboxd.writes.length, 0);
  assert.equal(adapters.kinopoisk.writes.length, 1);
  assert.equal(adapters.criticker.writes.length, 1);
  assert.equal(adapters.imdb.writes.length, 1);
  assert.equal(adapters.movielens.writes.length, 1);
  assert.equal(adapters.myshows.writes.length, 1);
  assert.match(
    out.join("\n"),
    /Sync complete — 5 added, 5 verified, 0 failed, 0 unverified, 0 skipped \(already rated\), 0 not attempted\./,
  );
  const runs = rawRows(dbPath, "runs");
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.mode, "sync");
  assert.equal(runs[0]?.planned, 5);
  assert.equal(runs[0]?.applied, 5);
  assert.equal(runs[0]?.verified, 5);
  assert.equal(runs[0]?.failed, 0);
  assert.equal(runs[0]?.skipped, 0);
  assert.ok(runs[0]?.finished_at);
  assert.deepEqual(
    rawRows(dbPath, "actions").map((a) => a.status),
    ["verified", "verified", "verified", "verified", "verified"],
  );
});

test("runSync returns 1 when any write fails or remains unverified", async () => {
  const criticker = new FakeAdapter("criticker");
  criticker.writeError = new SiteError("rejected", "not accepted");
  const { ctx, adapters, out, dbPath } = setup({
    seed: true,
    yes: true,
    overrides: { criticker },
  });
  const code = await runSync(ctx);
  assert.equal(code, 1);
  assert.equal(adapters.kinopoisk.writes.length, 1);
  assert.equal(adapters.imdb.writes.length, 1);
  assert.equal(adapters.movielens.writes.length, 1);
  assert.equal(adapters.myshows.writes.length, 1);
  assert.equal(adapters.criticker.writes.length, 1);
  assert.match(out.join("\n"), /4 added, 4 verified, 1 failed, 0 unverified/);
  assert.match(out.join("\n"), /Criticker .*not accepted/);
  const runs = rawRows(dbPath, "runs");
  assert.equal(runs[0]?.failed, 1);
  assert.equal(runs[0]?.verified, 4);
});

test("runLogin exits 130 immediately when already aborted", async () => {
  const { ctx, loginPages, adapters } = setup();
  ctx.signal = AbortSignal.abort();
  const code = await runLogin(ctx, { pollMs: 1, maxPolls: 2 });
  assert.equal(code, 130);
  assert.deepEqual(loginPages, []);
  assert.equal(adapters.letterboxd.checkCalls, 0);
});

test("runLogin opens login tabs, polls until all identities pass and prints only changes", async () => {
  const overrides: Partial<Record<Site, FakeAdapter>> = {};
  for (const site of SITES) {
    const fake = new FakeAdapter(site);
    fake.checkResult = {
      ok: true,
      observed:
        site === "letterboxd"
          ? CONFIG.letterboxdUsername
          : site === "kinopoisk"
            ? CONFIG.kinopoiskUserId
            : site === "criticker"
              ? CONFIG.critickerUsername
              : CONFIG.imdbUserId,
    };
    overrides[site] = fake;
  }
  overrides.kinopoisk!.checkQueue = [
    { ok: false, reason: "not_logged_in" },
    { ok: true, observed: "1234567" },
  ];
  const { ctx, adapters, out, errs, sleeps, loginPages } = setup({ overrides });
  const code = await runLogin(ctx, { pollMs: 7, maxPolls: 3 });
  assert.equal(code, 0);
  assert.deepEqual(loginPages, [
    "https://letterboxd.com/",
    "https://www.kinopoisk.ru/",
    "https://www.criticker.com/ratings/",
    "https://www.imdb.com/",
    "https://movielens.org/profile",
    "https://en.myshows.me/",
  ]);
  assert.deepEqual(sleeps, [7]);
  assert.equal(adapters.kinopoisk.checkCalls, 2);
  assert.equal(adapters.letterboxd.checkCalls, 2);
  const text = out.join("\n");
  assert.match(text, /Letterboxd: logged in as sample_user/);
  assert.match(text, /Kinopoisk: not_logged_in/);
  assert.match(text, /Kinopoisk: logged in as 1234567/);
  assert.match(text, /All six sites are logged in\./);
  assert.equal((text.match(/Letterboxd: logged in/g) ?? []).length, 1);
  assert.deepEqual(errs, []);
});

test("runLogin returns 1 when polling is exhausted", async () => {
  const kinopoisk = new FakeAdapter("kinopoisk");
  kinopoisk.checkResult = { ok: false, reason: "not_logged_in" };
  const overrides: Partial<Record<Site, FakeAdapter>> = { kinopoisk };
  for (const site of SITES) {
    if (site === "kinopoisk") continue;
    const fake = new FakeAdapter(site);
    fake.checkResult = { ok: true, observed: "ok" };
    overrides[site] = fake;
  }
  const { ctx, adapters, out, errs, sleeps } = setup({ overrides });
  const code = await runLogin(ctx, { pollMs: 5, maxPolls: 2 });
  assert.equal(code, 1);
  assert.deepEqual(sleeps, [5]);
  assert.equal(adapters.kinopoisk.checkCalls, 2);
  assert.match(out.join("\n"), /Kinopoisk: not_logged_in/);
  assert.match(errs.join("\n"), /Login was not completed/);
});
