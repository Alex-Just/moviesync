import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChromeSession } from "../src/browser.ts";
import type { Config } from "../src/config.ts";
import { SiteError } from "../src/errors.ts";
import { applyPlan, type ExecutorOptions } from "../src/executor.ts";
import { SITES, writeValue, type Site } from "../src/scales.ts";
import { makeSnapshot } from "../src/snapshot.ts";
import { StateStore } from "../src/state.ts";
import type {
  AddAction,
  IdentityResult,
  PlanResult,
  RatedRow,
  SiteAdapter,
  SiteSnapshot,
  TargetRef,
} from "../src/types.ts";

const tmp = mkdtempSync(path.join(os.tmpdir(), "moviesync-executor-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));
let dbCounter = 0;
function freshDb(): string {
  dbCounter += 1;
  return path.join(tmp, `state-${dbCounter}.sqlite3`);
}

function normalizeForFake(site: Site, value: number): number {
  if (site === "letterboxd" || site === "movielens" || site === "myshows")
    return Math.round(value * 2);
  if (site === "criticker")
    return Math.min(10, Math.max(1, Math.round(value / 10)));
  return value;
}

function nativeKeyFor(target: Site, imdbId: string): string {
  if (target === "criticker") return `/film/film-${imdbId}/`;
  if (target === "kinopoisk") return `kp:${imdbId}`;
  if (target === "letterboxd") return `film:${imdbId}`;
  return imdbId;
}

function action(
  target: Site,
  imdbId: string,
  normalized: number,
  nativeKey?: string,
): AddAction {
  const ref: TargetRef = {
    site: target,
    imdbId,
    nativeKey: nativeKey ?? nativeKeyFor(target, imdbId),
  };
  if (target === "criticker") ref.titleId = `t-${imdbId}`;
  if (target === "kinopoisk")
    ref.filmId = nativeKeyFor(target, imdbId).replace("kp:", "");
  if (target === "letterboxd") ref.filmId = imdbId.replace("tt", "10");
  return {
    imdbId,
    title: `Film ${imdbId}`,
    year: 2020,
    target,
    source: "letterboxd",
    normalized,
    targetValue: writeValue(target, normalized),
    targetRef: ref,
  };
}

function planOf(actions: AddAction[]): PlanResult {
  return {
    actions,
    allPlannedCount: actions.length,
    filmsConsidered: actions.length,
    tvConsidered: 0,
    complete: 0,
    tvComplete: 0,
    differingComplete: [],
    differingTvComplete: [],
    alreadyRatedNative: 0,
    perTargetPlanned: {
      letterboxd: 0,
      kinopoisk: 0,
      criticker: 0,
      imdb: 0,
      movielens: 0,
      myshows: 0,
    },
    perSourcePlanned: {
      letterboxd: 0,
      kinopoisk: 0,
      criticker: 0,
      imdb: 0,
      movielens: 0,
      myshows: 0,
    },
    conflicts: [],
    unresolved: [],
  };
}

function nativeRow(
  site: Site,
  nativeKey: string,
  normalized: number,
  imdbId?: string,
): RatedRow {
  const row: RatedRow = {
    site,
    nativeKey,
    rawValue:
      site === "letterboxd"
        ? normalized / 2
        : site === "criticker"
          ? normalized * 10
          : normalized,
    normalized,
    kind: "film",
    title: `Film ${imdbId ?? nativeKey}`,
  };
  if (imdbId) row.imdbId = imdbId;
  return row;
}

class FakeSite {
  site: Site;
  present: RatedRow[] = [];
  writes: { ref: TargetRef; value: number }[] = [];
  readCalls = 0;
  onRead?: (call: number, self: FakeSite) => SiteSnapshot;
  onWrite?: (
    call: number,
    ref: TargetRef,
    value: number,
    self: FakeSite,
  ) => "ok" | undefined;
  persistOnWrite = true;
  identity: IdentityResult = { ok: true, observed: "ok" };
  identityCalls = 0;
  onCheckIdentity?: (call: number, self: FakeSite) => void;

  constructor(site: Site) {
    this.site = site;
  }

  async checkIdentity(): Promise<IdentityResult> {
    this.identityCalls += 1;
    this.onCheckIdentity?.(this.identityCalls, this);
    return this.identity;
  }

  snapshot(): SiteSnapshot {
    return makeSnapshot(this.site, this.present);
  }

  read(): SiteSnapshot {
    this.readCalls += 1;
    if (this.onRead) return this.onRead(this.readCalls, this);
    return this.snapshot();
  }

  async write(ref: TargetRef, value: number): Promise<void> {
    const call = this.writes.length + 1;
    this.writes.push({ ref, value });
    if (this.onWrite) {
      const result = this.onWrite(call, ref, value, this);
      if (result === "ok") return;
    }
    if (this.persistOnWrite) {
      this.present.push(
        nativeRow(
          this.site,
          ref.nativeKey,
          normalizeForFake(this.site, value),
          ref.imdbId,
        ),
      );
    }
  }
}

function adapterFor(fake: FakeSite): SiteAdapter {
  return {
    site: fake.site,
    loginUrl: () => "https://example.test/",
    checkIdentity: async () => fake.checkIdentity(),
    read: async () => fake.read(),
    resolveTarget: async () => ({ ok: false, reason: "unused" }),
    write: async (_session, ref, value) => fake.write(ref, value),
  };
}

function setup(actions: AddAction[], fakes?: Partial<Record<Site, FakeSite>>) {
  const dbPath = freshDb();
  const store = new StateStore(dbPath);
  const bySite = {} as Record<Site, FakeSite>;
  for (const site of SITES) bySite[site] = fakes?.[site] ?? new FakeSite(site);
  const adapters = {} as Record<Site, SiteAdapter>;
  for (const site of SITES) adapters[site] = adapterFor(bySite[site]);
  const runId = store.startRun("sync", actions.length);
  const sleeps: number[] = [];
  const opts: ExecutorOptions = {
    session: {} as ChromeSession,
    adapters,
    store,
    config: {} as Config,
    log: () => {},
    sleep: async (ms) => void sleeps.push(ms),
    writeDelayMs: 0,
    random: () => 0,
  };
  return { dbPath, store, runId, bySite, adapters, sleeps, opts };
}

function dbActions(dbPath: string): Record<string, unknown>[] {
  const raw = new DatabaseSync(dbPath);
  const rows = raw.prepare("SELECT * FROM actions ORDER BY id").all() as Record<
    string,
    unknown
  >[];
  raw.close();
  return rows.map((row) => ({ ...row }));
}

test("happy path writes once per site and verifies both ratings", async () => {
  const actions = [
    action("kinopoisk", "tt1", 9),
    action("criticker", "tt2", 8),
  ];
  const { dbPath, store, runId, bySite, opts, sleeps } = setup(actions);
  const result = await applyPlan(opts, planOf(actions), runId);
  assert.equal(result.applied, 2);
  assert.equal(result.verified, 2);
  assert.equal(result.unverified, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.skippedAlreadyRated, 0);
  assert.equal(result.notAttempted, 0);
  assert.deepEqual(result.errors, []);
  assert.equal(bySite.kinopoisk.writes.length, 1);
  assert.equal(bySite.kinopoisk.writes[0]?.value, 9);
  assert.equal(bySite.criticker.writes.length, 1);
  assert.equal(bySite.criticker.writes[0]?.value, 80);
  assert.equal(sleeps.length, 2);
  const rows = dbActions(dbPath);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((r) => r.status),
    ["verified", "verified"],
  );
  store.close();
});

test("TV actions write once and verify against TV snapshot rows", async () => {
  const tvAction: AddAction = {
    ...action("imdb", "ttShow", 8),
    kind: "tv",
    title: "A Show",
    source: "criticker",
  };
  const imdbFake = new FakeSite("imdb");
  imdbFake.persistOnWrite = false;
  imdbFake.onWrite = (_call, _ref, _value, self) => {
    self.present.push({
      site: "imdb",
      nativeKey: "ttShow",
      rawValue: 8,
      normalized: 8,
      imdbId: "ttShow",
      kind: "tv",
      title: "A Show",
    });
    return "ok";
  };
  const { dbPath, store, runId, bySite, opts } = setup([tvAction], {
    imdb: imdbFake,
  });
  const result = await applyPlan(opts, planOf([tvAction]), runId);
  assert.equal(result.applied, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.unverified, 0);
  assert.equal(result.failed, 0);
  assert.equal(bySite.imdb.writes.length, 1);
  assert.equal(bySite.imdb.writes[0]?.value, 8);
  assert.deepEqual(
    dbActions(dbPath).map((row) => row.status),
    ["verified"],
  );
  store.close();
});

test("pre-batch refresh skips a film already rated under a native key with no IMDb mapping", async () => {
  const act = action("criticker", "tt1", 8);
  const fake = new FakeSite("criticker");
  fake.present = [nativeRow("criticker", act.targetRef.nativeKey, 9)];
  const { dbPath, store, runId, opts } = setup([act], { criticker: fake });
  const result = await applyPlan(opts, planOf([act]), runId);
  assert.equal(fake.writes.length, 0);
  assert.equal(result.applied, 0);
  assert.equal(result.verified, 0);
  assert.equal(result.skippedAlreadyRated, 1);
  assert.equal(result.failed, 0);
  const rows = dbActions(dbPath);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.status, "skipped");
  assert.match(String(rows[0]?.detail), /already rated/);
  store.close();
});

