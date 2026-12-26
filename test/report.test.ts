import test from "node:test";
import assert from "node:assert/strict";
import type { ApplyResult } from "../src/executor.ts";
import { formatApplyReport, formatCheckReport } from "../src/report.ts";
import type { Site } from "../src/scales.ts";
import { makeSnapshot } from "../src/snapshot.ts";
import type {
  AddAction,
  PlanResult,
  RatedRow,
  SiteSnapshot,
} from "../src/types.ts";

function filmRow(site: Site, imdbId: string, k = 8): RatedRow {
  return {
    site,
    nativeKey: `${site}:${imdbId}`,
    rawValue: k,
    normalized: k,
    imdbId,
    kind: "film",
    title: `Film ${imdbId}`,
  };
}

function tvRow(site: Site, nativeKey: string): RatedRow {
  return {
    site,
    nativeKey,
    rawValue: 8,
    normalized: 8,
    kind: "tv",
    title: "A Show",
  };
}

function action(
  target: Site,
  imdbId: string,
  title: string,
  year: number,
  normalized: number,
  targetValue: number,
): AddAction {
  return {
    imdbId,
    title,
    year,
    target,
    source: "letterboxd",
    normalized,
    targetValue,
    targetRef: { site: target, imdbId, nativeKey: `${target}:${imdbId}` },
  };
}

const snapshots: Record<Site, SiteSnapshot> = {
  letterboxd: makeSnapshot("letterboxd", [filmRow("letterboxd", "tt1", 9)]),
  kinopoisk: makeSnapshot(
    "kinopoisk",
    [
      filmRow("kinopoisk", "tt1", 9),
      filmRow("kinopoisk", "tt2", 8),
      tvRow("kinopoisk", "tv:1"),
    ],
    {
      unresolved: [
        {
          site: "kinopoisk",
          title: "Unmapped KP Film",
          year: 1998,
          nativeKey: "kp:9",
          reason: "no IMDb ID found via Wikidata",
        },
      ],
    },
  ),
  criticker: makeSnapshot("criticker", [filmRow("criticker", "tt1", 9)]),
  imdb: makeSnapshot("imdb", []),
  movielens: makeSnapshot("movielens", []),
  myshows: makeSnapshot("myshows", [
    filmRow("myshows", "tt1", 9),
    tvRow("myshows", "tv:1"),
  ]),
};

const actions = [
  action("kinopoisk", "tt1", "Dune: Part Two", 2024, 9, 9),
  action("criticker", "tt2", "Arrival", 2016, 8, 80),
];

const plan: PlanResult = {
  actions,
  allPlannedCount: 2,
  filmsConsidered: 4,
  tvConsidered: 0,
  complete: 31,
  tvComplete: 0,
  differingComplete: [
    {
      imdbId: "tt3",
      title: "Old Film",
      year: 1999,
      ratings: { letterboxd: 10, kinopoisk: 8, criticker: 9, imdb: 7 },
    },
  ],
  differingTvComplete: [],
  alreadyRatedNative: 0,
  perTargetPlanned: {
    letterboxd: 0,
    kinopoisk: 1,
    criticker: 1,
    imdb: 0,
    movielens: 0,
    myshows: 0,
  },
  perSourcePlanned: {
    letterboxd: 2,
    kinopoisk: 0,
    criticker: 0,
    imdb: 0,
    movielens: 0,
    myshows: 0,
  },
  conflicts: [],
  unresolved: [
    {
      site: "imdb",
      target: "imdb",
      imdbId: "tt4",
      title: "Obscure Short",
      year: 1998,
      reason: "no IMDb mapping",
    },
  ],
};
const now = new Date("2026-12-20T22:15:00Z");

test("formatCheckReport shows reads, plan totals, sources, untouched and unresolved", () => {
  const report = formatCheckReport(plan, snapshots, { now });
  assert.match(report, /^Moviesync — 2026-12-20 22:15 UTC/);
  assert.match(report, /Letterboxd\s+1 rated films?$/m);
  assert.match(report, /Kinopoisk\s+2 rated films \+ 1 TV \(1 unresolved\)/);
  assert.match(report, /Criticker\s+1 rated films?/);
  assert.match(report, /IMDb\s+0 rated films?/);
  assert.match(report, /MyShows\s+1 rated films \+ 1 TV/);
  assert.match(report, /Would add 2 ratings:/);
  assert.match(report, /→ Kinopoisk\s+1/);
  assert.match(report, /→ Criticker\s+1/);
  assert.match(report, /Source of each added rating:/);
  assert.match(report, /Letterboxd 2/);
  assert.match(report, /Already rated everywhere: 31 films/);
  assert.match(
    report,
    /Different ratings already present: 1 film \(left alone, never overwritten\)/,
  );
  assert.match(report, /Unresolved \/ not found: 2/);
  assert.match(report, /- Obscure Short \(1998\) → IMDb: no IMDb mapping/);
  assert.match(
    report,
    /- Unmapped KP Film \(1998\) → Kinopoisk: no IMDb ID found via Wikidata/,
  );
  assert.doesNotMatch(report, /This run would apply/);
  assert.doesNotMatch(report, /Planned additions:/);
});

