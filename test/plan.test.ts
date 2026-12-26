import test from "node:test";
import assert from "node:assert/strict";
import {
  isTargetRated,
  planAdditions,
  targetHasExpectedRating,
} from "../src/plan.ts";
import {
  FILM_SITES,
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
    movielens: overrides.movielens ?? snap("movielens"),
    myshows: overrides.myshows ?? snap("myshows"),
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
  assert.equal(full.actions.length, 4);
  assert.equal(full.allPlannedCount, 4);
  assert.deepEqual(
    full.actions.map((a) => a.target),
    ["kinopoisk", "criticker", "movielens", "myshows"],
  );
  assert.deepEqual(
    full.actions.map((a) => a.source),
    ["letterboxd", "letterboxd", "letterboxd", "letterboxd"],
  );
  assert.deepEqual(
    full.actions.map((a) => a.normalized),
    [9, 9, 9, 9],
  );
  assert.deepEqual(
    full.actions.map((a) => a.targetValue),
    [9, 90, 4.5, 4.5],
  );
  assert.deepEqual(full.perTargetPlanned, {
    letterboxd: 0,
    kinopoisk: 1,
    criticker: 1,
    imdb: 0,
    movielens: 1,
    myshows: 1,
  });
  assert.deepEqual(full.perSourcePlanned, {
    letterboxd: 4,
    kinopoisk: 0,
    criticker: 0,
    imdb: 0,
    movielens: 0,
    myshows: 0,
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
  assert.equal(limited.allPlannedCount, 4);
  assert.deepEqual(limited.perTargetPlanned, {
    letterboxd: 0,
    kinopoisk: 1,
    criticker: 1,
    imdb: 0,
    movielens: 1,
    myshows: 1,
  });
  assert.deepEqual(limited.perSourcePlanned, {
    letterboxd: 4,
    kinopoisk: 0,
    criticker: 0,
    imdb: 0,
    movielens: 0,
    myshows: 0,
  });
});

test("never plans anything when all six sites already rate a film, even with differing values", async () => {
  const s = snapshots({
    letterboxd: snap("letterboxd", [row("letterboxd", "tt1", 10)]),
    kinopoisk: snap("kinopoisk", [row("kinopoisk", "tt1", 8)]),
    criticker: snap("criticker", [row("criticker", "tt1", 9)]),
    imdb: snap("imdb", [row("imdb", "tt1", 7)]),
    movielens: snap("movielens", [row("movielens", "tt1", 6)]),
    myshows: snap("myshows", [row("myshows", "tt1", 5)]),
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
    movielens: 6,
    myshows: 5,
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
    movielens: snap("movielens", [row("movielens", "tt1", 8)]),
    myshows: snap("myshows", [row("myshows", "tt1", 8)]),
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
  assert.equal(plan.unresolved.length, 5);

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
    ["criticker", "imdb", "movielens", "myshows"],
  );
  assert.deepEqual(
    plan2.actions.map((a) => a.source),
    ["letterboxd", "letterboxd", "letterboxd", "letterboxd"],
  );
  assert.deepEqual(
    plan2.actions.map((a) => a.normalized),
    [10, 10, 10, 10],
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
    ["kinopoisk", "imdb", "movielens", "myshows"],
  );
  assert.equal(plan.allPlannedCount, 4);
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
    movielens: snap("movielens", [row("movielens", "tt1", 7)]),
    myshows: snap("myshows", [row("myshows", "tt1", 7)]),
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
  assert.deepEqual(SOURCE_PRIORITY, FILM_SITES);
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async (t, f) => refFor(t, f),
    priority: ["imdb", "criticker"],
  });
  assert.deepEqual(
    plan.actions.map((a) => a.source),
    ["imdb", "imdb", "imdb", "imdb"],
  );
  assert.deepEqual(
    plan.actions.map((a) => a.normalized),
    [6, 6, 6, 6],
  );
  for (const action of plan.actions) {
    assert.equal(
      action.targetValue,
      writeValue(action.target, action.normalized),
    );
  }
});