test("rate-limit retry re-reads the target and skips when it became rated natively", async () => {
  const act = action("letterboxd", "tt1", 8);
  const fake = new FakeSite("letterboxd");
  fake.persistOnWrite = false;
  fake.onWrite = (_call, ref, _value, self) => {
    self.present.push(nativeRow("letterboxd", ref.nativeKey, 8));
    throw new SiteError("rate_limit", "slow down", { retryAfterMs: 10 });
  };
  const { dbPath, store, runId, opts, sleeps } = setup([act], {
    letterboxd: fake,
  });
  const result = await applyPlan(opts, planOf([act]), runId);
  assert.equal(fake.writes.length, 1);
  assert.deepEqual(sleeps, [10]);
  assert.equal(result.applied, 0);
  assert.equal(result.verified, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.skippedAlreadyRated, 1);
  const rows = dbActions(dbPath);
  assert.equal(rows[0]?.status, "skipped");
  assert.match(String(rows[0]?.detail), /became rated during retry/);
  store.close();
});

test("rate-limit retry writes once more and verifies when still unrated", async () => {
  const act = action("imdb", "tt1", 9);
  const fake = new FakeSite("imdb");
  fake.onWrite = (call) => {
    if (call === 1)
      throw new SiteError("rate_limit", "slow down", { retryAfterMs: 25 });
  };
  const { store, runId, opts, sleeps } = setup([act], { imdb: fake });
  const result = await applyPlan(opts, planOf([act]), runId);
  assert.equal(fake.writes.length, 2);
  assert.deepEqual(sleeps, [25, 0]);
  assert.equal(result.applied, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.skippedAlreadyRated, 0);
  store.close();
});

