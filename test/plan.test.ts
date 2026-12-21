import test from "node:test";
import assert from "node:assert/strict";
import {
  isTargetRated,
  planAdditions,
  targetHasExpectedRating,
} from "../src/plan.ts";
import {
  SITES,
  SOURCE_PRIORITY,
  writeValue,
  type Site,
} from "../src/scales.ts";
import { makeSnapshot } from "../src/snapshot.ts";
import type {
  FilmQuery,
  RatedRow,
  ResolveTargetResult,
  SiteSnapshot,
  TargetRef,
} from "../src/types.ts";

function row(
  site: Site,
  imdbId: string,
  k: number,
  extra: Partial<RatedRow> = {},
): RatedRow {
  const rawValue =
    site === "letterboxd" ? k / 2 : site === "criticker" ? k * 10 : k;
  return {
    site,
    nativeKey: `${site}:${extra.nativeKey ?? `tt:${imdbId}`}`,
    rawValue,
    normalized: k,
    imdbId,
    kind: "film",
    title: `Film ${imdbId}`,
    originalTitle: `Original ${imdbId}`,
    year: 2020,
    ...extra,
  };
}

function snap(
  site: Site,
  rows: RatedRow[] = [],
  extra: Parameters<typeof makeSnapshot>[2] = {},
): SiteSnapshot {
  return makeSnapshot(site, rows, extra);
}

function snapshots(
  overrides: Partial<Record<Site, SiteSnapshot>> = {},
): Record<Site, SiteSnapshot> {
  return {
    letterboxd: overrides.letterboxd ?? snap("letterboxd"),
    kinopoisk: overrides.kinopoisk ?? snap("kinopoisk"),
    criticker: overrides.criticker ?? snap("criticker"),
    imdb: overrides.imdb ?? snap("imdb"),
  };
}

function refFor(target: Site, film: FilmQuery): ResolveTargetResult {
  const nativeKey =
    target === "criticker"
      ? `/film/film-${film.imdbId}/`
      : target === "kinopoisk"
        ? `kp:${film.imdbId}`
        : target === "letterboxd"
          ? `film:${film.imdbId}`
          : film.imdbId;
  return { ok: true, ref: { site: target, imdbId: film.imdbId, nativeKey } };
}

test("fills missing sites using priority source, sorted order and limit", async () => {
  const s = snapshots({
    letterboxd: snap("letterboxd", [row("letterboxd", "tt1", 9)]),
    imdb: snap("imdb", [row("imdb", "tt1", 7)]),
  });
  const calls: { target: Site; film: FilmQuery }[] = [];
  const resolveTarget = async (
    target: Site,
    film: FilmQuery,
  ): Promise<ResolveTargetResult> => {
    calls.push({ target, film });
    return refFor(target, film);
  };

  const full = await planAdditions({ snapshots: s, resolveTarget });
  assert.equal(full.actions.length, 2);
  assert.equal(full.allPlannedCount, 2);
  assert.deepEqual(
    full.actions.map((a) => a.target),
    ["kinopoisk", "criticker"],
  );
  assert.deepEqual(
    full.actions.map((a) => a.source),
    ["letterboxd", "letterboxd"],
  );
  assert.deepEqual(
    full.actions.map((a) => a.normalized),
    [9, 9],
  );
  assert.deepEqual(
    full.actions.map((a) => a.targetValue),
    [9, 90],
  );
  assert.deepEqual(full.perTargetPlanned, {
    letterboxd: 0,
    kinopoisk: 1,
    criticker: 1,
    imdb: 0,
  });
  assert.deepEqual(full.perSourcePlanned, {
    letterboxd: 2,
    kinopoisk: 0,
    criticker: 0,
    imdb: 0,
  });
  assert.equal(full.complete, 0);
  assert.equal(full.differingComplete.length, 0);
  // Metadata prefers the priority source.
  assert.equal(calls[0]?.film.title, "Film tt1");
  assert.equal(calls[0]?.film.originalTitle, "Original tt1");

  const limited = await planAdditions({
    snapshots: s,
    resolveTarget,
    limit: 1,
  });
  assert.equal(limited.actions.length, 1);
  assert.equal(limited.actions[0]?.target, "kinopoisk");
  assert.equal(limited.allPlannedCount, 2);
  assert.deepEqual(limited.perTargetPlanned, {
    letterboxd: 0,
    kinopoisk: 1,
    criticker: 1,
    imdb: 0,
  });
  assert.deepEqual(limited.perSourcePlanned, {
    letterboxd: 2,
    kinopoisk: 0,
    criticker: 0,
    imdb: 0,
  });
});