function tvRow(
  site: Site,
  imdbId: string,
  k: number,
  extra: Partial<RatedRow> = {},
): RatedRow {
  const rawValue = site === "criticker" ? k * 10 : k;
  return {
    site,
    nativeKey: `${site}:tv:${imdbId}`,
    rawValue,
    normalized: k,
    imdbId,
    kind: "tv",
    title: `Show ${imdbId}`,
    originalTitle: `Original Show ${imdbId}`,
    year: 2020,
    ...extra,
  };
}

test("plans TV across Kinopoisk, Criticker, IMDb and MyShows, never Letterboxd", async () => {
  const s = snapshots({
    criticker: snap("criticker", [
      tvRow("criticker", "ttShow", 9, { nativeKey: "/tv/show/" }),
    ]),
  });
  const calls: { target: Site; film: FilmQuery }[] = [];
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async (target, film) => {
      calls.push({ target, film });
      return refFor(target, film);
    },
  });
  assert.deepEqual(
    calls.map((call) => call.target),
    ["kinopoisk", "imdb", "myshows"],
  );
  assert.ok(calls.every((call) => call.film.kind === "tv"));
  assert.equal(calls[0]?.film.title, "Show ttShow");
  assert.deepEqual(
    plan.actions.map((a) => a.target),
    ["kinopoisk", "imdb", "myshows"],
  );
  assert.deepEqual(
    plan.actions.map((a) => a.source),
    ["criticker", "criticker", "criticker"],
  );
  assert.deepEqual(
    plan.actions.map((a) => a.kind),
    ["tv", "tv", "tv"],
  );
  assert.deepEqual(
    plan.actions.map((a) => a.normalized),
    [9, 9, 9],
  );
  assert.equal(
    plan.actions.some((a) => a.target === "letterboxd"),
    false,
  );
  assert.equal(plan.filmsConsidered, 0);
  assert.equal(plan.tvConsidered, 1);
  assert.equal(plan.complete, 0);
  assert.equal(plan.tvComplete, 0);
  assert.deepEqual(plan.perTargetPlanned, {
    letterboxd: 0,
    kinopoisk: 1,
    criticker: 0,
    imdb: 1,
    movielens: 0,
    myshows: 1,
  });
});

test("TV completeness and differing ratings are tracked separately from films", async () => {
  const s = snapshots({
    kinopoisk: snap("kinopoisk", [tvRow("kinopoisk", "ttShow", 10)]),
    criticker: snap("criticker", [tvRow("criticker", "ttShow", 8)]),
    imdb: snap("imdb", [tvRow("imdb", "ttShow", 10)]),
    myshows: snap("myshows", [tvRow("myshows", "ttShow", 10)]),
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
  assert.equal(plan.filmsConsidered, 0);
  assert.equal(plan.tvConsidered, 1);
  assert.equal(plan.complete, 0);
  assert.equal(plan.tvComplete, 1);
  assert.equal(plan.differingComplete.length, 0);
  assert.equal(plan.differingTvComplete.length, 1);
  assert.deepEqual(plan.differingTvComplete[0]?.ratings, {
    kinopoisk: 10,
    criticker: 8,
    imdb: 10,
    myshows: 10,
  });
});

test("TV target with a native rating row is counted as already rated", async () => {
  const s = snapshots({
    criticker: snap("criticker", [
      tvRow("criticker", "ttShow", 8, { nativeKey: "/tv/show/" }),
    ]),
    imdb: snap("imdb", [tvRow("imdb", "ttShow", 8)]),
    myshows: snap("myshows", [tvRow("myshows", "ttShow", 8)]),
    kinopoisk: snap("kinopoisk", [
      {
        site: "kinopoisk",
        nativeKey: "kp:tv-show",
        rawValue: 8,
        normalized: 8,
        kind: "tv",
        title: "Show ttShow",
      },
    ]),
  });
  const calls: Site[] = [];
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async (target, film) => {
      calls.push(target);
      return {
        ok: true,
        ref: { site: target, imdbId: film.imdbId, nativeKey: "kp:tv-show" },
      };
    },
  });
  assert.deepEqual(calls, ["kinopoisk"]);
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.alreadyRatedNative, 1);
  assert.equal(plan.tvComplete, 1);
});