test("challenge stops the site after one failure while another site still completes", async () => {
  const actions = [
    action("kinopoisk", "tt1", 9),
    action("kinopoisk", "tt2", 7),
    action("criticker", "tt3", 8),
  ];
  const kinopoisk = new FakeSite("kinopoisk");
  kinopoisk.persistOnWrite = false;
  kinopoisk.onWrite = () => {
    throw new SiteError("challenge", "Kinopoisk captcha");
  };
  const { dbPath, store, runId, bySite, opts } = setup(actions, { kinopoisk });
  const result = await applyPlan(opts, planOf(actions), runId);
  assert.equal(kinopoisk.writes.length, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.notAttempted, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.applied, 1);
  assert.equal(result.skippedAlreadyRated, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0] ?? "", /captcha|challenge/i);
  assert.equal(bySite.criticker.writes.length, 1);
  const statuses = dbActions(dbPath).map((r) => r.status);
  assert.deepEqual(statuses, ["failed", "skipped", "verified"]);
  store.close();
});

test("a rejected write is recorded and the next action on the same site continues", async () => {
  const actions = [action("imdb", "tt1", 9), action("imdb", "tt2", 8)];
  const imdb = new FakeSite("imdb");
  imdb.onWrite = (call) => {
    if (call === 1) throw new SiteError("rejected", "film is not rateable");
  };
  const { dbPath, store, runId, opts } = setup(actions, { imdb });
  const result = await applyPlan(opts, planOf(actions), runId);
  assert.equal(imdb.writes.length, 2);
  assert.equal(result.failed, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.applied, 1);
  assert.equal(result.notAttempted, 0);
  const statuses = dbActions(dbPath).map((r) => r.status);
  assert.deepEqual(statuses, ["failed", "verified"]);
  assert.match(result.errors[0] ?? "", /not rateable/);
  store.close();
});