test("formatCheckReport reports limits, native matches, conflicts and verbose details", () => {
  const limited: PlanResult = {
    ...plan,
    actions: [actions[0]!],
    alreadyRatedNative: 3,
    conflicts: [
      {
        site: "kinopoisk",
        target: "kinopoisk",
        imdbId: "tt9",
        title: "Clash",
        year: 2001,
        reason: "conflicting duplicate ratings on Kinopoisk: 8, 9",
      },
    ],
  };
  const report = formatCheckReport(limited, snapshots, {
    now,
    limit: 1,
    verbose: true,
  });
  assert.match(report, /This run would apply the first 1 of 2\./);
  assert.match(report, /Already rated via native match: 3/);
  assert.match(report, /Conflicts: 1/);
  assert.match(
    report,
    /- Clash \(2001\) → Kinopoisk: conflicting duplicate ratings/,
  );
  assert.match(report, /Planned additions:/);
  assert.match(
    report,
    /→ Kinopoisk\s+Dune: Part Two \(2024\): write 9 \(from Letterboxd, 9\/10\)/,
  );
  assert.doesNotMatch(report, /→ Criticker\s+Arrival/);
  assert.match(
    report,
    /Old Film \(1999\): Letterboxd 10 · Kinopoisk 8 · Criticker 9 · IMDb 7/,
  );
});

test("formatCheckReport labels TV plans and differing TV ratings", () => {
  const tvPlan: PlanResult = {
    ...plan,
    actions: [
      {
        imdbId: "tt0903747",
        title: "Breaking Bad",
        year: 2008,
        target: "imdb",
        source: "criticker",
        normalized: 10,
        targetValue: 10,
        targetRef: {
          site: "imdb",
          imdbId: "tt0903747",
          nativeKey: "tt0903747",
        },
        kind: "tv",
      },
    ],
    allPlannedCount: 1,
    tvConsidered: 5,
    tvComplete: 2,
    differingTvComplete: [
      {
        imdbId: "tt0944947",
        title: "Game of Thrones",
        year: 2011,
        ratings: { kinopoisk: 10, criticker: 9, imdb: 10 },
      },
    ],
  };
  const report = formatCheckReport(tvPlan, snapshots, { now, verbose: true });
  assert.match(report, /Already rated everywhere: 31 films/);
  assert.match(report, /TV shows already rated everywhere: 2 TV shows/);
  assert.match(
    report,
    /Different TV ratings already present: 1 TV show \(left alone, never overwritten\)/,
  );
  assert.match(
    report,
    /→ IMDb\s+Breaking Bad \(2008\) \[TV\]: write 10 \(from Criticker, 10\/10\)/,
  );
  assert.match(report, /Differing complete TV \(left alone\):/);
  assert.match(
    report,
    /Game of Thrones \(2011\): Kinopoisk 10 · Criticker 9 · IMDb 10/,
  );
});

test("formatCheckReport handles an empty plan", () => {
  const empty: PlanResult = {
    ...plan,
    actions: [],
    allPlannedCount: 0,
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
    unresolved: [],
  };
  const report = formatCheckReport(empty, snapshots, { now });
  assert.match(report, /Would add 0 ratings\./);
  assert.match(report, /Unresolved \/ not found: 1/);
  assert.match(
    report,
    /- Unmapped KP Film \(1998\) → Kinopoisk: no IMDb ID found via Wikidata/,
  );
});

test("formatApplyReport summarizes counts, remaining-after-limit and errors", () => {
  const result: ApplyResult = {
    runId: 1,
    planned: 2,
    applied: 2,
    verified: 1,
    unverified: 1,
    failed: 0,
    skippedAlreadyRated: 0,
    notAttempted: 0,
    errors: [
      "Verification failed for Arrival on Criticker: rating not present after write",
    ],
    interrupted: false,
  };
  const biggerPlan: PlanResult = { ...plan, allPlannedCount: 5 };
  const report = formatApplyReport(result, biggerPlan);
  assert.match(
    report,
    /Sync complete — 2 added, 1 verified, 0 failed, 1 unverified, 0 skipped \(already rated\), 0 not attempted\./,
  );
  assert.match(report, /Remaining after limit: 3/);
  assert.match(report, /- Verification failed for Arrival on Criticker/);

  const interrupted = formatApplyReport({ ...result, interrupted: true }, plan);
  assert.match(
    interrupted,
    /^Sync interrupted — 2 added, 1 verified, 0 failed, 1 unverified/,
  );
});