test("never plans anything when all four sites already rate a film, even with differing values", async () => {
  const s = snapshots({
    letterboxd: snap("letterboxd", [row("letterboxd", "tt1", 10)]),
    kinopoisk: snap("kinopoisk", [row("kinopoisk", "tt1", 8)]),
    criticker: snap("criticker", [row("criticker", "tt1", 9)]),
    imdb: snap("imdb", [row("imdb", "tt1", 7)]),
  });
  let called = 0;
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async () => {
      called += 1;
      throw new Error("must not resolve");
    },
  });
  assert.equal(called, 0);
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.complete, 1);
  assert.equal(plan.differingComplete.length, 1);
  assert.deepEqual(plan.differingComplete[0]?.ratings, {
    letterboxd: 10,
    kinopoisk: 8,
    criticker: 9,
    imdb: 7,
  });
});

test("native-key guard treats an unmapped target row as already rated", async () => {
  const nativeOnly: RatedRow = {
    site: "criticker",
    nativeKey: "/film/gravity/",
    rawValue: 80,
    normalized: 8,
    kind: "film",
    title: "Gravity",
  };
  const s = snapshots({
    letterboxd: snap("letterboxd", [row("letterboxd", "tt1", 8)]),
    kinopoisk: snap("kinopoisk", [row("kinopoisk", "tt1", 8)]),
    imdb: snap("imdb", [row("imdb", "tt1", 8)]),
    criticker: snap("criticker", [nativeOnly], {
      unresolved: [
        {
          site: "criticker",
          title: "Gravity",
          nativeKey: "/film/gravity/",
          reason: "missing IMDb ID",
        },
      ],
    }),
  });
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async (target, film) => ({
      ok: true,
      ref: { site: target, imdbId: film.imdbId, nativeKey: "/film/gravity/" },
    }),
  });
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.allPlannedCount, 0);
  assert.equal(plan.alreadyRatedNative, 1);
  assert.equal(plan.complete, 1);
});

test("conflicting rows on a source site are withheld and reported", async () => {
  const s = snapshots({
    kinopoisk: snap("kinopoisk", [
      row("kinopoisk", "tt1", 8, { nativeKey: "kp:1" }),
      row("kinopoisk", "tt1", 9, { nativeKey: "kp:2" }),
    ]),
  });
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async (t, f) => refFor(t, f),
  });
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.complete, 0);
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0]?.site, "kinopoisk");
  assert.match(plan.conflicts[0]?.reason ?? "", /8.*9|9.*8/);
  assert.equal(plan.unresolved.length, 3);

  const withLetterboxd = snapshots({
    kinopoisk: snap("kinopoisk", [
      row("kinopoisk", "tt1", 8, { nativeKey: "kp:1" }),
      row("kinopoisk", "tt1", 9, { nativeKey: "kp:2" }),
    ]),
    letterboxd: snap("letterboxd", [row("letterboxd", "tt1", 10)]),
  });
  const plan2 = await planAdditions({
    snapshots: withLetterboxd,
    resolveTarget: async (t, f) => refFor(t, f),
  });
  assert.deepEqual(
    plan2.actions.map((a) => a.target),
    ["criticker", "imdb"],
  );
  assert.deepEqual(
    plan2.actions.map((a) => a.source),
    ["letterboxd", "letterboxd"],
  );
  assert.deepEqual(
    plan2.actions.map((a) => a.normalized),
    [10, 10],
  );
  assert.equal(
    plan2.actions.some((a) => a.target === "letterboxd"),
    false,
  );
  assert.equal(plan2.conflicts.length, 1);
});

test("failed target resolution becomes unresolved and blocks nothing else", async () => {
  const s = snapshots({
    letterboxd: snap("letterboxd", [row("letterboxd", "tt1", 8)]),
  });
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async (target, film) =>
      target === "criticker"
        ? { ok: false, reason: "no Criticker film matched exact IMDb ID" }
        : refFor(target, film),
  });
  assert.deepEqual(
    plan.actions.map((a) => a.target),
    ["kinopoisk", "imdb"],
  );
  assert.equal(plan.allPlannedCount, 2);
  assert.equal(plan.unresolved.length, 1);
  assert.equal(plan.unresolved[0]?.target, "criticker");
  assert.equal(plan.unresolved[0]?.imdbId, "tt1");
  assert.equal(plan.complete, 0);
});

