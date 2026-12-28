import test from "node:test";
import assert from "node:assert/strict";
import {
  applyCritickerLookup,
  applyMovieLensLookup,
  buildCandidatePool,
  candidateLookupQuery,
  type Candidate,
  critickerLookupKey,
  finalizeCandidates,
  movielensLookupKey,
  selectLookupTargets,
} from "../src/recs/build.ts";
import { buildHistoryProfile } from "../src/recs/score.ts";
import type {
  CrFeedItem,
  ImdbFeedItem,
  KpFeedItem,
  LbFeedItem,
  MlFeedItem,
  MsFeedItem,
  RecSignals,
  StoredSourceItem,
} from "../src/recs/types.ts";

const FETCHED = "2026-01-01T00:00:00.000Z";

function stored<T extends object>(
  site: StoredSourceItem["site"],
  itemKey: string,
  payload: T,
): StoredSourceItem {
  return {
    site,
    itemKey,
    title:
      "title" in payload && typeof payload.title === "string"
        ? payload.title
        : itemKey,
    payload,
    fetchedAt: FETCHED,
  };
}

function ml(overrides: Partial<MlFeedItem> = {}): MlFeedItem {
  return {
    movieId: "1",
    title: "The Shawshank Redemption",
    year: 1994,
    imdb: "tt0111161",
    prediction: 5,
    fallback: 5,
    blend: 10,
    avg: 4.5,
    numRatings: 1000,
    genres: ["Drama", "Crime"],
    plot: "ML plot",
    posterPath: "/shaw.jpg",
    runtime: 142,
    ...overrides,
  };
}

function imdb(overrides: Partial<ImdbFeedItem> = {}): ImdbFeedItem {
  return {
    rank: 1,
    tt: "tt0111161",
    title: "Shawshank",
    year: 1994,
    kind: "film",
    rating: 9.3,
    votes: 2800000,
    genres: ["Drama"],
    image: "https://imdb.example/shaw.jpg",
    description: "IMDB plot",
    url: "https://www.imdb.com/title/tt0111161/",
    ...overrides,
  };
}

function kp(overrides: Partial<KpFeedItem> = {}): KpFeedItem {
  return {
    rank: 1,
    kpId: "100",
    title: "Побег из Шоушенка",
    originalTitle: "The Shawshank Redemption",
    year: 1994,
    kind: "film",
    rating: 9.1,
    url: "https://www.kinopoisk.ru/film/100/",
    ...overrides,
  };
}

function ms(overrides: Partial<MsFeedItem> = {}): MsFeedItem {
  return {
    rank: 1,
    percent: 95,
    showId: "500",
    title: "Some Show",
    year: 2020,
    rating: 4.2,
    voted: 500,
    genres: ["Drama"],
    image: "https://myshows.example/show.jpg",
    url: "https://en.myshows.me/shows/500/",
    ...overrides,
  };
}

function lb(overrides: Partial<LbFeedItem> = {}): LbFeedItem {
  return {
    slug: "heat-1995",
    title: "Heat",
    year: 1995,
    score: 1.5,
    hits: [
      {
        seed: "The Shawshank Redemption",
        seedSlug: "the-shawshank-redemption",
        rank: 1,
        slug: "heat-1995",
        title: "Heat",
        year: 1995,
      },
    ],
    ...overrides,
  };
}

