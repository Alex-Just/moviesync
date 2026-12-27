import test from "node:test";
import assert from "node:assert/strict";
import { RecsStore } from "../src/recs/db.ts";
import type {
  RecommendationRecord,
  RecKind,
  RecSignals,
} from "../src/recs/types.ts";

function mlSignal(title: string): NonNullable<RecSignals["ml"]> {
  return {
    title,
    movieId: "1",
    prediction: 4.8,
    fallback: 4.6,
    blend: 9.4,
    genres: [],
    plot: "",
  };
}

function makeRecord(input: {
  id: string;
  title: string;
  year?: number;
  kind?: RecKind;
  genres?: string[];
  originalTitle?: string;
  signals: RecSignals;
  score: number;
  rankScore: number;
  quality?: number;
  sourceCount: number;
}): RecommendationRecord {
  return {
    title: {
      id: input.id,
      imdbId: input.id.startsWith("tt") ? input.id : undefined,
      title: input.title,
      originalTitle: input.originalTitle,
      year: input.year,
      kind: input.kind ?? "film",
      genres: input.genres ?? [],
      plot: `Plot for ${input.title}`,
      posterUrl: `https://example.test/${input.id}.jpg`,
      runtime: 100,
    },
    signals: input.signals,
    rankScore: input.rankScore,
    score: input.score,
    baseScore: input.rankScore - 0.2,
    quality: input.quality,
    sourceCount: input.sourceCount,
    baseSourceCount: input.sourceCount,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function seedStore(): RecsStore {
  const store = new RecsStore(":memory:");
  const records: RecommendationRecord[] = [
    makeRecord({
      id: "tt0000001",
      title: "The Matrix",
      year: 1999,
      genres: ["Science Fiction", "Action"],
      signals: {
        ml: { ...mlSignal("The Matrix"), avg: 4.5, numRatings: 5000 },
        cr: { psi: 100 },
        imdb: {
          rank: 1,
          tt: "tt0000001",
          title: "The Matrix",
          rating: 8.7,
          votes: 2_000_000,
          genres: [],
        },
      },
      score: 9.4,
      rankScore: 9.8,
      quality: 8.8,
      sourceCount: 3,
    }),
    makeRecord({
      id: "tt0000002",
      title: "Heat",
      year: 1995,
      genres: ["Crime", "Drama"],
      signals: {
        ml: { ...mlSignal("Heat"), avg: 4.0, numRatings: 800 },
        kp: {
          rank: 1,
          kpId: "1",
          title: "Heat",
          rating: 8.3,
          countries: ["США"],
        },
        lb: {
          slug: "heat",
          title: "Heat",
          score: 2,
          hits: [
            {
              seed: "The Matrix",
              seedSlug: "matrix",
              rank: 1,
              slug: "heat",
              title: "Heat",
            },
          ],
        },
      },
      score: 9.1,
      rankScore: 9.3,
      quality: 8.3,
      sourceCount: 3,
    }),
    makeRecord({
      id: "tt0000003",
      title: "Dune: Part Two",
      year: 2024,
      genres: ["Science Fiction", "Adventure"],
      signals: {
        ml: { ...mlSignal("Dune: Part Two"), avg: 4.3, numRatings: 120000 },
        imdb: {
          rank: 3,
          tt: "tt0000003",
          title: "Dune: Part Two",
          rating: 8.4,
          votes: 700_000,
          genres: [],
        },
      },
      score: 8.7,
      rankScore: 9.0,
      quality: 8.4,
      sourceCount: 2,
    }),
    makeRecord({
      id: "tt0000004",
      title: "Planet Earth",
      year: 2006,
      kind: "tv",
      genres: ["Documentary"],
      signals: {
        ml: { ...mlSignal("Planet Earth"), avg: 4.1, numRatings: 3000 },
        cr: { psi: 95 },
      },
      score: 8.2,
      rankScore: 8.5,
      sourceCount: 2,
    }),
    makeRecord({
      id: "tt0000005",
      title: "100% Wolf",
      year: 2020,
      genres: ["Animation"],
      signals: {
        kp: {
          rank: 5,
          kpId: "5",
          title: "100% Wolf",
          rating: 6.5,
          countries: ["Россия"],
        },
      },
      score: 7.5,
      rankScore: 7.5,
      quality: 7.0,
      sourceCount: 1,
    }),
    makeRecord({
      id: "tt0000006",
      title: "No Year Show",
      kind: "tv",
      genres: ["Drama"],
      signals: {
        ms: {
          rank: 2,
          percent: 90,
          showId: "6",
          title: "No Year Show",
          rating: 4.0,
          voted: 500,
          genres: [],
        },
      },
      score: 7.0,
      rankScore: 7.0,
      sourceCount: 1,
    }),
    makeRecord({
      id: "tt0000007",
      title: "M_ovie",
      year: 2010,
      genres: ["Drama"],
      signals: { cr: { psi: 70 } },
      score: 6.5,
      rankScore: 6.5,
      sourceCount: 1,
    }),
    makeRecord({
      id: "tt0000008",
      title: "Movie",
      originalTitle: "Film Original",
      year: 2011,
      genres: ["Comedy"],
      signals: { cr: { psi: 60 } },
      score: 6.0,
      rankScore: 6.0,
      sourceCount: 1,
    }),
  ];
  store.replaceRecommendations(records, "2026-01-01T00:00:00.000Z");
  return store;
}

function ids(page: { items: RecommendationRecord[] }): string[] {
  return page.items.map((item) => item.title.id);
}

test("meta, source status and lookup cache round-trip with history preserved on failure", () => {
  const store = new RecsStore(":memory:");
  try {
    assert.equal(store.getMetaValue("missing"), undefined);
    store.setMetaValue("last_refresh_at", "2026-01-01T00:00:00.000Z");
    assert.equal(
      store.getMetaValue("last_refresh_at"),
      "2026-01-01T00:00:00.000Z",
    );

    store.setSourceStatus({
      task: "ratings:imdb",
      ok: true,
      lastAttemptAt: "2026-01-01T00:00:00.000Z",
      lastSuccessAt: "2026-01-01T00:00:00.000Z",
      itemCount: 12,
    });
    store.setSourceStatus({
      task: "ratings:imdb",
      ok: false,
      lastAttemptAt: "2026-01-02T00:00:00.000Z",
      itemCount: 12,
      error: "session expired",
    });
    let statuses = store.listSourceStatuses();
    assert.equal(statuses.length, 1);
    assert.deepEqual(statuses[0], {
      task: "ratings:imdb",
      ok: false,
      lastAttemptAt: "2026-01-02T00:00:00.000Z",
      lastSuccessAt: "2026-01-01T00:00:00.000Z",
      itemCount: 12,
      error: "session expired",
    });
    store.setSourceStatus({
      task: "source:imdb",
      ok: true,
      lastAttemptAt: "2026-01-02T00:00:00.000Z",
      lastSuccessAt: "2026-01-02T00:00:00.000Z",
      itemCount: 5,
    });
    store.setSourceStatus({
      task: "ratings:imdb",
      ok: true,
      lastAttemptAt: "2026-01-03T00:00:00.000Z",
      lastSuccessAt: "2026-01-03T00:00:00.000Z",
      itemCount: 13,
    });
    statuses = store.listSourceStatuses();
    assert.deepEqual(
      statuses.map((status) => status.task),
      ["ratings:imdb", "source:imdb"],
    );
    assert.equal(statuses[0]!.error, undefined);
    assert.equal(statuses[0]!.lastSuccessAt, "2026-01-03T00:00:00.000Z");
    assert.equal(statuses[0]!.itemCount, 13);

    assert.equal(store.getLookup("criticker:heat|1995"), undefined);
    store.putLookup(
      "criticker:heat|1995",
      { found: true, psi: 98 },
      "2026-01-01T00:00:00.000Z",
    );
    assert.deepEqual(store.getLookup("criticker:heat|1995"), {
      found: true,
      psi: 98,
    });
    store.putLookup(
      "criticker:heat|1995",
      { found: false },
      "2026-01-02T00:00:00.000Z",
    );
    assert.deepEqual(store.getLookup("criticker:heat|1995"), { found: false });
  } finally {
    store.close();
  }
});

test("upsertTitle upgrades unknown kinds to known ones and never downgrades", () => {
  const store = new RecsStore(":memory:");
  try {
    store.upsertTitle({
      id: "local:1",
      kind: "unknown",
      title: "Mystery",
      year: 2000,
    });
    store.upsertTitle({
      id: "local:1",
      kind: "film",
      title: "Mystery",
      year: 2000,
      imdbId: "tt1234567",
    });
    let detail = store.getTitleDetail("local:1");
    assert.equal(detail?.title.kind, "film");
    assert.equal(detail?.title.imdbId, "tt1234567");
    store.upsertTitle({
      id: "local:1",
      kind: "unknown",
      title: "",
      year: undefined,
    });
    detail = store.getTitleDetail("local:1");
    assert.equal(detail?.title.kind, "film");
    assert.equal(detail?.title.title, "Mystery");
    assert.equal(detail?.title.year, 2000);
  } finally {
    store.close();
  }
});

test("replaceRatingsForSite tracks only changed ratings in history and replaces per site", () => {
  const store = new RecsStore(":memory:");
  try {
    store.upsertTitle({
      id: "tt0000001",
      imdbId: "tt0000001",
      kind: "film",
      title: "The Matrix",
      year: 1999,
    });
    store.upsertTitle({
      id: "tt0000002",
      imdbId: "tt0000002",
      kind: "film",
      title: "Heat",
      year: 1995,
    });
    const first = store.replaceRatingsForSite(
      "imdb",
      [
        {
          titleId: "tt0000001",
          rawValue: "10",
          normalized: 10,
          siteKey: "tt0000001",
        },
        {
          titleId: "tt0000002",
          rawValue: "9",
          normalized: 9,
          siteKey: "tt0000002",
          siteRef: { slug: "heat" },
        },
        {
          titleId: "tt0000002",
          rawValue: "1",
          normalized: 1,
          siteKey: "duplicate",
        },
      ],
      "2026-01-01T00:00:00.000Z",
    );
    assert.equal(first, 2);
    const second = store.replaceRatingsForSite(
      "imdb",
      [
        {
          titleId: "tt0000001",
          rawValue: "10",
          normalized: 10,
          siteKey: "tt0000001",
        },
        {
          titleId: "tt0000002",
          rawValue: "9",
          normalized: 9,
          siteKey: "tt0000002",
        },
      ],
      "2026-01-02T00:00:00.000Z",
    );
    assert.equal(second, 0);
    const third = store.replaceRatingsForSite(
      "imdb",
      [
        {
          titleId: "tt0000001",
          rawValue: "10",
          normalized: 10,
          siteKey: "tt0000001",
        },
        {
          titleId: "tt0000002",
          rawValue: "7",
          normalized: 7,
          siteKey: "tt0000002",
        },
      ],
      "2026-01-03T00:00:00.000Z",
    );
    assert.equal(third, 1);
    store.replaceRatingsForSite(
      "letterboxd",
      [
        {
          titleId: "tt0000002",
          rawValue: "4.5",
          normalized: 9,
          siteKey: "heat",
          siteRef: { slug: "heat" },
        },
      ],
      "2026-01-03T00:00:00.000Z",
    );
    const detail = store.getTitleDetail("tt0000002");
    assert.deepEqual(detail?.ratings, [
      {
        site: "imdb",
        rawValue: "7",
        normalized: 7,
        observedAt: "2026-01-03T00:00:00.000Z",
      },
      {
        site: "letterboxd",
        rawValue: "4.5",
        normalized: 9,
        observedAt: "2026-01-03T00:00:00.000Z",
      },
    ]);
    // Removing one site's ratings does not affect the other site.
    store.replaceRatingsForSite("imdb", [], "2026-01-04T00:00:00.000Z");
    assert.deepEqual(
      store.getTitleDetail("tt0000002")?.ratings.map((row) => row.site),
      ["letterboxd"],
    );
    assert.equal(
      store.replaceRatingsForSite(
        "imdb",
        [
          {
            titleId: "tt0000001",
            rawValue: "10",
            normalized: 10,
            siteKey: "tt0000001",
          },
        ],
        "2026-01-05T00:00:00.000Z",
      ),
      1,
    );
    // History rows accumulate across changes, including the re-add after removal.
    const profile = store.getProfile();
    assert.equal(profile.totalTitles, 2);
    assert.equal(profile.totalRatings, 2);
  } finally {
    store.close();
  }
});

test("getLetterboxdFavoriteSeeds selects top-rated (4.5–5★) film slugs only", () => {
  const store = new RecsStore(":memory:");
  try {
    for (const [id, title, kind] of [
      ["tt1", "Ten", "film"],
      ["tt2", "Nine", "film"],
      ["tt3", "Eight", "film"],
      ["tt4", "Ten TV", "tv"],
      ["tt5", "No Slug", "film"],
    ] as const) {
      store.upsertTitle({ id, imdbId: id, kind, title, year: 2000 });
    }
    store.replaceRatingsForSite(
      "letterboxd",
      [
        {
          titleId: "tt1",
          rawValue: "5",
          normalized: 10,
          siteKey: "ten",
          siteRef: { slug: "ten" },
        },
        {
          titleId: "tt2",
          rawValue: "4.5",
          normalized: 9,
          siteKey: "nine",
          siteRef: { slug: "nine" },
        },
        {
          titleId: "tt3",
          rawValue: "4",
          normalized: 8,
          siteKey: "eight",
          siteRef: { slug: "eight" },
        },
        {
          titleId: "tt4",
          rawValue: "5",
          normalized: 10,
          siteKey: "ten-tv",
          siteRef: { slug: "ten-tv" },
        },
        {
          titleId: "tt5",
          rawValue: "5",
          normalized: 10,
          siteKey: "no-slug",
          siteRef: { other: "x" },
        },
      ],
      "2026-01-01T00:00:00.000Z",
    );
    const seeds = store.getLetterboxdFavoriteSeeds(10);
    assert.deepEqual(seeds, [
      { titleId: "tt1", title: "Ten", year: 2000, normalized: 10, slug: "ten" },
      {
        titleId: "tt2",
        title: "Nine",
        year: 2000,
        normalized: 9,
        slug: "nine",
      },
    ]);
    assert.equal(store.getLetterboxdFavoriteSeeds(1).length, 1);
  } finally {
    store.close();
  }
});

test("replaceSourceItems swaps one site and listSourceItems round-trips payloads", () => {
  const store = new RecsStore(":memory:");
  try {
    store.replaceSourceItems(
      "movielens",
      [
        {
          site: "movielens",
          itemKey: "1",
          title: "Heat",
          originalTitle: undefined,
          year: 1995,
          kind: "film",
          imdbId: "tt0113277",
          payload: { movieId: "1", prediction: 5 },
          fetchedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          site: "movielens",
          itemKey: "2",
          title: "Old",
          payload: { movieId: "2" },
          fetchedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      "2026-01-01T00:00:00.000Z",
    );
    store.replaceSourceItems(
      "imdb",
      [
        {
          site: "imdb",
          itemKey: "tt1",
          title: "IMDb Pick",
          payload: { rank: 1 },
          fetchedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      "2026-01-01T00:00:00.000Z",
    );
    store.replaceSourceItems(
      "movielens",
      [
        {
          site: "movielens",
          itemKey: "3",
          title: "New",
          payload: { movieId: "3" },
          fetchedAt: "2026-01-02T00:00:00.000Z",
        },
      ],
      "2026-01-02T00:00:00.000Z",
    );
    const ml = store.listSourceItems("movielens");
    assert.equal(ml.length, 1);
    assert.equal(ml[0]!.itemKey, "3");
    assert.deepEqual(ml[0]!.payload, { movieId: "3" });
    assert.equal(ml[0]!.fetchedAt, "2026-01-02T00:00:00.000Z");
    assert.equal(ml[0]!.kind, undefined);
    const all = store.listSourceItems();
    assert.deepEqual(
      all.map((item) => `${item.site}:${item.itemKey}`),
      ["imdb:tt1", "movielens:3"],
    );
  } finally {
    store.close();
  }
});

test("queryRecommendations filters by search text, kind, years, genre, sources, score and count", () => {
  const store = seedStore();
  try {
    assert.equal(store.queryRecommendations().total, 8);
    assert.equal(store.queryRecommendations().limit, 50);
    assert.deepEqual(ids(store.queryRecommendations({ q: "matrix" })), [
      "tt0000001",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ q: "MATRIX" })), [
      "tt0000001",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ q: "original" })), [
      "tt0000008",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ q: "100%" })), [
      "tt0000005",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ q: "100_" })), []);
    assert.deepEqual(ids(store.queryRecommendations({ q: "M_" })), [
      "tt0000007",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ q: "no such" })), []);
    assert.equal(store.queryRecommendations({ q: "   " }).total, 8);

    assert.equal(store.queryRecommendations({ kind: "film" }).total, 6);
    assert.deepEqual(ids(store.queryRecommendations({ kind: "tv" })), [
      "tt0000004",
      "tt0000006",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ after: 1999 })), [
      "tt0000003",
      "tt0000004",
      "tt0000005",
      "tt0000007",
      "tt0000008",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ before: 2006 })), [
      "tt0000001",
      "tt0000002",
    ]);
    assert.deepEqual(
      ids(store.queryRecommendations({ after: 1995, before: 2011 })),
      ["tt0000001", "tt0000004", "tt0000007"],
    );

    assert.deepEqual(
      ids(store.queryRecommendations({ genre: "science fiction" })),
      ["tt0000001", "tt0000003"],
    );
    assert.deepEqual(
      ids(store.queryRecommendations({ genre: "SCIENCE FICTION" })),
      ["tt0000001", "tt0000003"],
    );
    assert.deepEqual(
      ids(store.queryRecommendations({ genre: "Documentary" })),
      ["tt0000004"],
    );
    assert.equal(store.queryRecommendations({ genre: "unknown" }).total, 0);

    assert.equal(
      store.queryRecommendations({ sources: ["movielens"] }).total,
      4,
    );
    assert.deepEqual(
      ids(
        store.queryRecommendations({
          sources: ["imdb", "myshows"],
          sourceMode: "any",
        }),
      ),
      ["tt0000001", "tt0000003", "tt0000006"],
    );
    assert.deepEqual(
      ids(
        store.queryRecommendations({
          sources: ["movielens", "criticker"],
          sourceMode: "all",
        }),
      ),
      ["tt0000001", "tt0000004"],
    );
    assert.deepEqual(
      ids(
        store.queryRecommendations({
          sources: ["movielens", "criticker", "imdb"],
          sourceMode: "all",
        }),
      ),
      ["tt0000001"],
    );
    assert.deepEqual(
      ids(store.queryRecommendations({ sources: ["letterboxd"] })),
      ["tt0000002"],
    );
    // Unknown source names are ignored rather than producing an empty mask match.
    assert.equal(
      store.queryRecommendations({ sources: ["bogus" as unknown as "imdb"] })
        .total,
      8,
    );

    assert.equal(store.queryRecommendations({ minSources: 2 }).total, 4);
    assert.deepEqual(ids(store.queryRecommendations({ minSources: 3 })), [
      "tt0000001",
      "tt0000002",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ minSources: 1 })), [
      "tt0000001",
      "tt0000002",
      "tt0000003",
      "tt0000004",
      "tt0000005",
      "tt0000006",
      "tt0000007",
      "tt0000008",
    ]);

    assert.deepEqual(ids(store.queryRecommendations({ minScore: 8.7 })), [
      "tt0000001",
      "tt0000002",
      "tt0000003",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ maxScore: 7.5 })), [
      "tt0000005",
      "tt0000006",
      "tt0000007",
      "tt0000008",
    ]);
    assert.deepEqual(
      ids(store.queryRecommendations({ minScore: 7, maxScore: 8.5 })),
      ["tt0000004", "tt0000005", "tt0000006"],
    );
  } finally {
    store.close();
  }
});

