import test from "node:test";
import assert from "node:assert/strict";
import {
  buildHistoryProfile,
  historyAffinityFor,
  normalizeImdbId,
  normalizeTitle,
  scoreRecommendation,
} from "../src/recs/score.ts";
import {
  aliasKeys,
  buildRatedTitleIndex,
  isRatedCandidate,
  localTitleId,
  lookupQueryFor,
  titleIdFor,
} from "../src/recs/identity.ts";
import type { ProfileRatingInput, RecSignals } from "../src/recs/types.ts";

function approx(
  actual: number | undefined,
  expected: number,
  epsilon = 1e-6,
): void {
  assert.ok(actual !== undefined, "expected a number");
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  );
}

test("normalizeImdbId accepts common forms and rejects junk", () => {
  assert.equal(normalizeImdbId("tt0133093"), "tt0133093");
  assert.equal(normalizeImdbId("133093"), "tt0133093");
  assert.equal(normalizeImdbId(" 00133093 "), "tt0133093");
  assert.equal(normalizeImdbId("23289160"), "tt23289160");
  assert.equal(normalizeImdbId(133093), "tt0133093");
  assert.equal(normalizeImdbId("tt0000000"), undefined);
  assert.equal(normalizeImdbId("0"), undefined);
  assert.equal(normalizeImdbId("tt"), undefined);
  assert.equal(normalizeImdbId("not-an-id"), undefined);
  assert.equal(normalizeImdbId(undefined), undefined);
});

test("normalizeTitle folds accents, punctuation and case", () => {
  assert.equal(normalizeTitle("Amélie"), "amelie");
  assert.equal(
    normalizeTitle("  Spider-Man: Across the Spider-Verse "),
    "spider man across the spider verse",
  );
  assert.equal(
    normalizeTitle("Léon: The Professional"),
    "leon the professional",
  );
  assert.equal(normalizeTitle(""), "");
  assert.equal(normalizeTitle(undefined), "");
});

test("scoreRecommendation scores a single MovieLens signal", () => {
  const signals: RecSignals = {
    ml: {
      title: "Heat",
      movieId: "1",
      prediction: 4.5,
      fallback: 4.5,
      blend: 9,
      genres: [],
      plot: "",
    },
  };
  const scored = scoreRecommendation(signals);
  assert.ok(scored);
  approx(scored.baseScore, 9);
  approx(scored.rankScore, 9);
  approx(scored.score, 9);
  assert.equal(scored.sourceCount, 1);
  assert.equal(scored.baseSourceCount, 1);
  assert.equal(scored.quality, undefined);
});

test("scoreRecommendation blends weighted site signals, quality, consensus and Letterboxd bonus", () => {
  const signals: RecSignals = {
    ml: {
      title: "Heat",
      movieId: "1",
      prediction: 4.765,
      fallback: 4.765,
      blend: 9.53,
      avg: 4,
      genres: [],
      plot: "",
    },
    cr: { psi: 100 },
    kp: { rank: 1, kpId: "1", title: "Heat", rating: 8.5 },
    imdb: { rank: 1, tt: "tt0113277", title: "Heat", rating: 8.2, genres: [] },
    ms: {
      rank: 1,
      percent: 100,
      showId: "1",
      title: "Heat",
      rating: 4.4,
      genres: [],
    },
    lb: {
      slug: "heat",
      title: "Heat",
      score: 2.5,
      hits: [
        { seed: "A", seedSlug: "a", rank: 1, slug: "heat", title: "Heat" },
      ],
    },
  };
  const scored = scoreRecommendation(signals);
  assert.ok(scored);
  const quality = (8 + 8.5 + 8.2 + 8.8) / 4;
  const base =
    (9.53 * 1 + 10 * 0.9 + 10 * 0.9 + 10 * 0.8 + 10 * 0.8 + quality * 0.3) /
    4.7;
  const rankScore = base + 0.2 * 4 + 0.1 * 2.5;
  approx(scored.baseScore, base);
  approx(scored.quality, quality);
  approx(scored.rankScore, rankScore);
  assert.equal(scored.score, 10);
  assert.equal(scored.baseSourceCount, 5);
  assert.equal(scored.sourceCount, 6);
});