function testPool() {
  const items: StoredSourceItem[] = [
    // MovieLens / IMDb / Criticker / Kinopoisk / Letterboxd all describe Shawshank.
    stored("movielens", "1", ml()),
    stored("imdb", "tt0111161", imdb()),
    stored("kinopoisk", "100", kp()),
    stored("criticker", "cr-shaw", {
      title: "The Shawshank Redemption",
      year: 1994,
      kind: "film",
      psi: 100,
      url: "https://www.criticker.com/film/The-Shawshank-Redemption/",
      poster: "https://criticker.example/shaw.webp",
    } satisfies CrFeedItem),
    stored(
      "movielens",
      "2",
      ml({
        movieId: "2",
        title: "Heat",
        year: 1995,
        imdb: "tt0113277",
        genres: ["Crime"],
        posterPath: "/heat.jpg",
      }),
    ),
    stored("letterboxd", "heat-1995", lb()),
    // Letterboxd-only items must not create candidates on their own.
    stored(
      "letterboxd",
      "orphan",
      lb({
        slug: "orphan",
        title: "Unknown LB Film",
        year: 2001,
        score: 2,
        hits: [],
      }),
    ),
    // TV show from MyShows only.
    stored("myshows", "500", ms()),
    // Standalone KP series without a Latin original title.
    stored(
      "kinopoisk",
      "200",
      kp({
        kpId: "200",
        title: "Невский",
        originalTitle: undefined,
        year: 2015,
        kind: "tv",
        rank: 4,
        rating: 7.6,
        url: "https://www.kinopoisk.ru/series/200/",
      }),
    ),
    // Standalone Criticker film.
    stored("criticker", "cr-cool", {
      title: "Cool Hand Luke",
      year: 1967,
      kind: "film",
      psi: 100,
      url: "https://www.criticker.com/film/Cool-Hand-Luke/",
      poster: "https://criticker.example/cool.webp",
    } satisfies CrFeedItem),
    // MovieLens movie whose kind is only revealed as TV by a Criticker card.
    stored(
      "movielens",
      "9",
      ml({
        movieId: "9",
        title: "Planet Earth",
        year: 2006,
        imdb: "tt0795176",
        genres: ["Documentary"],
        posterPath: "/earth.jpg",
        plot: "Planet plot",
      }),
    ),
    stored("criticker", "cr-earth", {
      title: "Planet Earth",
      year: 2006,
      kind: "tv",
      psi: 100,
      url: "https://www.criticker.com/tv/Planet-Earth-2006/",
    } satisfies CrFeedItem),
  ];
  return buildCandidatePool(items);
}

test("buildCandidatePool merges cross-site items by IMDb ID and normalized title/year", () => {
  const pool = testPool();
  assert.equal(pool.candidates.length, 6);
  const shaw = pool.candidates.find(
    (candidate) => candidate.imdbId === "tt0111161",
  );
  assert.ok(shaw);
  assert.equal(shaw.key, "tt0111161");
  assert.equal(shaw.title, "The Shawshank Redemption");
  assert.equal(shaw.year, 1994);
  assert.equal(shaw.kind, "film");
  assert.equal(shaw.plot, "ML plot");
  assert.equal(shaw.posterUrl, "https://image.tmdb.org/t/p/w342/shaw.jpg");
  assert.equal(shaw.runtime, 142);
  assert.deepEqual(shaw.genres, ["Drama", "Crime"]);
  assert.ok(shaw.aliases.includes("Shawshank"));
  assert.ok(shaw.aliases.includes("The Shawshank Redemption"));
  assert.deepEqual(Object.keys(shaw.signals).sort(), [
    "cr",
    "imdb",
    "kp",
    "ml",
  ]);
  assert.equal(shaw.signals.ml?.blend, 10);
  assert.equal(shaw.signals.ml?.url, "https://movielens.org/movies/1");
  assert.equal(shaw.signals.imdb?.rank, 1);
  assert.equal(shaw.signals.imdb?.votes, 2800000);
  assert.equal(shaw.signals.kp?.rank, 1);
  assert.equal(shaw.signals.kp?.url, "https://www.kinopoisk.ru/film/100/");
  assert.equal(shaw.signals.cr?.psi, 100);
  assert.equal(shaw.signals.lb, undefined);

  const heat = pool.candidates.find(
    (candidate) => candidate.imdbId === "tt0113277",
  );
  assert.ok(heat);
  assert.equal(heat.title, "Heat");
  assert.deepEqual(Object.keys(heat.signals).sort(), ["lb", "ml"]);
  assert.equal(heat.signals.lb?.hits.length, 1);
  assert.equal(heat.signals.lb?.url, "https://letterboxd.com/film/heat-1995/");
  assert.equal(heat.signals.lb?.score, 1.5);

  const show = pool.candidates.find(
    (candidate) => candidate.title === "Some Show",
  );
  assert.ok(show);
  assert.equal(show.kind, "tv");
  assert.equal(show.year, 2020);
  assert.equal(show.imdbId, undefined);
  assert.deepEqual(Object.keys(show.signals), ["ms"]);
  assert.equal(show.signals.ms?.percent, 95);
  assert.equal(show.posterUrl, "https://myshows.example/show.jpg");

  const nevsky = pool.candidates.find(
    (candidate) => candidate.title === "Невский",
  );
  assert.ok(nevsky);
  assert.equal(nevsky.kind, "tv");
  assert.equal(nevsky.year, 2015);
  assert.equal(nevsky.originalTitle, undefined);
  assert.equal(nevsky.signals.kp?.rank, 4);

  const cool = pool.candidates.find(
    (candidate) => candidate.title === "Cool Hand Luke",
  );
  assert.ok(cool);
  assert.equal(cool.kind, "film");
  assert.equal(cool.year, 1967);
  assert.equal(cool.signals.cr?.psi, 100);
  assert.equal(cool.posterUrl, "https://criticker.example/cool.webp");

  const earth = pool.candidates.find(
    (candidate) => candidate.imdbId === "tt0795176",
  );
  assert.ok(earth);
  assert.equal(earth.kind, "tv");
  assert.deepEqual(Object.keys(earth.signals).sort(), ["cr", "ml"]);
  assert.equal(earth.title, "Planet Earth");
});