test("queryRecommendations filters by multi-genre, exclusions, countries, years, site ratings and votes", () => {
  const store = seedStore();
  try {
    const idsFor = (query: Parameters<RecsStore["queryRecommendations"]>[0]) =>
      ids(store.queryRecommendations({ ...query, limit: 100 }));

    // Multi-genre include: any vs all, case-insensitive; legacy single genre still works.
    assert.deepEqual(
      idsFor({ genres: ["Science Fiction", "Action"], genreMode: "any" }),
      ["tt0000001", "tt0000003"],
    );
    assert.deepEqual(
      idsFor({ genres: ["science fiction", "action"], genreMode: "all" }),
      ["tt0000001"],
    );
    assert.deepEqual(idsFor({ genres: ["Drama", "Crime"], genreMode: "any" }), [
      "tt0000002",
      "tt0000006",
      "tt0000007",
    ]);
    assert.deepEqual(idsFor({ genres: ["Drama", "Crime"], genreMode: "all" }), [
      "tt0000002",
    ]);
    assert.deepEqual(idsFor({ genres: ["Drama"] }), [
      "tt0000002",
      "tt0000006",
      "tt0000007",
    ]);
    assert.deepEqual(idsFor({ genre: "Drama", excludeGenres: ["Crime"] }), [
      "tt0000006",
      "tt0000007",
    ]);

    // Excluded genres remove titles carrying any excluded token.
    assert.deepEqual(idsFor({ excludeGenres: ["Drama", "Action"] }), [
      "tt0000003",
      "tt0000004",
      "tt0000005",
      "tt0000008",
    ]);

    // Countries come from Kinopoisk signals (exact names from meta); excluded countries
    // also keep titles without any country data.
    assert.deepEqual(idsFor({ countries: ["США"] }), ["tt0000002"]);
    assert.deepEqual(idsFor({ countries: [" США ", "Россия", "сша"] }), [
      "tt0000002",
      "tt0000005",
    ]);
    assert.deepEqual(idsFor({ excludeCountries: ["США"] }), [
      "tt0000001",
      "tt0000003",
      "tt0000004",
      "tt0000005",
      "tt0000006",
      "tt0000007",
      "tt0000008",
    ]);

    // Exact year, inclusive range and decade.
    assert.deepEqual(idsFor({ year: 1995 }), ["tt0000002"]);
    assert.deepEqual(idsFor({ yearFrom: 1999, yearTo: 2006 }), [
      "tt0000001",
      "tt0000004",
    ]);
    assert.deepEqual(idsFor({ yearFrom: 2000, yearTo: 2010 }), [
      "tt0000004",
      "tt0000007",
    ]);
    assert.deepEqual(idsFor({ decade: 1990 }), ["tt0000001", "tt0000002"]);
    assert.deepEqual(idsFor({ decade: 2020 }), ["tt0000003", "tt0000005"]);
    assert.deepEqual(idsFor({ decade: 2010 }), ["tt0000007", "tt0000008"]);
    assert.deepEqual(idsFor({ year: 1999, decade: 1990 }), ["tt0000001"]);
    assert.deepEqual(idsFor({ year: 1995, decade: 2010 }), []);

    // Per-site rating ranges use native scales: IMDb/KP/community 0–10, PSI 0–100,
    // MovieLens avg 0–5, MyShows match 0–100. Missing signals are excluded.
    assert.deepEqual(idsFor({ minImdbRating: 8.5 }), ["tt0000001"]);
    assert.deepEqual(idsFor({ maxImdbRating: 8.4 }), ["tt0000003"]);
    assert.deepEqual(idsFor({ minImdbRating: 8, maxImdbRating: 8.5 }), [
      "tt0000003",
    ]);
    assert.deepEqual(idsFor({ minKpRating: 8 }), ["tt0000002"]);
    assert.deepEqual(idsFor({ maxKpRating: 7 }), ["tt0000005"]);
    assert.deepEqual(idsFor({ minCritickerPsi: 95 }), [
      "tt0000001",
      "tt0000004",
    ]);
    assert.deepEqual(idsFor({ maxCritickerPsi: 80 }), [
      "tt0000007",
      "tt0000008",
    ]);
    assert.deepEqual(idsFor({ minMlAvg: 4.2 }), ["tt0000001", "tt0000003"]);
    assert.deepEqual(idsFor({ maxMlAvg: 4.1 }), ["tt0000002", "tt0000004"]);
    assert.deepEqual(idsFor({ minMsPercent: 85 }), ["tt0000006"]);
    assert.deepEqual(idsFor({ minQuality: 8.4 }), ["tt0000001", "tt0000003"]);
    assert.deepEqual(idsFor({ maxQuality: 8.0 }), ["tt0000005"]);

    // Minimum votes: per source or best of IMDb / MovieLens / MyShows ("any").
    assert.deepEqual(idsFor({ minVotes: 1_000_000 }), ["tt0000001"]);
    assert.deepEqual(idsFor({ minVotes: 800_000, votesSource: "imdb" }), [
      "tt0000001",
    ]);
    assert.deepEqual(idsFor({ minVotes: 10_000, votesSource: "movielens" }), [
      "tt0000003",
    ]);
    assert.deepEqual(idsFor({ minVotes: 3000, votesSource: "movielens" }), [
      "tt0000001",
      "tt0000003",
      "tt0000004",
    ]);
    assert.deepEqual(idsFor({ minVotes: 400, votesSource: "myshows" }), [
      "tt0000006",
    ]);
    assert.deepEqual(idsFor({ minVotes: 500_000 }), ["tt0000001", "tt0000003"]);
    assert.deepEqual(idsFor({ minVotes: 400 }), [
      "tt0000001",
      "tt0000002",
      "tt0000003",
      "tt0000004",
      "tt0000006",
    ]);

    // Combined filters compose with AND.
    assert.deepEqual(
      idsFor({
        kind: "film",
        decade: 1990,
        genres: ["Drama", "Crime"],
        genreMode: "all",
        countries: ["США"],
        minMlAvg: 3.5,
        minKpRating: 8,
      }),
      ["tt0000002"],
    );
  } finally {
    store.close();
  }
});