test("verification failure is reported as unverified with site and film", async () => {
  const act = action("criticker", "tt1", 8);
  const fake = new FakeSite("criticker");
  fake.persistOnWrite = false;
  const { dbPath, store, runId, opts } = setup([act], { criticker: fake });
  const result = await applyPlan(opts, planOf([act]), runId);
  assert.equal(fake.writes.length, 1);
  assert.equal(result.applied, 1);
  assert.equal(result.verified, 0);
  assert.equal(result.unverified, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0] ?? "", /Verification failed/);
  assert.match(result.errors[0] ?? "", /Criticker/);
  assert.match(result.errors[0] ?? "", /Film tt1/);
  const rows = dbActions(dbPath);
  assert.equal(rows[0]?.status, "unverified");
  store.close();
});

test("identity is checked before each target batch and a mismatched account aborts that batch", async () => {
  const actions = [action("criticker", "tt1", 8), action("imdb", "tt2", 9)];
  const imdbFake = new FakeSite("imdb");
  imdbFake.identity = {
    ok: false,
    reason: "wrong_account",
    observed: "someone-else",
  };
  const { dbPath, store, runId, bySite, opts } = setup(actions, {
    imdb: imdbFake,
  });
  const result = await applyPlan(opts, planOf(actions), runId);
  assert.equal(bySite.criticker.writes.length, 1);
  assert.equal(imdbFake.writes.length, 0);
  assert.equal(imdbFake.identityCalls, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.notAttempted, 1);
  assert.equal(result.failed, 0);
  assert.match(
    result.errors.join("\n"),
    /Identity check failed for IMDb: wrong_account \(logged in as someone-else\)/,
  );
  assert.deepEqual(
    dbActions(dbPath).map((r) => r.status),
    ["verified", "skipped"],
  );
  assert.match(String(dbActions(dbPath)[1]?.detail), /identity check failed/);
  store.close();
});

test("an account switch between target batches stops later writes", async () => {
  const actions = [action("kinopoisk", "tt1", 9), action("imdb", "tt2", 8)];
  const imdbFake = new FakeSite("imdb");
  const kinopoisk = new FakeSite("kinopoisk");
  kinopoisk.onWrite = () => {
    imdbFake.identity = {
      ok: false,
      reason: "wrong_account",
      observed: "other",
    };
  };
  const { store, runId, opts } = setup(actions, { kinopoisk, imdb: imdbFake });
  const result = await applyPlan(opts, planOf(actions), runId);
  assert.equal(kinopoisk.writes.length, 1);
  assert.equal(imdbFake.writes.length, 0);
  assert.equal(imdbFake.identityCalls, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.notAttempted, 1);
  assert.match(
    result.errors.join("\n"),
    /Identity check failed for IMDb: wrong_account/,
  );
  store.close();
});

test("cooperative interruption stops before the next write and verifies the in-flight write", async () => {
  const controller = new AbortController();
  const actions = [
    action("criticker", "tt1", 8),
    action("criticker", "tt2", 9),
    action("imdb", "tt3", 7),
  ];
  const criticker = new FakeSite("criticker");
  criticker.onWrite = (call) => {
    if (call === 1) controller.abort();
  };
  const { dbPath, store, runId, opts, bySite } = setup(actions, { criticker });
  opts.signal = controller.signal;
  const result = await applyPlan(opts, planOf(actions), runId);
  assert.equal(criticker.writes.length, 1);
  assert.equal(bySite.imdb.writes.length, 0);
  assert.equal(result.interrupted, true);
  assert.equal(result.applied, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.notAttempted, 2);
  assert.equal(result.failed, 0);
  const rows = dbActions(dbPath);
  assert.deepEqual(
    rows.map((r) => r.status),
    ["verified", "skipped", "skipped"],
  );
  assert.match(String(rows[1]?.detail), /not attempted: interrupted/);
  assert.match(String(rows[2]?.detail), /not attempted: interrupted/);
  store.close();
});