test("buildCandidatePool handles title+year matching without IMDb IDs and ignores year mismatches", () => {
  const pool = buildCandidatePool([
    stored(
      "movielens",
      "1",
      ml({ title: "Dune", year: 2021, imdb: undefined, movieId: "1" }),
    ),
    stored(
      "kinopoisk",
      "2",
      kp({ title: "Дюна", originalTitle: "Dune", year: 2021, kpId: "2" }),
    ),
    stored(
      "kinopoisk",
      "3",
      kp({ title: "Дюна", originalTitle: "Dune", year: 1984, kpId: "3" }),
    ),
    stored("criticker", "cr", {
      title: "Dune",
      year: 2020,
      kind: "film",
      psi: 90,
      url: "https://www.criticker.com/film/Dune-2020/",
    } satisfies CrFeedItem),
    stored(
      "letterboxd",
      "lb",
      lb({ slug: "dune-2021", title: "Dune", year: 2021, score: 1.1 }),
    ),
  ]);
  assert.equal(pool.candidates.length, 2);
  const modern = pool.candidates.find((candidate) => candidate.year === 2021);
  assert.ok(modern);
  assert.deepEqual(Object.keys(modern.signals).sort(), [
    "cr",
    "kp",
    "lb",
    "ml",
  ]);
  const classic = pool.candidates.find((candidate) => candidate.year === 1984);
  assert.ok(classic);
  assert.equal(classic.title, "Dune");
  assert.deepEqual(Object.keys(classic.signals), ["kp"]);
});

test("buildCandidatePool and finalizeCandidates carry Kinopoisk countries into title metadata", () => {
  const pool = buildCandidatePool([
    stored(
      "movielens",
      "1",
      ml({ movieId: "1", title: "Heat", year: 1995, imdb: "tt0113277" }),
    ),
    stored(
      "kinopoisk",
      "55",
      kp({
        kpId: "55",
        title: "Схватка",
        originalTitle: "Heat",
        year: 1995,
        countries: ["США"],
      }),
    ),
    stored(
      "kinopoisk",
      "56",
      kp({
        kpId: "56",
        title: "Другое кино",
        originalTitle: "Other Film",
        year: 2024,
        kind: "film",
        countries: ["Россия", "США", "россия"],
      }),
    ),
  ]);
  const heat = pool.candidates.find(
    (candidate) => candidate.imdbId === "tt0113277",
  );
  assert.ok(heat);
  assert.deepEqual(heat.countries, ["США"]);
  assert.deepEqual(heat.signals.kp?.countries, ["США"]);
  const other = pool.candidates.find(
    (candidate) => candidate.title === "Other Film",
  );
  assert.ok(other);
  assert.deepEqual(other.countries, ["Россия", "США"]);

  const result = finalizeCandidates(pool.candidates, {
    ratedRows: [],
    now: new Date("2026-01-01T00:00:00.000Z"),
  });
  const heatRecord = result.records.find(
    (record) => record.title.title === "Heat",
  );
  assert.ok(heatRecord);
  assert.deepEqual(heatRecord.title.countries, ["США"]);
  const otherRecord = result.records.find(
    (record) => record.title.title === "Other Film",
  );
  assert.ok(otherRecord);
  assert.deepEqual(otherRecord.title.countries, ["Россия", "США"]);
});