test("queryRecommendations supports all sort orders, pagination and clamping", () => {
  const store = seedStore();
  try {
    const allIds = [
      "tt0000001",
      "tt0000002",
      "tt0000003",
      "tt0000004",
      "tt0000005",
      "tt0000006",
      "tt0000007",
      "tt0000008",
    ];
    assert.deepEqual(
      ids(store.queryRecommendations({ sort: "score" })),
      allIds,
    );
    assert.deepEqual(ids(store.queryRecommendations({ sort: "community" })), [
      "tt0000001",
      "tt0000003",
      "tt0000002",
      "tt0000005",
      "tt0000004",
      "tt0000006",
      "tt0000007",
      "tt0000008",
    ]);
    assert.deepEqual(
      ids(store.queryRecommendations({ sort: "sources" })),
      allIds,
    );
    assert.deepEqual(ids(store.queryRecommendations({ sort: "year_desc" })), [
      "tt0000003",
      "tt0000005",
      "tt0000008",
      "tt0000007",
      "tt0000004",
      "tt0000001",
      "tt0000002",
      "tt0000006",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ sort: "year_asc" })), [
      "tt0000002",
      "tt0000001",
      "tt0000004",
      "tt0000007",
      "tt0000008",
      "tt0000005",
      "tt0000003",
      "tt0000006",
    ]);
    assert.deepEqual(ids(store.queryRecommendations({ sort: "title" })), [
      "tt0000005",
      "tt0000003",
      "tt0000002",
      "tt0000007",
      "tt0000008",
      "tt0000006",
      "tt0000004",
      "tt0000001",
    ]);
    // Invalid sort falls back to score.
    assert.deepEqual(
      ids(store.queryRecommendations({ sort: "bogus" as never })),
      allIds,
    );

    const page = store.queryRecommendations({
      sort: "score",
      limit: 3,
      offset: 2,
    });
    assert.equal(page.total, 8);
    assert.equal(page.limit, 3);
    assert.equal(page.offset, 2);
    assert.deepEqual(ids(page), ["tt0000003", "tt0000004", "tt0000005"]);
    const last = store.queryRecommendations({
      sort: "score",
      limit: 3,
      offset: 6,
    });
    assert.deepEqual(ids(last), ["tt0000007", "tt0000008"]);
    assert.equal(store.queryRecommendations({ limit: 500 }).limit, 100);
    assert.equal(store.queryRecommendations({ limit: 0 }).limit, 1);
    assert.equal(store.queryRecommendations({ offset: -4 }).offset, 0);
  } finally {
    store.close();
  }
});