test("scoreRecommendation maps KP and IMDb ranks with clamping", () => {
  const kpScore = (rank: number): number => {
    const scored = scoreRecommendation({ kp: { rank, kpId: "x", title: "x" } });
    assert.ok(scored);
    return scored.score;
  };
  approx(kpScore(1), 10);
  approx(kpScore(50), 8);
  approx(kpScore(200), 8);
  approx(kpScore(25), 10 - (2 * 24) / 49);

  const imdbScore = (rank: number): number => {
    const scored = scoreRecommendation({
      imdb: { rank, tt: "tt1", title: "x", genres: [] },
    });
    assert.ok(scored);
    return scored.score;
  };
  approx(imdbScore(1), 10);
  approx(imdbScore(12), 8.5);
  approx(imdbScore(30), 8.5);
  approx(imdbScore(4), 10 - (1.5 * 3) / 11);
});

test("scoreRecommendation caps the Letterboxd bonus and requires a base signal", () => {
  const withLb = (score: number) =>
    scoreRecommendation({
      imdb: { rank: 1, tt: "tt1", title: "x", genres: [] },
      lb: { slug: "x", title: "x", score, hits: [] },
    });
  approx(withLb(0)!.rankScore, 10);
  approx(withLb(1)!.rankScore, 10 + 0.1);
  approx(withLb(3)!.rankScore, 10 + 0.3);
  approx(withLb(9)!.rankScore, 10 + 0.3);
  approx(withLb(-2)!.rankScore, 10);

  assert.equal(
    scoreRecommendation({ lb: { slug: "x", title: "x", score: 5, hits: [] } }),
    null,
  );
  assert.equal(scoreRecommendation({}), null);
  // ML without a usable blend is ignored.
  assert.equal(
    scoreRecommendation({
      ml: {
        title: "x",
        movieId: "1",
        prediction: Number.NaN,
        fallback: Number.NaN,
        blend: Number.NaN,
        genres: [],
        plot: "",
      },
    }),
    null,
  );
});

function rating(
  titleId: string,
  site: ProfileRatingInput["site"],
  normalized: number,
  kind?: string,
  year?: number,
): ProfileRatingInput {
  return { titleId, site, normalized, kind, year };
}

test("buildHistoryProfile aggregates unique titles, sites, kinds, decades and distribution", () => {
  const profile = buildHistoryProfile([
    rating("a", "imdb", 10, "film", 1994),
    rating("a", "letterboxd", 10, "film", 1994),
    rating("b", "imdb", 8, "film", 1995),
    rating("c", "criticker", 9, "film", 1996),
    rating("d", "imdb", 7, "tv", 2004),
    rating("d", "movielens", 7, "tv", 2004),
    rating("e", "imdb", 5, "unknown", 2011),
    rating("z", "imdb", 10, "film", 1994),
  ]);
  // note: title z is distinct; recompute expectations from the rows above.
  assert.equal(profile.totalTitles, 6);
  assert.equal(profile.totalRatings, 8);
  const titleAverages = [10, 8, 9, 7, 5, 10];
  approx(
    profile.overallAverage,
    Math.round(
      (titleAverages.reduce((sum, value) => sum + value, 0) /
        titleAverages.length) *
        100,
    ) / 100,
  );
  assert.deepEqual(profile.kindCounts, { film: 4, tv: 1, unknown: 1 });
  assert.deepEqual(profile.siteCounts, [
    { site: "imdb", count: 5, average: 8 },
    { site: "criticker", count: 1, average: 9 },
    { site: "letterboxd", count: 1, average: 10 },
    { site: "movielens", count: 1, average: 7 },
  ]);
  assert.deepEqual(
    profile.ratingDistribution.map((entry) => entry.count),
    [0, 0, 0, 0, 1, 0, 1, 1, 1, 2],
  );
  assert.deepEqual(profile.decades, [
    { decade: 1990, count: 4, avg: 9.25 },
    { decade: 2000, count: 1, avg: 7 },
    { decade: 2010, count: 1, avg: 5 },
  ]);
  assert.deepEqual(profile.kindDecades, [
    { kind: "film", decade: 1990, count: 4, avg: 9.25 },
    { kind: "tv", decade: 2000, count: 1, avg: 7 },
  ]);
});

test("historyAffinityFor requires at least three titles in a kind+decade bucket and smooths with the prior", () => {
  const rows: ProfileRatingInput[] = [
    rating("a", "imdb", 10, "film", 1994),
    rating("b", "imdb", 10, "film", 1995),
    rating("c", "imdb", 10, "film", 1996),
    rating("d", "imdb", 5, "film", 2004),
    rating("e", "imdb", 5, "film", 2005),
    rating("f", "imdb", 5, "film", 2006),
    rating("g", "imdb", 8, "tv", 1994),
    rating("h", "imdb", 8, "tv", 1995),
  ];
  const profile = buildHistoryProfile(rows);
  // overall = round((10+10+10+5+5+5+8+8)/8, 2) = 7.63
  approx(profile.overallAverage, 7.63);
  const film90 = historyAffinityFor(profile, "film", 1993);
  approx(film90, (10 * 3 + 7.63 * 5) / 8);
  const film2000 = historyAffinityFor(profile, "film", 2007);
  approx(film2000, (5 * 3 + 7.63 * 5) / 8);
  assert.equal(historyAffinityFor(profile, "film", 1985), undefined);
  assert.equal(historyAffinityFor(profile, "tv", 1994), undefined);
  assert.equal(historyAffinityFor(profile, "film", undefined), undefined);
  assert.equal(historyAffinityFor(undefined, "film", 1994), undefined);
});