test("interruption during a rate-limit wait skips the retry without counting a failure", async () => {
  const controller = new AbortController();
  const act = action("imdb", "tt1", 9);
  const imdb = new FakeSite("imdb");
  imdb.persistOnWrite = false;
  imdb.onWrite = () => {
    throw new SiteError("rate_limit", "slow down", { retryAfterMs: 10 });
  };
  const { dbPath, store, runId, opts } = setup([act], { imdb });
  opts.signal = controller.signal;
  opts.sleep = async (ms) => {
    if (ms === 10) controller.abort();
  };
  const result = await applyPlan(opts, planOf([act]), runId);
  assert.equal(imdb.writes.length, 1);
  assert.equal(result.interrupted, true);
  assert.equal(result.applied, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.notAttempted, 1);
  assert.equal(result.verified, 0);
  const rows = dbActions(dbPath);
  assert.equal(rows[0]?.status, "skipped");
  assert.match(String(rows[0]?.detail), /interrupted before retry/);
  store.close();
});

test("refresh read failure blocks all writes for that site and leaves other sites working", async () => {
  const actions = [
    action("kinopoisk", "tt1", 9),
    action("kinopoisk", "tt2", 7),
    action("imdb", "tt3", 8),
  ];
  const kinopoisk = new FakeSite("kinopoisk");
  kinopoisk.onRead = () => {
    throw new SiteError("schema", "Kinopoisk profile changed");
  };
  const { dbPath, store, runId, bySite, opts } = setup(actions, { kinopoisk });
  const result = await applyPlan(opts, planOf(actions), runId);
  assert.equal(kinopoisk.writes.length, 0);
  assert.equal(bySite.imdb.writes.length, 1);
  assert.equal(result.notAttempted, 2);
  assert.equal(result.verified, 1);
  assert.equal(result.applied, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0] ?? "", /Refresh failed for Kinopoisk/);
  const statuses = dbActions(dbPath).map((r) => r.status);
  assert.deepEqual(statuses, ["skipped", "skipped", "verified"]);
  store.close();
});

test("MyShows half-star TV write verifies at the exact normalized level", async () => {
  const halfStarAction: AddAction = {
    ...action("myshows", "ttShow", 7),
    kind: "tv",
    title: "A Show",
    source: "imdb",
  };
  const { dbPath, store, runId, bySite, opts } = setup([halfStarAction]);
  const result = await applyPlan(opts, planOf([halfStarAction]), runId);
  assert.equal(halfStarAction.targetValue, 3.5);
  assert.equal(bySite.myshows.writes.length, 1);
  assert.equal(bySite.myshows.writes[0]?.value, 3.5);
  assert.equal(result.applied, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.unverified, 0);
  assert.deepEqual(
    dbActions(dbPath).map((row) => row.status),
    ["verified"],
  );
  store.close();
});

test("MyShows half-star film write verifies at the exact normalized level", async () => {
  const halfStarAction: AddAction = {
    ...action("myshows", "tt1431045", 7, "film:196"),
    title: "Deadpool",
    source: "imdb",
  };
  halfStarAction.targetRef.filmId = "196";
  const { dbPath, store, runId, bySite, opts } = setup([halfStarAction]);
  const result = await applyPlan(opts, planOf([halfStarAction]), runId);
  assert.equal(halfStarAction.targetValue, 3.5);
  assert.equal(bySite.myshows.writes.length, 1);
  assert.equal(bySite.myshows.writes[0]?.ref.nativeKey, "film:196");
  assert.equal(bySite.myshows.writes[0]?.value, 3.5);
  assert.equal(result.applied, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.unverified, 0);
  assert.deepEqual(
    dbActions(dbPath).map((row) => row.status),
    ["verified"],
  );
  store.close();
});