test("candidateLookupQuery prefers original Latin titles and lookup keys are stable", () => {
  const pool = testPool();
  const nevsky = pool.candidates.find(
    (candidate) => candidate.title === "Невский",
  )!;
  assert.equal(candidateLookupQuery(nevsky), undefined);
  const earth = pool.candidates.find(
    (candidate) => candidate.title === "Planet Earth",
  )!;
  assert.equal(candidateLookupQuery(earth), "Planet Earth");
  assert.equal(
    critickerLookupKey("Planet Earth", 2006),
    "criticker:v2:planet earth|2006",
  );
  assert.equal(critickerLookupKey("Heat", undefined), "criticker:v2:heat|");
  assert.equal(
    movielensLookupKey("Heat", 1995, "tt0113277"),
    "movielens:imdb:tt0113277",
  );
  assert.equal(movielensLookupKey("Heat", 1995), "movielens:heat|1995");
});

function candidate(
  key: string,
  title: string,
  year: number | undefined,
  kind: Candidate["kind"],
  signals: RecSignals,
  extra: Partial<Candidate> = {},
): Candidate {
  return {
    key,
    title,
    year,
    kind,
    signals,
    genres: [],
    countries: [],
    plot: "",
    aliases: [],
    ...extra,
  };
}

const imdbTop = (rank = 1, tt = "tt1"): RecSignals["imdb"] => ({
  rank,
  tt,
  title: "x",
  genres: [],
});
const mlTop = (blend: number): RecSignals["ml"] => ({
  title: "x",
  movieId: "1",
  prediction: blend / 2,
  fallback: blend / 2,
  blend,
  genres: [],
  plot: "",
});