test("history affinity participates in the weighted score", () => {
  const rows: ProfileRatingInput[] = [
    rating("a", "imdb", 10, "film", 1994),
    rating("b", "imdb", 10, "film", 1995),
    rating("c", "imdb", 10, "film", 1996),
    rating("d", "imdb", 5, "film", 2004),
  ];
  const profile = buildHistoryProfile(rows);
  const signals: RecSignals = {
    imdb: { rank: 1, tt: "tt1", title: "x", rating: 9, genres: [] },
  };
  const withoutHistory = scoreRecommendation(signals);
  const withHistory = scoreRecommendation(signals, {
    profile,
    kind: "film",
    year: 1995,
  });
  assert.ok(withoutHistory && withHistory);
  // base with quality: (10*0.8 + 9*0.3) / 1.1
  approx(withoutHistory.baseScore, (8 + 2.7) / 1.1);
  const affinity = historyAffinityFor(profile, "film", 1995)!;
  approx(withHistory.baseScore, (8 + 2.7 + affinity * 0.15) / 1.25);
  assert.notEqual(withHistory.baseScore, withoutHistory.baseScore);
});

test("identity helpers produce stable IDs and prefer IMDb IDs", () => {
  const ex1 = localTitleId("film", "The Matrix", 1999);
  assert.equal(ex1, localTitleId("film", "the matrix", 1999));
  assert.notEqual(ex1, localTitleId("tv", "The Matrix", 1999));
  assert.notEqual(ex1, localTitleId("film", "The Matrix", 2000));
  assert.equal(
    titleIdFor({
      imdbId: "0133093",
      kind: "film",
      title: "The Matrix",
      year: 1999,
    }),
    "tt0133093",
  );
  assert.equal(
    titleIdFor({ kind: "film", title: "The Matrix", year: 1999 }),
    ex1,
  );
});

test("lookupQueryFor prefers Latin titles and skips unusable ones", () => {
  assert.equal(
    lookupQueryFor(["ゴジラ-1.0", "Godzilla Minus One", "Godzilla Minus One"]),
    "Godzilla Minus One",
  );
  assert.equal(lookupQueryFor(["Невский", undefined, "  "]), undefined);
  assert.equal(lookupQueryFor(["Amélie", "Le Fabuleux Destin"]), "Amélie");
  assert.deepEqual(
    aliasKeys(["Amélie", "amelie", "Le Fabuleux Destin"], 2001),
    ["amelie|2001", "le fabuleux destin|2001"],
  );
});

test("rated title index matches by ID, IMDb ID and title+year", () => {
  const index = buildRatedTitleIndex([
    {
      titleId: "tt0133093",
      imdbId: "tt0133093",
      title: "The Matrix",
      originalTitle: "The Matrix",
      year: 1999,
      kind: "film",
    },
    {
      titleId: "local:film:2000:abc",
      title: "Memento",
      originalTitle: "Memento",
      year: 2000,
      kind: "film",
    },
  ]);
  assert.equal(
    isRatedCandidate(index, {
      titleId: "tt0133093",
      imdbId: "0133093",
      aliases: ["Something Else"],
      year: 1999,
    }),
    true,
  );
  assert.equal(
    isRatedCandidate(index, {
      titleId: "tt9999999",
      imdbId: "tt9999999",
      aliases: ["The Matrix"],
      year: 1999,
    }),
    true,
  );
  assert.equal(
    isRatedCandidate(index, {
      titleId: "tt9999999",
      imdbId: "tt9999999",
      aliases: ["Memento"],
      year: 2000,
    }),
    true,
  );
  assert.equal(
    isRatedCandidate(index, {
      titleId: "tt9999999",
      imdbId: "tt9999999",
      aliases: ["The Matrix"],
      year: 2021,
    }),
    false,
  );
  assert.equal(
    isRatedCandidate(index, {
      titleId: "tt9999999",
      imdbId: "tt9999999",
      aliases: ["Heat"],
      year: 1995,
    }),
    false,
  );
});