test("recommendation records round-trip with signals, computed baseSourceCount and detail lookups", () => {
  const store = seedStore();
  try {
    const heat = store.getRecommendation("tt0000002");
    assert.ok(heat);
    assert.equal(heat.title.title, "Heat");
    assert.equal(
      heat.title.justwatchUrl,
      "https://www.justwatch.com/us/search?q=Heat%20(1995)",
    );
    assert.equal(
      store.getRecommendation("tt0000006")?.title.justwatchUrl,
      "https://www.justwatch.com/us/search?q=No%20Year%20Show",
    );
    assert.equal(heat.quality, 8.3);
    assert.equal(heat.sourceCount, 3);
    assert.equal(heat.baseSourceCount, 2);
    assert.deepEqual(heat.title.genres, ["Crime", "Drama"]);
    assert.equal(heat.signals.ml?.blend, 9.4);
    assert.equal(heat.signals.lb?.score, 2);
    assert.equal(heat.title.posterUrl, "https://example.test/tt0000002.jpg");
    assert.equal(store.getRecommendation("missing"), undefined);

    store.upsertTitle({
      id: "tt0000002",
      imdbId: "tt0000002",
      kind: "film",
      title: "Heat",
      year: 1995,
    });
    store.replaceRatingsForSite(
      "imdb",
      [
        {
          titleId: "tt0000002",
          rawValue: "9",
          normalized: 9,
          siteKey: "tt0000002",
        },
      ],
      "2026-01-01T00:00:00.000Z",
    );
    store.replaceRatingsForSite(
      "criticker",
      [
        {
          titleId: "tt0000002",
          rawValue: "90",
          normalized: 9,
          siteKey: "/film/Heat/",
        },
      ],
      "2026-01-02T00:00:00.000Z",
    );
    const detail = store.getTitleDetail("tt0000002");
    assert.equal(detail?.title.title, "Heat");
    assert.equal(
      detail?.title.justwatchUrl,
      "https://www.justwatch.com/us/search?q=Heat%20(1995)",
    );
    assert.equal(
      detail?.recommendation?.title.justwatchUrl,
      "https://www.justwatch.com/us/search?q=Heat%20(1995)",
    );
    assert.deepEqual(detail?.title.countries, ["США"]);
    assert.deepEqual(detail?.recommendation?.title.countries, ["США"]);
    assert.equal(detail?.recommendation?.title.id, "tt0000002");
    assert.deepEqual(
      detail?.ratings.map((row) => row.site),
      ["criticker", "imdb"],
    );
    assert.equal(store.getTitleDetail("unknown"), undefined);
  } finally {
    store.close();
  }
});

