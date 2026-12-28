import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRecommendationFilter,
  genresText,
  normGenre,
} from "../src/recs/query.ts";
import { rowToRecommendation, rowToTitleMeta } from "../src/recs/records.ts";
import { buildMetaData } from "../src/recs/meta.ts";

test("buildRecommendationFilter builds bounded filters without D1-unsafe LIKE patterns", () => {
  const filter = buildRecommendationFilter({
    q: "50%_off",
    genres: ["Sci-Fi", "Drama"],
    genreMode: "all",
    excludeGenres: ["Horror"],
    countries: ["США"],
    minImdbRating: 7.5,
    minVotes: 1000,
    votesSource: "imdb",
    sources: ["imdb", "kinopoisk"],
    sourceMode: "all",
    sort: "title",
    limit: 500,
    offset: -3,
  });

  assert.equal(filter.limit, 100);
  assert.equal(filter.offset, 0);
  assert.match(filter.orderBy, /^t\.title COLLATE NOCASE ASC/);
  assert.deepEqual(filter.params.slice(0, 5), [
    "50%_off",
    "50%_off",
    "|sci-fi|",
    "|drama|",
    "|horror|",
  ]);
  assert.ok(
    filter.where.every((clause) => !clause.includes("LIKE")),
    "D1 caps LIKE patterns at 50 bytes; use instr/lower instead",
  );
  assert.ok(
    filter.where.some((clause) =>
      clause.includes("instr(lower(t.title), lower(?)) > 0"),
    ),
  );
  assert.ok(
    filter.where.some((clause) =>
      clause.includes(
        "instr(lower(COALESCE(t.original_title, '')), lower(?)) > 0",
      ),
    ),
  );
  assert.equal(
    filter.where.filter((clause) =>
      clause.includes("instr(r.genres_text, ?) > 0"),
    ).length,
    2,
  );
  assert.ok(
    filter.where.some((clause) =>
      clause.includes("instr(r.genres_text, ?) = 0"),
    ),
  );
  assert.ok(
    filter.where.some((clause) =>
      clause.includes("json_each(r.signals, '$.kp.countries')"),
    ),
  );
  assert.ok(
    filter.where.some((clause) =>
      clause.includes("json_extract(r.signals, '$.imdb.rating') >= ?"),
    ),
  );
  assert.ok(
    filter.where.some((clause) =>
      clause.includes("json_extract(r.signals, '$.imdb.votes') >= ?"),
    ),
  );
  assert.ok(filter.where.includes("(r.site_mask & ?) = ?"));
  assert.ok(filter.params.includes(7.5));
  assert.ok(filter.params.includes(1000));
  // imdb (8) + kinopoisk (4) = 12, passed twice for "all" mode.
  assert.deepEqual(filter.params.slice(-2), [12, 12]);
});

test("genres helpers normalize tokens deterministically", () => {
  assert.equal(genresText(["Sci-Fi", " sci-fi ", "Drama"]), "|sci-fi|drama|");
  assert.equal(normGenre("  Sci   Fi "), "sci fi");
  assert.equal(genresText([]), "");
});