test("selectLookupTargets picks bounded overall and recent targets and skips existing signals and TV for MovieLens", () => {
  const now = new Date("2026-06-01T12:00:00.000Z");
  const candidates = [
    candidate(
      "alpha",
      "Alpha",
      2024,
      "film",
      { ml: mlTop(9.6) },
      { imdbId: "tt10" },
    ),
    candidate(
      "beta",
      "Beta",
      1990,
      "film",
      {
        kp: { rank: 1, kpId: "1", title: "Beta" },
        ...{ imdb: imdbTop(1, "tt11") },
      },
      { imdbId: "tt11" },
    ),
    candidate("gamma", "Gamma", 2020, "film", { cr: { psi: 100 } }),
    candidate("delta", "Delta", 1995, "film", {
      ms: { rank: 1, percent: 80, showId: "1", title: "Delta", genres: [] },
    }),
    candidate("epsilon", "Epsilon", 2024, "film", { ml: mlTop(9.0) }),
    candidate("zeta", "Zeta", 2020, "film", { ml: mlTop(8.0) }),
    candidate("eta", "Eta", 2023, "film", {
      ms: { rank: 2, percent: 95, showId: "2", title: "Eta", genres: [] },
    }),
    candidate("theta", "Theta Show", 2010, "tv", {
      ms: {
        rank: 1,
        percent: 70,
        showId: "3",
        title: "Theta Show",
        genres: [],
      },
    }),
  ];
  // A pre-existing MovieLens title should not be selected for MovieLens again.
  candidates.push(candidate("iota", "Iota", 2024, "film", { ml: mlTop(9.8) }));
  const cr = selectLookupTargets(candidates, "criticker", {
    now,
    overall: 2,
    recent: 1,
  });
  // Beta (kp+imdb consensus) then Iota (ML 9.8) overall; Alpha (ML 9.6) fills the recent slot.
  assert.deepEqual(
    cr.map((target) => target.candidate.key),
    ["beta", "iota", "alpha"],
  );
  assert.equal(cr[0]!.cacheKey, "criticker:v2:beta|1990");
  assert.equal(cr[1]!.cacheKey, "criticker:v2:iota|2024");
  assert.equal(cr[2]!.cacheKey, "criticker:v2:alpha|2024");
  assert.ok(cr[0]!.preliminary > cr[1]!.preliminary);

  const mlTargets = selectLookupTargets(candidates, "movielens", {
    now,
    overall: 2,
    recent: 1,
  });
  // Existing ML and TV candidates are excluded: Beta > Gamma, then Eta is recent.
  assert.deepEqual(
    mlTargets.map((target) => target.candidate.key),
    ["beta", "gamma", "eta"],
  );
  assert.equal(mlTargets[0]!.cacheKey, "movielens:imdb:tt0000011");
  assert.equal(mlTargets[1]!.cacheKey, "movielens:gamma|2020");
  assert.equal(mlTargets[2]!.cacheKey, "movielens:eta|2023");

  const none = selectLookupTargets(candidates, "criticker", {
    now,
    overall: 0,
    recent: 0,
  });
  assert.deepEqual(none, []);

  // With enough candidates of both kinds, overall and recent quotas alternate films and TV.
  const mixed = [
    candidate("f1", "Film One", 1990, "film", {
      kp: { rank: 1, kpId: "1", title: "x" },
    }),
    candidate("f2", "Film Two", 1991, "film", {
      kp: { rank: 2, kpId: "2", title: "x" },
    }),
    candidate("f3", "Film Three", 2021, "film", {
      kp: { rank: 3, kpId: "3", title: "x" },
    }),
    candidate("t1", "TV One", 2024, "tv", {
      ms: { rank: 1, percent: 100, showId: "1", title: "x", genres: [] },
    }),
    candidate("t2", "TV Two", 2023, "tv", {
      ms: { rank: 2, percent: 99, showId: "2", title: "x", genres: [] },
    }),
    candidate("t3", "TV Three", 2022, "tv", {
      ms: { rank: 3, percent: 98, showId: "3", title: "x", genres: [] },
    }),
  ];
  const balanced = selectLookupTargets(mixed, "criticker", {
    now,
    overall: 4,
    recent: 2,
  });
  assert.deepEqual(
    balanced.map((target) => target.candidate.key),
    ["f1", "t1", "f2", "t2", "f3", "t3"],
  );
});