test("profile, rated refs and meta summarize stored history and recommendation fields", () => {
  const store = seedStore();
  try {
    for (const [id, title, kind, year] of [
      ["tt0000001", "The Matrix", "film", 1999],
      ["tt0000002", "Heat", "film", 1995],
      ["tt0000009", "Some Show", "tv", 2004],
    ] as const) {
      store.upsertTitle({ id, imdbId: id, kind, title, year });
    }
    store.replaceRatingsForSite(
      "imdb",
      [
        {
          titleId: "tt0000001",
          rawValue: "10",
          normalized: 10,
          siteKey: "tt0000001",
        },
        {
          titleId: "tt0000002",
          rawValue: "9",
          normalized: 9,
          siteKey: "tt0000002",
        },
      ],
      "2026-01-01T00:00:00.000Z",
    );
    store.replaceRatingsForSite(
      "letterboxd",
      [
        {
          titleId: "tt0000001",
          rawValue: "5",
          normalized: 10,
          siteKey: "the-matrix",
          siteRef: { slug: "the-matrix" },
        },
        {
          titleId: "tt0000009",
          rawValue: "4",
          normalized: 8,
          siteKey: "some-show",
          siteRef: { slug: "some-show" },
        },
      ],
      "2026-01-01T00:00:00.000Z",
    );
    const profile = store.getProfile();
    assert.equal(profile.totalTitles, 3);
    assert.equal(profile.totalRatings, 4);
    assert.equal(profile.overallAverage, 9);
    assert.deepEqual(profile.kindCounts, { film: 2, tv: 1, unknown: 0 });
    const refs = store.listRatedTitleRefs();
    assert.deepEqual(
      refs.map((ref) => `${ref.titleId}:${ref.kind}:${ref.year}`),
      ["tt0000001:film:1999", "tt0000002:film:1995", "tt0000009:tv:2004"],
    );

    store.setMetaValue("last_refresh_at", "2026-01-02T00:00:00.000Z");
    store.setSourceStatus({
      task: "ratings:imdb",
      ok: true,
      lastAttemptAt: "2026-01-02T00:00:00.000Z",
      lastSuccessAt: "2026-01-02T00:00:00.000Z",
      itemCount: 2,
    });
    const meta = store.getMetaData();
    assert.equal(meta.totalRecommendations, 8);
    assert.deepEqual(meta.kinds, { film: 6, tv: 2 });
    assert.equal(meta.minYear, 1995);
    assert.equal(meta.maxYear, 2024);
    assert.deepEqual(meta.decades, [
      { decade: 2020, count: 2 },
      { decade: 2010, count: 2 },
      { decade: 2000, count: 1 },
      { decade: 1990, count: 2 },
    ]);
    assert.deepEqual(meta.countries, [
      { name: "Россия", count: 1 },
      { name: "США", count: 1 },
    ]);
    assert.equal(meta.totalTitles, 3);
    assert.equal(meta.totalRatings, 4);
    assert.equal(meta.lastRefreshAt, "2026-01-02T00:00:00.000Z");
    assert.equal(meta.recommendationsUpdatedAt, "2026-01-01T00:00:00.000Z");
    assert.deepEqual(meta.sources, [
      { site: "movielens", label: "MovieLens", count: 4 },
      { site: "criticker", label: "Criticker", count: 4 },
      { site: "kinopoisk", label: "Kinopoisk", count: 2 },
      { site: "imdb", label: "IMDb", count: 2 },
      { site: "myshows", label: "MyShows", count: 1 },
      { site: "letterboxd", label: "Letterboxd", count: 1 },
    ]);
    const genres = meta.genres as { name: string; count: number }[];
    assert.deepEqual(genres.slice(0, 3), [
      { name: "Drama", count: 3 },
      { name: "Science Fiction", count: 2 },
      { name: "Action", count: 1 },
    ]);
    assert.equal(
      (meta.sourceStatuses as { task: string }[])[0]!.task,
      "ratings:imdb",
    );
  } finally {
    store.close();
  }
});