test("record mappers derive title metadata and recommendation details", () => {
  const title = rowToTitleMeta({
    id: "tt0000001",
    title: "Heat",
    original_title: "Heat Original",
    year: 1995,
    kind: "film",
    imdb_id: "tt0000001",
    genres: '["Crime","Drama"]',
    plot: "A crew of thieves.",
    poster_url: "https://example.test/heat.jpg",
    runtime: 170,
  });
  assert.equal(title.id, "tt0000001");
  assert.equal(title.originalTitle, "Heat Original");
  assert.equal(title.year, 1995);
  assert.equal(title.imdbId, "tt0000001");
  assert.equal(title.runtime, 170);
  assert.deepEqual(title.genres, ["Crime", "Drama"]);
  assert.equal(
    title.justwatchUrl,
    "https://www.justwatch.com/us/search?q=Heat%20(1995)",
  );
  assert.equal(title.countries, undefined);

  const rec = rowToRecommendation({
    title_id: "tt0000001",
    title: "Heat",
    original_title: null,
    year: 1995,
    kind: "film",
    imdb_id: "tt0000001",
    genres: '["Crime"]',
    plot: "A crew of thieves.",
    poster_url: null,
    runtime: null,
    signals: JSON.stringify({
      kp: { rank: 1, kpId: "1", title: "Heat", countries: ["США", "Франция"] },
      imdb: { rank: 1, tt: "tt0000001", title: "Heat", genres: [] },
    }),
    rank_score: 9.1,
    score: 8.8,
    base_score: 8.2,
    quality: 8.4,
    source_count: 2,
    updated_at: "2026-12-27T12:00:00.000Z",
  });
  assert.equal(rec.title.id, "tt0000001");
  assert.deepEqual(rec.title.countries, ["США", "Франция"]);
  assert.equal(rec.baseSourceCount, 2);
  assert.equal(rec.quality, 8.4);
  assert.equal(rec.rankScore, 9.1);
  assert.equal(rec.score, 8.8);
  assert.equal(rec.baseScore, 8.2);
  assert.equal(rec.updatedAt, "2026-12-27T12:00:00.000Z");
  assert.equal(rec.signals.kp?.countries?.[0], "США");
  assert.equal(
    rec.title.justwatchUrl,
    "https://www.justwatch.com/us/search?q=Heat%20(1995)",
  );

  const sparse = rowToRecommendation({
    title_id: "local:tv:2020:abc",
    title: "No Year Show",
    kind: "tv",
    genres: "[]",
    plot: "",
    signals: "{}",
    rank_score: 1,
    score: 1,
    base_score: 1,
    source_count: 0,
    updated_at: "2026-12-27T12:00:00.000Z",
  });
  assert.equal(sparse.title.year, undefined);
  assert.equal(sparse.title.countries, undefined);
  assert.equal(sparse.quality, undefined);
  assert.equal(sparse.baseSourceCount, 0);
  assert.equal(
    sparse.title.justwatchUrl,
    "https://www.justwatch.com/us/search?q=No%20Year%20Show",
  );

  const baseRow = {
    title_id: "tt0000002",
    title: "Malformed Signals",
    kind: "film",
    genres: "[]",
    plot: "",
    rank_score: 1,
    score: 1,
    base_score: 1,
    source_count: 0,
    updated_at: "2026-12-27T12:00:00.000Z",
  };
  const nullSignals = rowToRecommendation({
    ...baseRow,
    signals: "null",
  });
  assert.deepEqual(nullSignals.signals, {});
  const nonArrayCountries = rowToRecommendation({
    ...baseRow,
    signals: JSON.stringify({ kp: { countries: "not-an-array" } }),
  });
  assert.equal(nonArrayCountries.title.countries, undefined);
});

test("buildMetaData aggregates compact rows and passes through static fields", () => {
  const statuses = [
    {
      task: "ratings:imdb",
      ok: true,
      lastAttemptAt: "2026-12-27T12:00:00.000Z",
      lastSuccessAt: "2026-12-27T12:00:00.000Z",
      itemCount: 5,
    },
  ];
  const meta = buildMetaData({
    recommendations: [
      {
        kind: "film",
        year: 1999,
        genres: '["Drama","Sci-Fi"]',
        countries: ["США"],
        siteMask: 5,
      },
      {
        kind: "tv",
        year: null,
        genres: "[]",
        countries: [],
        siteMask: 0,
      },
    ],
    skippedCount: 3,
    totalTitles: 10,
    totalRatings: 20,
    lastRefreshAt: "2026-12-27T12:00:00.000Z",
    recommendationsUpdatedAt: "2026-12-27T12:00:00.000Z",
    sourceStatuses: statuses,
  });

  assert.equal(meta.totalRecommendations, 2);
  assert.equal(meta.skippedCount, 3);
  assert.deepEqual(meta.kinds, { film: 1, tv: 1 });
  assert.equal(meta.minYear, 1999);
  assert.equal(meta.maxYear, 1999);
  assert.deepEqual(meta.genres, [
    { name: "Drama", count: 1 },
    { name: "Sci-Fi", count: 1 },
  ]);
  assert.deepEqual(meta.decades, [{ decade: 1990, count: 1 }]);
  assert.deepEqual(meta.countries, [{ name: "США", count: 1 }]);
  assert.equal(
    meta.sources.find((source) => source.site === "movielens")?.count,
    1,
  );
  assert.equal(
    meta.sources.find((source) => source.site === "kinopoisk")?.count,
    1,
  );
  assert.equal(meta.sources.find((source) => source.site === "imdb")?.count, 0);
  assert.equal(meta.totalTitles, 10);
  assert.equal(meta.totalRatings, 20);
  assert.equal(meta.lastRefreshAt, "2026-12-27T12:00:00.000Z");
  assert.equal(meta.recommendationsUpdatedAt, "2026-12-27T12:00:00.000Z");
  assert.deepEqual(meta.sourceStatuses, statuses);
});