test("mixed film and TV classifications never add the same target and IMDb ID twice", async () => {
  const s = snapshots({
    kinopoisk: snap("kinopoisk", [row("kinopoisk", "ttShow", 8)]),
    criticker: snap("criticker", [tvRow("criticker", "ttShow", 9)]),
  });
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async (target, film) => {
      if (target === "letterboxd")
        return {
          ok: false,
          reason: "no Letterboxd film matched exact IMDb ID",
        };
      return refFor(target, film);
    },
  });
  const imdbActions = plan.actions.filter((a) => a.target === "imdb");
  assert.equal(imdbActions.length, 1);
  assert.equal(imdbActions[0]?.normalized, 8);
  assert.equal(imdbActions[0]?.kind, undefined);
  assert.equal(plan.unresolved.length, 1);
});

test("targetHasExpectedRating and isTargetRated recognize TV rows by native key and IMDb ID", () => {
  const snapWithTv = snap("criticker", [
    tvRow("criticker", "ttShow", 9, { nativeKey: "/tv/show/" }),
  ]);
  const nativeRef: TargetRef = {
    site: "criticker",
    imdbId: "ttShow",
    nativeKey: "/tv/show/",
  };
  assert.equal(isTargetRated(snapWithTv, nativeRef, "ttShow"), true);
  assert.deepEqual(targetHasExpectedRating(snapWithTv, nativeRef, 9), {
    rated: true,
    matches: true,
  });
  const imdbRef: TargetRef = {
    site: "criticker",
    imdbId: "ttShow",
    nativeKey: "/tv/show-other/",
  };
  assert.equal(isTargetRated(snapWithTv, imdbRef, "ttShow"), true);
  assert.deepEqual(targetHasExpectedRating(snapWithTv, imdbRef, 9), {
    rated: true,
    matches: true,
  });
  assert.equal(targetHasExpectedRating(snapWithTv, imdbRef, 8).matches, false);
});

test("MovieLens is a film-only target and a low-priority film source", async () => {
  const fromImdb = await planAdditions({
    snapshots: snapshots({
      imdb: snap("imdb", [row("imdb", "tt1", 6)]),
      movielens: snap("movielens", [row("movielens", "tt1", 9)]),
    }),
    resolveTarget: async (t, f) => refFor(t, f),
  });
  assert.deepEqual(
    fromImdb.actions.map((a) => a.target),
    ["letterboxd", "kinopoisk", "criticker", "myshows"],
  );
  assert.ok(fromImdb.actions.every((a) => a.source === "imdb"));
  assert.ok(fromImdb.actions.every((a) => a.normalized === 6));
  assert.equal(
    fromImdb.actions.some((a) => a.target === "movielens"),
    false,
  );
  assert.equal(
    fromImdb.actions.find((a) => a.target === "myshows")?.targetValue,
    3,
  );

  const fromMovielens = await planAdditions({
    snapshots: snapshots({
      movielens: snap("movielens", [row("movielens", "tt1", 9)]),
    }),
    resolveTarget: async (t, f) => refFor(t, f),
  });
  assert.deepEqual(
    fromMovielens.actions.map((a) => a.target),
    ["letterboxd", "kinopoisk", "criticker", "imdb", "myshows"],
  );
  assert.ok(fromMovielens.actions.every((a) => a.source === "movielens"));
  assert.equal(
    fromMovielens.actions.find((a) => a.target === "movielens"),
    undefined,
  );
});

test("MovieLens never participates in TV planning", async () => {
  const s = snapshots({
    kinopoisk: snap("kinopoisk", [tvRow("kinopoisk", "ttShow", 9)]),
  });
  const calls: Site[] = [];
  const plan = await planAdditions({
    snapshots: s,
    resolveTarget: async (target, film) => {
      calls.push(target);
      return refFor(target, film);
    },
  });
  assert.deepEqual(calls, ["criticker", "imdb", "myshows"]);
  assert.deepEqual(
    plan.actions.map((a) => a.target),
    ["criticker", "imdb", "myshows"],
  );
  assert.equal(plan.perTargetPlanned.movielens, 0);
  assert.equal(plan.perTargetPlanned.myshows, 1);
  assert.equal(plan.tvConsidered, 1);
});