test("skipTitle hides a recommendation locally, survives refresh, and can be undone", () => {
  const store = seedStore();
  try {
    assert.equal(store.skipTitle("missing"), undefined);
    assert.equal(store.getSkippedCount(), 0);
    assert.equal(store.isSkipped("tt0000002"), false);

    const firstSkip = store.skipTitle("tt0000002", "2026-02-01T10:00:00.000Z");
    assert.equal(firstSkip, "2026-02-01T10:00:00.000Z");
    assert.equal(store.isSkipped("tt0000002"), true);
    assert.equal(store.isSkipped("tt0000001"), false);

    // Hidden from every recommendation query and its total.
    assert.equal(store.queryRecommendations({ limit: 100 }).total, 7);
    assert.deepEqual(ids(store.queryRecommendations({ q: "Heat" })), []);
    assert.deepEqual(ids(store.queryRecommendations({ genres: ["Drama"] })), [
      "tt0000006",
      "tt0000007",
    ]);
    assert.deepEqual(
      ids(store.queryRecommendations({ sources: ["letterboxd"] })),
      [],
    );
    assert.equal(store.queryRecommendations({ sort: "sources" }).total, 7);
    assert.equal(
      store.queryRecommendations({ limit: 2, offset: 6 }).items.length,
      1,
    );

    // Meta counts exclude the skipped title and report skippedCount.
    let meta = store.getMetaData();
    assert.equal(meta.totalRecommendations, 7);
    assert.equal(meta.skippedCount, 1);
    assert.deepEqual(meta.kinds, { film: 5, tv: 2 });
    assert.equal(
      (meta.genres as { name: string }[]).some(
        (genre) => genre.name === "Crime",
      ),
      false,
    );
    assert.equal(
      (meta.sources as { site: string; count: number }[]).find(
        (site) => site.site === "letterboxd",
      )?.count,
      0,
    );
    assert.equal(
      (meta.countries as { name: string }[]).some(
        (country) => country.name === "США",
      ),
      false,
    );
    assert.deepEqual(meta.decades, [
      { decade: 2020, count: 2 },
      { decade: 2010, count: 2 },
      { decade: 2000, count: 1 },
      { decade: 1990, count: 1 },
    ]);

    // Skipped listing and detail flag.
    assert.deepEqual(
      store.listSkippedRecommendations().map((record) => record.title.id),
      ["tt0000002"],
    );
    assert.equal(store.getTitleDetail("tt0000002")?.skipped, true);
    assert.equal(store.getTitleDetail("tt0000001")?.skipped, false);

    // Re-skipping updates order; list is most recently skipped first.
    assert.equal(
      store.skipTitle("tt0000001", "2026-02-02T10:00:00.000Z"),
      "2026-02-02T10:00:00.000Z",
    );
    assert.deepEqual(
      store.listSkippedRecommendations().map((record) => record.title.id),
      ["tt0000001", "tt0000002"],
    );
    assert.equal(
      store.skipTitle("tt0000002", "2026-02-03T10:00:00.000Z"),
      "2026-02-03T10:00:00.000Z",
    );
    assert.deepEqual(
      store.listSkippedRecommendations().map((record) => record.title.id),
      ["tt0000002", "tt0000001"],
    );
    assert.equal(store.getSkippedCount(), 2);

    // Replacing the recommendation pool keeps skip rows, hides returning titles, and ignores
    // skipped titles that are no longer recommendations.
    const r1 = store.getRecommendation("tt0000001");
    const r2 = store.getRecommendation("tt0000002");
    const r3 = store.getRecommendation("tt0000003");
    assert.ok(r1 && r2 && r3);
    store.replaceRecommendations([r1, r2, r3], "2026-02-04T00:00:00.000Z");
    assert.deepEqual(ids(store.queryRecommendations({ limit: 100 })), [
      "tt0000003",
    ]);
    assert.equal(store.getSkippedCount(), 2);
    assert.deepEqual(
      store.listSkippedRecommendations().map((record) => record.title.id),
      ["tt0000002", "tt0000001"],
    );
    store.replaceRecommendations([r3], "2026-02-04T00:00:00.000Z");
    assert.equal(store.getSkippedCount(), 0);
    assert.deepEqual(store.listSkippedRecommendations(), []);
    assert.equal(store.getMetaData().skippedCount, 0);
    store.replaceRecommendations([r1, r2, r3], "2026-02-04T00:00:00.000Z");
    assert.equal(store.getSkippedCount(), 2);
    assert.deepEqual(ids(store.queryRecommendations({ limit: 100 })), [
      "tt0000003",
    ]);
    meta = store.getMetaData();
    assert.equal(meta.totalRecommendations, 1);
    assert.equal(meta.skippedCount, 2);

    // Unskip restores visibility immediately and is idempotent.
    assert.equal(store.unskipTitle("tt0000002"), true);
    assert.equal(store.unskipTitle("tt0000002"), false);
    assert.equal(store.isSkipped("tt0000002"), false);
    assert.equal(store.getTitleDetail("tt0000002")?.skipped, false);
    assert.deepEqual(ids(store.queryRecommendations({ limit: 100 })), [
      "tt0000002",
      "tt0000003",
    ]);
    assert.deepEqual(
      store.listSkippedRecommendations().map((record) => record.title.id),
      ["tt0000001"],
    );
    assert.equal(store.getSkippedCount(), 1);
    assert.equal(store.getMetaData().totalRecommendations, 2);
    assert.equal(store.getMetaData().skippedCount, 1);
  } finally {
    store.close();
  }
});