test("applyCritickerLookup and applyMovieLensLookup attach signals without overwriting existing ones", () => {
  const crCandidate = candidate(
    "x",
    "Cool Hand Luke",
    1967,
    "film",
    {},
    { aliases: ["Cool Hand Luke"] },
  );
  assert.equal(applyCritickerLookup(crCandidate, { found: false }), false);
  assert.deepEqual(crCandidate.signals, {});
  assert.equal(
    applyCritickerLookup(crCandidate, {
      found: true,
      psi: 99,
      url: "https://criticker/x",
      kind: "film",
    }),
    true,
  );
  assert.deepEqual(crCandidate.signals.cr, {
    psi: 99,
    url: "https://criticker/x",
  });
  const existingCr = candidate("y", "Y", 2000, "film", { cr: { psi: 50 } });
  assert.equal(
    applyCritickerLookup(existingCr, { found: true, psi: 100, kind: "tv" }),
    true,
  );
  assert.equal(existingCr.signals.cr?.psi, 50);
  assert.equal(existingCr.kind, "tv");

  const mlCandidate = candidate(
    "z",
    "Zed",
    undefined,
    undefined,
    {},
    { imdbId: undefined },
  );
  assert.equal(applyMovieLensLookup(mlCandidate, { found: false }), false);
  assert.deepEqual(mlCandidate.signals, {});
  const result = {
    found: true,
    item: {
      movieId: "77",
      title: "Zed",
      originalTitle: "Zéd",
      year: 1999,
      imdb: "tt0077777",
      prediction: 4.5,
      fallback: 4.0,
      blend: 8.5,
      avg: 4.1,
      numRatings: 50,
      genres: ["Drama"],
      plot: "Zed plot",
      posterPath: "/zed.jpg",
      runtime: 101,
    } satisfies MlFeedItem,
  };
  assert.equal(applyMovieLensLookup(mlCandidate, result), true);
  assert.equal(mlCandidate.imdbId, "tt0077777");
  assert.equal(mlCandidate.originalTitle, "Zéd");
  assert.equal(mlCandidate.year, 1999);
  assert.deepEqual(mlCandidate.genres, ["Drama"]);
  assert.equal(mlCandidate.plot, "Zed plot");
  assert.equal(
    mlCandidate.posterUrl,
    "https://image.tmdb.org/t/p/w342/zed.jpg",
  );
  assert.equal(mlCandidate.runtime, 101);
  assert.equal(mlCandidate.signals.ml?.blend, 8.5);
  assert.equal(mlCandidate.signals.ml?.url, "https://movielens.org/movies/77");
  // Existing ML signal is preserved.
  applyMovieLensLookup(mlCandidate, {
    found: true,
    item: { ...result.item, movieId: "88", blend: 1 },
  });
  assert.equal(mlCandidate.signals.ml?.movieId, "77");
  assert.equal(mlCandidate.signals.ml?.blend, 8.5);
});