test("MyShows is a TV-only target and TV source with lowest priority", async () => {
  const fromMyShows = await planAdditions({
    snapshots: snapshots({
      myshows: snap("myshows", [tvRow("myshows", "ttShow", 8)]),
    }),
    resolveTarget: async (t, f) => refFor(t, f),
  });
  assert.deepEqual(
    fromMyShows.actions.map((a) => a.target),
    ["kinopoisk", "criticker", "imdb"],
  );
  assert.ok(fromMyShows.actions.every((a) => a.source === "myshows"));
  assert.ok(fromMyShows.actions.every((a) => a.kind === "tv"));
  assert.equal(fromMyShows.filmsConsidered, 0);
  assert.equal(fromMyShows.tvConsidered, 1);

  const preferImdb = await planAdditions({
    snapshots: snapshots({
      imdb: snap("imdb", [tvRow("imdb", "ttShow", 10)]),
      myshows: snap("myshows", [tvRow("myshows", "ttShow", 8)]),
    }),
    resolveTarget: async (t, f) => refFor(t, f),
  });
  assert.deepEqual(
    preferImdb.actions.map((a) => a.target),
    ["kinopoisk", "criticker"],
  );
  assert.ok(preferImdb.actions.every((a) => a.source === "imdb"));
  assert.ok(preferImdb.actions.every((a) => a.normalized === 10));

  const missingOnMyShows = await planAdditions({
    snapshots: snapshots({
      kinopoisk: snap("kinopoisk", [tvRow("kinopoisk", "ttShow", 8)]),
      criticker: snap("criticker", [tvRow("criticker", "ttShow", 8)]),
      imdb: snap("imdb", [tvRow("imdb", "ttShow", 8)]),
    }),
    resolveTarget: async (t, f) => refFor(t, f),
  });
  assert.deepEqual(
    missingOnMyShows.actions.map((a) => [a.target, a.source, a.targetValue]),
    [["myshows", "kinopoisk", 4]],
  );
  assert.equal(missingOnMyShows.actions[0]?.kind, "tv");
});

test("MyShows is a film target and the lowest-priority film source", async () => {
  const fromMyShows = await planAdditions({
    snapshots: snapshots({
      myshows: snap("myshows", [row("myshows", "tt1", 7)]),
    }),
    resolveTarget: async (t, f) => refFor(t, f),
  });
  assert.deepEqual(
    fromMyShows.actions.map((a) => [a.target, a.source, a.targetValue]),
    [
      ["letterboxd", "myshows", 3.5],
      ["kinopoisk", "myshows", 7],
      ["criticker", "myshows", 70],
      ["imdb", "myshows", 7],
      ["movielens", "myshows", 3.5],
    ],
  );
  assert.ok(fromMyShows.actions.every((a) => a.kind === undefined));
  assert.ok(fromMyShows.actions.every((a) => a.normalized === 7));
  assert.equal(fromMyShows.filmsConsidered, 1);
  assert.equal(fromMyShows.tvConsidered, 0);

  const missingOnMyShows = await planAdditions({
    snapshots: snapshots({
      kinopoisk: snap("kinopoisk", [row("kinopoisk", "tt1", 7)]),
      imdb: snap("imdb", [row("imdb", "tt1", 10)]),
    }),
    resolveTarget: async (t, f) => refFor(t, f),
  });
  assert.deepEqual(
    missingOnMyShows.actions.map((a) => [a.target, a.source, a.targetValue]),
    [
      ["letterboxd", "kinopoisk", 3.5],
      ["criticker", "kinopoisk", 70],
      ["movielens", "kinopoisk", 3.5],
      ["myshows", "kinopoisk", 3.5],
    ],
  );
  assert.equal(missingOnMyShows.actions[3]?.kind, undefined);
});