test("duplicate rows with equal values collapse into a valid source", async () => {
  const s = snapshots({
    letterboxd: snap("letterboxd", [
      row("letterboxd", "tt1", 8, { nativeKey: "film:1" }),
      row("letterboxd", "tt1", 8, { nativeKey: "film:2" }),
    ]),
    kinopoisk: snap("kinopoisk", [row("kinopoisk", "tt1", 7)]),
    criticker: snap("criticker", [row("criticker", "tt1", 7)]),
    imdb: snap("imdb", [row("imdb", "tt1", 7)]),
  });
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async (t, f) => refFor(t, f),
  });
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.complete, 1);
  assert.equal(plan.conflicts.length, 0);
  assert.equal(plan.differingComplete.length, 1);
});

test("films present only as unrated or native-only rows are not planned", async () => {
  const s = snapshots({
    criticker: snap(
      "criticker",
      [
        {
          site: "criticker",
          nativeKey: "/film/orphan/",
          rawValue: 80,
          normalized: 8,
          kind: "film",
          title: "Orphan",
        },
      ],
      { ignoredUnrated: 2 },
    ),
  });
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async () => {
      throw new Error("must not resolve");
    },
  });
  assert.equal(plan.filmsConsidered, 0);
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.complete, 0);
});

test("targetHasExpectedRating and isTargetRated check native keys and IMDb rows", () => {
  const nativeRow: RatedRow = {
    site: "criticker",
    nativeKey: "/film/a/",
    rawValue: 80,
    normalized: 8,
    kind: "film",
    title: "A",
  };
  const nativeSnap = snap("criticker", [nativeRow]);
  const nativeRef: TargetRef = {
    site: "criticker",
    imdbId: "tt1",
    nativeKey: "/film/a/",
  };
  assert.equal(isTargetRated(nativeSnap, nativeRef, "tt1"), true);
  assert.deepEqual(targetHasExpectedRating(nativeSnap, nativeRef, 8), {
    rated: true,
    matches: true,
  });
  const mismatch = targetHasExpectedRating(nativeSnap, nativeRef, 7);
  assert.equal(mismatch.rated, true);
  assert.equal(mismatch.matches, false);
  assert.match(mismatch.detail ?? "", /8/);

  const mappedSnap = snap("letterboxd", [
    row("letterboxd", "tt1", 8, { nativeKey: "film:1" }),
    row("letterboxd", "tt1", 8, { nativeKey: "film:2" }),
  ]);
  const mappedRef: TargetRef = {
    site: "letterboxd",
    imdbId: "tt1",
    nativeKey: "film:3",
  };
  assert.equal(isTargetRated(mappedSnap, mappedRef, "tt1"), true);
  assert.equal(targetHasExpectedRating(mappedSnap, mappedRef, 8).matches, true);
  assert.equal(
    targetHasExpectedRating(mappedSnap, mappedRef, 9).matches,
    false,
  );

  const conflictSnap = snap("kinopoisk", [
    row("kinopoisk", "tt1", 8, { nativeKey: "kp:1" }),
    row("kinopoisk", "tt1", 9, { nativeKey: "kp:2" }),
  ]);
  const conflictRef: TargetRef = {
    site: "kinopoisk",
    imdbId: "tt1",
    nativeKey: "kp:3",
  };
  const conflict = targetHasExpectedRating(conflictSnap, conflictRef, 8);
  assert.equal(conflict.rated, true);
  assert.equal(conflict.matches, false);
  assert.match(conflict.detail ?? "", /conflict/i);

  const empty = snap("imdb");
  const emptyRef: TargetRef = { site: "imdb", imdbId: "tt1", nativeKey: "tt1" };
  assert.equal(isTargetRated(empty, emptyRef, "tt1"), false);
  assert.deepEqual(targetHasExpectedRating(empty, emptyRef, 8), {
    rated: false,
    matches: false,
  });
});

test("priority option and site ordering are respected", async () => {
  const s = snapshots({
    imdb: snap("imdb", [row("imdb", "tt1", 6)]),
    criticker: snap("criticker", [row("criticker", "tt1", 9)]),
  });
  assert.deepEqual(SOURCE_PRIORITY, SITES);
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async (t, f) => refFor(t, f),
    priority: ["imdb", "criticker"],
  });
  assert.deepEqual(
    plan.actions.map((a) => a.source),
    ["imdb", "imdb"],
  );
  assert.deepEqual(
    plan.actions.map((a) => a.normalized),
    [6, 6],
  );
  for (const action of plan.actions) {
    assert.equal(
      action.targetValue,
      writeValue(action.target, action.normalized),
    );
  }
});