test("finalizeCandidates excludes rated titles, dedupes identities, applies history and sorts", () => {
  const profile = buildHistoryProfile([
    { titleId: "r1", site: "imdb", normalized: 10, kind: "film", year: 1994 },
    { titleId: "r2", site: "imdb", normalized: 10, kind: "film", year: 1995 },
    { titleId: "r3", site: "imdb", normalized: 10, kind: "film", year: 1996 },
    { titleId: "r4", site: "imdb", normalized: 5, kind: "film", year: 2004 },
  ]);
  const candidates: Candidate[] = [
    candidate(
      "heat",
      "Heat",
      1995,
      "film",
      { ml: mlTop(9.4), lb: lb({ score: 2 }) },
      {
        imdbId: "tt0113277",
        genres: ["Crime", "Drama"],
        plot: "Heat plot",
        posterUrl: "https://poster/heat.jpg",
        runtime: 170,
        aliases: ["Heat"],
      },
    ),
    candidate(
      "rated-imdb",
      "Rated One",
      2001,
      "film",
      { imdb: imdbTop(1, "tt0000001") },
      { imdbId: "tt0000001" },
    ),
    candidate(
      "memento",
      "Memento",
      2000,
      "film",
      { cr: { psi: 100 } },
      { aliases: ["Memento"] },
    ),
    candidate("dune-2021", "Dune", 2021, "film", {
      ms: { rank: 1, percent: 90, showId: "1", title: "Dune", genres: [] },
    }),
    candidate("lb-only", "LB Only", 2000, "film", {
      lb: lb({ slug: "lb-only" }),
    }),
    candidate("cr-only", "CR Only", 1985, "film", { cr: { psi: 100 } }),
    candidate(
      "dup-low",
      "Duplicate",
      1999,
      "film",
      { imdb: imdbTop(8, "tt0000099") },
      { imdbId: "tt0000099" },
    ),
    candidate(
      "dup-high",
      "Duplicate",
      1999,
      "film",
      { ml: mlTop(9.8), imdb: imdbTop(8, "tt0000099") },
      { imdbId: "tt0000099", genres: ["Sci-Fi"], plot: "Best dup" },
    ),
    candidate("no-title", "", 2000, "film", { ml: mlTop(10) }),
  ];
  const ratedRows = [
    {
      titleId: "tt0000001",
      imdbId: "tt0000001",
      title: "Rated One",
      year: 2001,
      kind: "film",
    },
    {
      titleId: "local:film:2000:abc",
      title: "Memento",
      originalTitle: "Memento",
      year: 2000,
      kind: "film",
    },
    {
      titleId: "tt0000002",
      imdbId: "tt0000002",
      title: "Dune",
      year: 1984,
      kind: "film",
    },
  ];
  const now = new Date("2026-02-03T04:05:06.000Z");
  const result = finalizeCandidates(candidates, { ratedRows, profile, now });
  // Rated One (IMDb ID) and Memento (title+year) excluded; Dune 2021 is not the rated 1984 film.
  assert.equal(result.excluded, 2);
  assert.equal(result.candidates, candidates.length);
  assert.deepEqual(
    result.records.map((record) => record.title.title),
    ["Duplicate", "Heat", "Dune"],
  );

  const bestDup = result.records[0]!;
  assert.equal(bestDup.title.id, "tt0000099");
  assert.equal(bestDup.title.imdbId, "tt0000099");
  assert.equal(bestDup.title.plot, "Best dup");
  assert.deepEqual(bestDup.title.genres, ["Sci-Fi"]);
  assert.equal(bestDup.updatedAt, now.toISOString());
  assert.equal(bestDup.signals.ml?.blend, 9.8);
  // ML 9.8 + IMDb rank 8 (9.04545...) + history (1999 film) + consensus 0.2.
  const imdbRank8 = 10 - (1.5 * 7) / 11;
  const dupHistory = (30 + 8.75 * 5) / 8;
  const dupBase = (9.8 + imdbRank8 * 0.8 + dupHistory * 0.15) / (1.8 + 0.15);
  assert.ok(Math.abs(bestDup.baseScore - dupBase) < 1e-9);
  assert.ok(Math.abs(bestDup.rankScore - (dupBase + 0.2)) < 1e-9);
  assert.ok(Math.abs(bestDup.historyAffinity! - dupHistory) < 1e-9);

  const heat = result.records[1]!;
  assert.equal(heat.title.id, "tt0113277");
  assert.equal(heat.title.imdbId, "tt0113277");
  assert.equal(heat.title.year, 1995);
  assert.equal(heat.title.kind, "film");
  assert.deepEqual(heat.title.genres, ["Crime", "Drama"]);
  assert.equal(heat.title.posterUrl, "https://poster/heat.jpg");
  assert.equal(heat.title.runtime, 170);
  // History bucket 1990s film: avg 10 over 3 titles; prior overall = 8.75 -> smoothed (30 + 43.75) / 8
  assert.ok(Math.abs(heat.historyAffinity! - (30 + 8.75 * 5) / 8) < 1e-9);
  // Base with history: ML 9.4 weight 1, history 0.15; consensus 0; LB bonus 0.2.
  const history = (30 + 8.75 * 5) / 8;
  const expectedBase = (9.4 + history * 0.15) / 1.15;
  assert.ok(Math.abs(heat.baseScore - expectedBase) < 1e-9);
  assert.ok(Math.abs(heat.rankScore - (expectedBase + 0.2)) < 1e-9);
  assert.equal(heat.sourceCount, 2);

  const dune = result.records[2]!;
  assert.equal(dune.title.title, "Dune");
  assert.equal(dune.title.year, 2021);
  assert.equal(dune.title.id.startsWith("local:film:2021:"), true);
  assert.equal(dune.title.imdbId, undefined);
  assert.equal(dune.title.originalTitle, undefined);
  assert.equal(dune.signals.ms?.percent, 90);
});

test("finalizeCandidates returns an empty list when there is nothing scoreable", () => {
  const result = finalizeCandidates(
    [candidate("lb", "Only LB", 2000, "film", { lb: lb({}) })],
    { ratedRows: [], now: new Date("2026-01-01T00:00:00.000Z") },
  );
  assert.deepEqual(result.records, []);
  assert.equal(result.excluded, 0);
  assert.equal(result.candidates, 1);
  assert.deepEqual(
    finalizeCandidates([], {
      ratedRows: [],
      now: new Date("2026-01-01T00:00:00.000Z"),
    }),
    { records: [], excluded: 0, candidates: 0 },
  );
});
