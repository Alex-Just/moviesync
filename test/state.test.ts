import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { StateStore } from "../src/state.ts";
import type { AddAction } from "../src/types.ts";

const tmp = mkdtempSync(path.join(os.tmpdir(), "moviesync-state-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const ACTION: AddAction = {
  imdbId: "tt0111161",
  title: "The Shawshank Redemption",
  year: 1994,
  target: "criticker",
  source: "letterboxd",
  normalized: 10,
  targetValue: 100,
  targetRef: {
    site: "criticker",
    imdbId: "tt0111161",
    nativeKey: "/film/the-shawshank-redemption/",
    titleId: "123",
  },
};

test("putLink/getLink/findLinksByImdb round-trip and upsert", () => {
  const store = new StateStore(":memory:");
  store.putLink({
    site: "letterboxd",
    siteKey: "film:51778",
    imdbId: "tt0111161",
    tmdbId: "278",
    title: "The Shawshank Redemption",
    originalTitle: "The Shawshank Redemption",
    year: 1994,
    kind: "film",
    siteRef: { filmId: "51778", slug: "the-shawshank-redemption", lid: "2aHi" },
  });
  const link = store.getLink("letterboxd", "film:51778");
  assert.equal(link?.imdbId, "tt0111161");
  assert.equal(link?.tmdbId, "278");
  assert.equal(link?.year, 1994);
  assert.deepEqual(link?.siteRef, {
    filmId: "51778",
    slug: "the-shawshank-redemption",
    lid: "2aHi",
  });

  store.putLink({
    site: "letterboxd",
    siteKey: "film:51778",
    imdbId: "tt0111161",
    title: "Updated Title",
    kind: "film",
  });
  const updated = store.getLink("letterboxd", "film:51778");
  assert.equal(updated?.title, "Updated Title");
  assert.equal(updated?.tmdbId, undefined);
  assert.equal(updated?.siteRef, undefined);
  assert.equal(store.findLinksByImdb("letterboxd", "tt0111161").length, 1);
  assert.equal(store.getLink("letterboxd", "missing"), undefined);
  store.close();
});

test("findLinksByImdb returns ordered matches across sites", () => {
  const store = new StateStore(":memory:");
  store.putLink({
    site: "kinopoisk",
    siteKey: "258687",
    imdbId: "tt0816692",
    title: "Interstellar",
    siteRef: { movieId: "258687" },
  });
  store.putLink({
    site: "kinopoisk",
    siteKey: "999",
    imdbId: "tt0816692",
    title: "Duplicate",
    siteRef: { movieId: "999" },
  });
  store.putLink({
    site: "kinopoisk",
    siteKey: "1",
    imdbId: "tt0000001",
    title: "Other",
  });

  const links = store.findLinksByImdb("kinopoisk", "tt0816692");
  assert.deepEqual(
    links.map((l) => l.siteKey),
    ["258687", "999"],
  );
  assert.deepEqual(links[0]?.siteRef, { movieId: "258687" });
  assert.equal(store.findLinksByImdb("kinopoisk", "tt404").length, 0);
  assert.equal(store.findLinksByImdb("criticker", "tt0816692").length, 0);
  store.close();
});

test("runs and actions are recorded, updated and persist across reopen", () => {
  const dbPath = path.join(tmp, "state.sqlite3");
  const store = new StateStore(dbPath);
  const runId = store.startRun("sync", 1);
  assert.ok(runId > 0);
  const actionId = store.insertAction(runId, ACTION, "pending");
  store.updateAction(actionId, "verified", "ok");
  store.finishRun(runId, { applied: 1, verified: 1, failed: 0, skipped: 0 });
  store.close();

  const reopened = new StateStore(dbPath);
  const raw = new DatabaseSync(dbPath);
  const run = raw
    .prepare("SELECT * FROM runs WHERE id = ?")
    .get(runId) as Record<string, unknown>;
  assert.equal(run.mode, "sync");
  assert.equal(run.planned, 1);
  assert.equal(run.applied, 1);
  assert.equal(run.verified, 1);
  assert.equal(run.failed, 0);
  assert.equal(run.skipped, 0);
  assert.ok(typeof run.started_at === "string" && run.started_at.length > 0);
  assert.ok(typeof run.finished_at === "string" && run.finished_at.length > 0);

  const action = raw
    .prepare("SELECT * FROM actions WHERE id = ?")
    .get(actionId) as Record<string, unknown>;
  assert.equal(action.run_id, runId);
  assert.equal(action.imdb_id, "tt0111161");
  assert.equal(action.title, "The Shawshank Redemption");
  assert.equal(action.target_site, "criticker");
  assert.equal(action.source_site, "letterboxd");
  assert.equal(action.normalized, 10);
  assert.equal(action.target_value, 100);
  assert.deepEqual(JSON.parse(String(action.target_ref)), ACTION.targetRef);
  assert.equal(action.status, "verified");
  assert.equal(action.detail, "ok");

  const linkTables = raw
    .prepare(
      "SELECT name FROM sqlite_master WHERE type IN ('table','index') ORDER BY name",
    )
    .all() as { name: string }[];
  const names = linkTables.map((r) => r.name);
  assert.ok(names.includes("film_links"));
  assert.ok(names.includes("runs"));
  assert.ok(names.includes("actions"));
  assert.ok(names.includes("idx_film_links_imdb"));
  raw.close();
  reopened.close();
});

test("in-memory store records multiple actions independently", () => {
  const store = new StateStore(":memory:");
  const runId = store.startRun("check", 2);
  const a = store.insertAction(runId, ACTION, "skipped", "already rated");
  const b = store.insertAction(
    runId,
    {
      ...ACTION,
      target: "imdb",
      source: "kinopoisk",
      targetRef: {
        site: "imdb",
        imdbId: ACTION.imdbId,
        nativeKey: ACTION.imdbId,
      },
    },
    "pending",
  );
  store.updateAction(a, "skipped", "still skipped");
  store.updateAction(b, "failed", "boom");
  store.finishRun(runId, { applied: 0, verified: 0, failed: 1, skipped: 1 });
  assert.notEqual(a, b);
  store.close();
});
