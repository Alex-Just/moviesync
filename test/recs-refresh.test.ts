import test from "node:test";
import assert from "node:assert/strict";
import type { ChromeSession } from "../src/browser.ts";
import type { Config } from "../src/config.ts";
import { InterruptedError } from "../src/errors.ts";
import { RecsStore } from "../src/recs/db.ts";
import type { RecsFetchers } from "../src/recs/fetch.ts";
import { consolidateSnapshot, runRecsRefresh } from "../src/recs/refresh.ts";
import type {
  CrFeedItem,
  CrLookupResult,
  ImdbFeedItem,
  KpFeedItem,
  LbFeedItem,
  LetterboxdSeed,
  MlFeedItem,
  MlLookupResult,
  MsFeedItem,
  RecKind,
  RefreshReport,
  StoredSourceItem,
} from "../src/recs/types.ts";
import { SITES, type Site } from "../src/scales.ts";
import { StateStore } from "../src/state.ts";
import type { RatedRow, SiteAdapter, SiteSnapshot } from "../src/types.ts";

const CONFIG: Config = {
  critickerUsername: "sample_criticker",
  imdbUserId: "ur00000000",
  kinopoiskUserId: "0000000",
  letterboxdUsername: "sample_letterboxd",
  movielensUsername: "sample_movielens",
  myshowsUsername: "sample_myshows",
};

function row(
  partial: Partial<RatedRow> &
    Pick<
      RatedRow,
      "site" | "nativeKey" | "rawValue" | "normalized" | "kind" | "title"
    >,
): RatedRow {
  return partial;
}

function snapshot(site: Site, ratedRows: RatedRow[]): SiteSnapshot {
  return {
    site,
    ratedRows,
    nativeKeys: new Set(ratedRows.map((entry) => entry.nativeKey)),
    filmsByImdb: new Map(),
    tvByImdb: new Map(),
    ignoredUnrated: 0,
    excludedTv: 0,
    unresolved: [],
  };
}

function baseFixtures(): Record<Site, SiteSnapshot> {
  return {
    movielens: snapshot("movielens", [
      row({
        site: "movielens",
        nativeKey: "shawk",
        rawValue: "5",
        normalized: 10,
        kind: "film",
        title: "The Shawshank Redemption",
        year: 1994,
        imdbId: "tt0111161",
      }),
      row({
        site: "movielens",
        nativeKey: "godfather",
        rawValue: "5",
        normalized: 10,
        kind: "film",
        title: "The Godfather",
        year: 1972,
        imdbId: "tt0068646",
      }),
    ]),
    criticker: snapshot("criticker", [
      row({
        site: "criticker",
        nativeKey: "/film/The-Godfather/",
        rawValue: "95",
        normalized: 10,
        kind: "film",
        title: "The Godfather",
        year: 1972,
        imdbId: "tt0068646",
      }),
    ]),
    kinopoisk: snapshot("kinopoisk", [
      row({
        site: "kinopoisk",
        nativeKey: "/film/326/",
        rawValue: "9",
        normalized: 9,
        kind: "film",
        title: "Крёстный отец",
        year: 1972,
        imdbId: "tt0068646",
        siteRef: { kpId: "326" },
      }),
    ]),
    imdb: snapshot("imdb", [
      row({
        site: "imdb",
        nativeKey: "tt0111161",
        rawValue: "10",
        normalized: 10,
        kind: "film",
        title: "The Shawshank Redemption",
        year: 1994,
        imdbId: "tt0111161",
      }),
    ]),
    letterboxd: snapshot("letterboxd", [
      row({
        site: "letterboxd",
        nativeKey: "the-shawshank-redemption",
        rawValue: "5",
        normalized: 10,
        kind: "film",
        title: "The Shawshank Redemption",
        year: 1994,
        imdbId: "tt0111161",
        siteRef: { slug: "the-shawshank-redemption" },
      }),
    ]),
    myshows: snapshot("myshows", [
      row({
        site: "myshows",
        nativeKey: "show:900",
        rawValue: "4",
        normalized: 8,
        kind: "tv",
        title: "Rated Show",
        year: 2020,
        imdbId: "tt1000001",
        siteRef: { showId: "900" },
      }),
    ]),
  };
}

function stored<T extends object>(
  site: StoredSourceItem["site"],
  itemKey: string,
  payload: T,
): StoredSourceItem {
  const fields = payload as Record<string, unknown>;
  return {
    site,
    itemKey,
    title: typeof fields.title === "string" ? fields.title : itemKey,
    payload,
    fetchedAt: "2026-01-01T10:00:00.000Z",
  };
}

function mlItem(overrides: Partial<MlFeedItem> = {}): MlFeedItem {
  return {
    movieId: "1",
    title: "Goodfellas",
    year: 1990,
    imdb: "tt0099685",
    prediction: 5,
    fallback: 4.5,
    blend: 9.5,
    avg: 4.2,
    numRatings: 5000,
    genres: ["Crime", "Drama"],
    plot: "Henry Hill's life.",
    posterPath: "/goodfellas.jpg",
    runtime: 146,
    ...overrides,
  };
}

function baseFeedItems(): {
  movielens: StoredSourceItem[];
  criticker: StoredSourceItem[];
  kinopoisk: StoredSourceItem[];
  imdb: StoredSourceItem[];
  myshows: StoredSourceItem[];
  letterboxd: StoredSourceItem[];
} {
  const shawshankMl = mlItem({
    movieId: "shawk",
    title: "The Shawshank Redemption",
    year: 1994,
    imdb: "tt0111161",
    blend: 10,
    posterPath: "/shaw.jpg",
  });
  const heatMl = mlItem({
    movieId: "heat",
    title: "Heat",
    year: 1995,
    imdb: "tt0113277",
    prediction: 4.5,
    fallback: 4.5,
    blend: 9,
    genres: ["Crime", "Drama"],
    plot: "Cops and robbers.",
    posterPath: "/heat.jpg",
    runtime: 170,
  });
  return {
    movielens: [
      stored("movielens", "goodfellas", mlItem()),
      stored("movielens", "shawk", shawshankMl),
      stored("movielens", "heat", heatMl),
    ],
    criticker: [
      stored("criticker", "cr-goodfellas", {
        title: "Goodfellas",
        year: 1990,
        kind: "film",
        psi: 100,
        url: "https://www.criticker.com/film/Goodfellas/",
      } satisfies CrFeedItem),
      stored("criticker", "cr-cool", {
        title: "Cool Hand Luke",
        year: 1967,
        kind: "film",
        psi: 100,
        url: "https://www.criticker.com/film/Cool-Hand-Luke/",
      } satisfies CrFeedItem),
    ],
    kinopoisk: [
      stored("kinopoisk", "100", {
        rank: 1,
        kpId: "100",
        title: "Побег из Шоушенка",
        originalTitle: "The Shawshank Redemption",
        year: 1994,
        kind: "film",
        rating: 9.1,
        url: "https://www.kinopoisk.ru/film/100/",
      } satisfies KpFeedItem),
      stored("kinopoisk", "101", {
        rank: 2,
        kpId: "101",
        title: "Славные парни",
        originalTitle: "Goodfellas",
        year: 1990,
        kind: "film",
        rating: 9.0,
        url: "https://www.kinopoisk.ru/film/101/",
      } satisfies KpFeedItem),
      stored("kinopoisk", "102", {
        rank: 3,
        kpId: "102",
        title: "Невский",
        year: 2015,
        kind: "tv",
        rating: 7.6,
        url: "https://www.kinopoisk.ru/series/102/",
      } satisfies KpFeedItem),
    ],
    imdb: [
      stored("imdb", "tt0113277", {
        rank: 1,
        tt: "tt0113277",
        title: "Heat",
        year: 1995,
        kind: "film",
        rating: 8.3,
        votes: 800000,
        genres: ["Crime", "Drama"],
        image: "https://imdb.example/heat.jpg",
        description: "IMDb Heat plot.",
        url: "https://www.imdb.com/title/tt0113277/",
      } satisfies ImdbFeedItem),
    ],
    myshows: [
      stored("myshows", "500", {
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
      } satisfies MsFeedItem),
      stored("myshows", "901", {
        rank: 2,
        percent: 90,
        showId: "901",
        title: "Rated Show",
        year: 2020,
        rating: 4.0,
        genres: [],
        url: "https://en.myshows.me/shows/901/",
      } satisfies MsFeedItem),
    ],
    letterboxd: [
      stored("letterboxd", "goodfellas-1990", {
        slug: "goodfellas-1990",
        title: "Goodfellas",
        year: 1990,
        score: 1.5,
        hits: [
          {
            seed: "The Shawshank Redemption",
            seedSlug: "the-shawshank-redemption",
            rank: 1,
            slug: "goodfellas-1990",
            title: "Goodfellas",
            year: 1990,
          },
        ],
      } satisfies LbFeedItem),
      stored("letterboxd", "heat-1995", {
        slug: "heat-1995",
        title: "Heat",
        year: 1995,
        score: 0.8,
        hits: [
          {
            seed: "The Shawshank Redemption",
            seedSlug: "the-shawshank-redemption",
            rank: 2,
            slug: "heat-1995",
            title: "Heat",
            year: 1995,
          },
        ],
      } satisfies LbFeedItem),
      stored("letterboxd", "unknown-lb", {
        slug: "unknown-lb",
        title: "Unknown LB",
        year: 2001,
        score: 2,
        hits: [],
      } satisfies LbFeedItem),
    ],
  };
}

type FeedKey =
  | "movielens"
  | "criticker"
  | "kinopoisk"
  | "imdb"
  | "myshows"
  | "letterboxd";

interface FakeHarness {
  recs: RecsStore;
  state: StateStore;
  fixtures: Record<Site, SiteSnapshot | Error>;
  feeds: Record<FeedKey, StoredSourceItem[] | Error>;
  crLookup: (
    query: string,
    year: number | undefined,
    kind?: RecKind,
    aliases?: string[],
  ) => CrLookupResult;
  mlLookup: (
    query: string,
    year: number | undefined,
    imdbId?: string,
  ) => MlLookupResult;
  calls: {
    feeds: Record<FeedKey, number>;
    cr: [
      string,
      number | undefined,
      RecKind | undefined,
      string[] | undefined,
    ][];
    ml: [string, number | undefined, string | undefined][];
    seeds: LetterboxdSeed[][];
  };
  current: Date;
  run: (overrides?: {
    signal?: AbortSignal;
    lines?: string[];
  }) => Promise<RefreshReport>;
  close: () => void;
}

function makeHarness(): FakeHarness {
  const fixtures: Record<Site, SiteSnapshot | Error> = baseFixtures();
  const feeds: Record<FeedKey, StoredSourceItem[] | Error> = baseFeedItems();
  const calls: FakeHarness["calls"] = {
    feeds: {
      movielens: 0,
      criticker: 0,
      kinopoisk: 0,
      imdb: 0,
      myshows: 0,
      letterboxd: 0,
    },
    cr: [],
    ml: [],
    seeds: [],
  };
  const harness: FakeHarness = {
    recs: new RecsStore(":memory:"),
    state: new StateStore(":memory:"),
    fixtures,
    feeds,
    crLookup: (query) => {
      if (query === "Heat") {
        return {
          found: true,
          psi: 90,
          url: "https://www.criticker.com/film/Heat-1995/",
          kind: "film",
        };
      }
      return { found: false };
    },
    mlLookup: (query) => {
      if (query === "Cool Hand Luke") {
        return {
          found: true,
          item: {
            movieId: "200",
            title: "Cool Hand Luke",
            year: 1967,
            imdb: "tt0061512",
            prediction: 4.5,
            fallback: 4.2,
            blend: 8.7,
            avg: 4.3,
            numRatings: 1000,
            genres: ["Drama"],
            plot: "Luke refuses to conform.",
            posterPath: "/luke.jpg",
            runtime: 127,
          },
        };
      }
      return { found: false };
    },
    calls,
    current: new Date("2026-01-01T10:00:00.000Z"),
    run: async (overrides = {}) => {
      const feedItems = (key: FeedKey): StoredSourceItem[] => {
        const value = harness.feeds[key];
        if (value instanceof Error) throw value;
        return value;
      };
      const fetchers: RecsFetchers = {
        movieLensFeed: async () => {
          calls.feeds.movielens += 1;
          return feedItems("movielens");
        },
        critickerFeed: async () => {
          calls.feeds.criticker += 1;
          return feedItems("criticker");
        },
        kinopoiskFeed: async () => {
          calls.feeds.kinopoisk += 1;
          return feedItems("kinopoisk");
        },
        imdbFeed: async () => {
          calls.feeds.imdb += 1;
          return feedItems("imdb");
        },
        myshowsFeed: async () => {
          calls.feeds.myshows += 1;
          return feedItems("myshows");
        },
        letterboxdFeed: async (seeds) => {
          calls.feeds.letterboxd += 1;
          calls.seeds.push(seeds);
          return feedItems("letterboxd");
        },
        critickerLookup: async (query, year, kind, aliases) => {
          calls.cr.push([query, year, kind, aliases]);
          return harness.crLookup(query, year, kind, aliases);
        },
        movielensLookup: async (query, year, imdbId) => {
          calls.ml.push([query, year, imdbId]);
          return harness.mlLookup(query, year, imdbId);
        },
      };
      const adapters = Object.fromEntries(
        SITES.map((site) => [
          site,
          {
            site,
            read: async () => {
              const fixture = harness.fixtures[site];
              if (fixture instanceof Error) throw fixture;
              return fixture;
            },
          } as unknown as SiteAdapter,
        ]),
      ) as Record<Site, SiteAdapter>;
      return runRecsRefresh({
        session: {} as ChromeSession,
        recs: harness.recs,
        state: harness.state,
        adapters,
        config: CONFIG,
        fetchers,
        now: () => new Date(harness.current.getTime()),
        sleep: async () => {},
        onProgress: overrides.lines
          ? (line) => overrides.lines!.push(line)
          : undefined,
        signal: overrides.signal,
      });
    },
    close: () => {
      harness.recs.close();
      harness.state.close();
    },
  };
  return harness;
}

test("consolidateSnapshot groups IMDb IDs, title/year aliases and incompatible kinds", () => {
  const snap = snapshot("criticker", [
    row({
      site: "criticker",
      nativeKey: "tt0000001",
      rawValue: "10",
      normalized: 10,
      kind: "film",
      title: "A",
      originalTitle: "Alpha",
      year: 2000,
      imdbId: "tt0000001",
    }),
    row({
      site: "criticker",
      nativeKey: "dup",
      rawValue: "9",
      normalized: 9,
      kind: "film",
      title: "A",
      year: 2000,
      imdbId: "0000001",
    }),
    row({
      site: "criticker",
      nativeKey: "/film/Alpha/",
      rawValue: "8",
      normalized: 8,
      kind: "film",
      title: "Alpha",
      year: 2000,
    }),
    row({
      site: "criticker",
      nativeKey: "n1",
      rawValue: "7",
      normalized: 7,
      kind: "film",
      title: "No Id",
      year: 2010,
    }),
    row({
      site: "criticker",
      nativeKey: "n2",
      rawValue: "8",
      normalized: 8,
      kind: "film",
      title: "no id",
      year: 2010,
    }),
    row({
      site: "criticker",
      nativeKey: "t1",
      rawValue: "8",
      normalized: 8,
      kind: "tv",
      title: "Ambig",
      year: 2015,
    }),
    row({
      site: "criticker",
      nativeKey: "f1",
      rawValue: "9",
      normalized: 9,
      kind: "film",
      title: "Ambig",
      year: 2015,
    }),
    row({
      site: "criticker",
      nativeKey: "tt0000002",
      rawValue: "4.5",
      normalized: 9,
      kind: "unknown",
      title: "Kindless",
      imdbId: "tt0000002",
      siteRef: { slug: "kindless" },
    }),
    row({
      site: "criticker",
      nativeKey: "no-year-a",
      rawValue: "6",
      normalized: 6,
      kind: "film",
      title: "No Year",
    }),
    row({
      site: "criticker",
      nativeKey: "no-year-b",
      rawValue: "7",
      normalized: 7,
      kind: "film",
      title: "No Year",
      year: 1999,
    }),
  ]);
  const result = consolidateSnapshot(snap);
  assert.equal(result.titles.length, 7);
  assert.equal(result.ratings.length, 7);
  const alpha = result.titles.find((title) => title.id === "tt0000001");
  assert.deepEqual(alpha, {
    id: "tt0000001",
    imdbId: "tt0000001",
    kind: "film",
    title: "A",
    originalTitle: "Alpha",
    year: 2000,
  });
  // First row wins for duplicate ratings on the same title.
  assert.equal(
    result.ratings.find((rating) => rating.titleId === "tt0000001")?.rawValue,
    "10",
  );

  const noId = result.titles.find((title) => title.title === "No Id");
  assert.ok(noId);
  assert.equal(noId.kind, "film");
  assert.equal(noId.year, 2010);
  assert.equal(noId.imdbId, undefined);
  assert.equal(
    result.ratings.find((rating) => rating.titleId === noId.id)?.siteKey,
    "n1",
  );
  assert.equal(
    result.ratings.find((rating) => rating.titleId === noId.id)?.rawValue,
    "7",
  );

  const ambig = result.titles.filter((title) => title.title === "Ambig");
  assert.equal(ambig.length, 2);
  assert.deepEqual(ambig.map((title) => title.kind).sort(), ["film", "tv"]);
  assert.notEqual(ambig[0]!.id, ambig[1]!.id);

  const kindless = result.titles.find((title) => title.id === "tt0000002");
  assert.deepEqual(kindless, {
    id: "tt0000002",
    imdbId: "tt0000002",
    kind: "unknown",
    title: "Kindless",
  });
  const kindlessRating = result.ratings.find(
    (rating) => rating.titleId === "tt0000002",
  );
  assert.equal(kindlessRating?.rawValue, "4.5");
  assert.deepEqual(kindlessRating?.siteRef, { slug: "kindless" });

  // A missing year and a concrete year stay separate unless an alias matches exactly.
  assert.equal(
    result.titles.filter((title) => title.title === "No Year").length,
    2,
  );
});

test("runRecsRefresh refreshes ratings and feeds, enriches via cached lookups, excludes rated titles and recomputes picks", async () => {
  const harness = makeHarness();
  try {
    const lines: string[] = [];
    const report = await harness.run({ lines });
    assert.equal(report.ok, true);
    assert.deepEqual(report.failedTasks, []);
    assert.equal(report.finishedAt, "2026-01-01T10:00:00.000Z");
    assert.equal(report.candidates, 7);
    assert.equal(report.excludedRated, 2);
    assert.equal(report.recommendations, 5);
    assert.equal(report.tasks.length, 14);
    assert.equal(
      report.tasks.every((task) => task.ok),
      true,
    );
    assert.ok(lines.some((line) => line.includes("Saved 5 recommendation(s)")));

    // Ratings: one rating per title/site, consolidated by IMDb ID.
    const profile = harness.recs.getProfile();
    assert.equal(profile.totalTitles, 3);
    assert.equal(profile.totalRatings, 7);
    assert.deepEqual(profile.kindCounts, { film: 2, tv: 1, unknown: 0 });
    assert.deepEqual(
      harness.recs
        .getTitleDetail("tt0068646")
        ?.ratings.map((entry) => `${entry.site}:${entry.normalized}`),
      ["criticker:10", "kinopoisk:9", "movielens:10"],
    );
    assert.deepEqual(
      harness.recs
        .getTitleDetail("tt0111161")
        ?.ratings.map((entry) => `${entry.site}:${entry.normalized}`),
      ["imdb:10", "letterboxd:10", "movielens:10"],
    );

    // The Letterboxd feed received the 5-star favorite seed from the ratings table.
    assert.equal(harness.calls.feeds.letterboxd, 1);
    assert.equal(harness.calls.seeds[0]?.length, 1);
    assert.deepEqual(harness.calls.seeds[0]?.[0], {
      titleId: "tt0111161",
      title: "The Shawshank Redemption",
      year: 1994,
      normalized: 10,
      slug: "the-shawshank-redemption",
    });

    // Feeds were stored per site.
    assert.equal(harness.recs.listSourceItems("movielens").length, 3);
    assert.equal(harness.recs.listSourceItems("kinopoisk").length, 3);
    assert.equal(harness.recs.listSourceItems("letterboxd").length, 3);

    // Lookups: bounded, one CR fetch hit (Heat) and one MovieLens hit (Cool Hand Luke).
    assert.equal(report.lookups.criticker.targets, 4);
    assert.equal(report.lookups.criticker.fetched, 4);
    assert.equal(report.lookups.criticker.cached, 0);
    assert.equal(report.lookups.criticker.hits, 1);
    assert.equal(report.lookups.criticker.error, undefined);
    const heatLookupCall = harness.calls.cr.find(([query]) => query === "Heat");
    assert.ok(heatLookupCall?.[3]?.includes("Heat"));
    assert.equal(report.lookups.movielens.targets, 1);
    assert.equal(report.lookups.movielens.fetched, 1);
    assert.equal(report.lookups.movielens.hits, 1);
    assert.deepEqual(
      harness.calls.ml.map(([query]) => query),
      ["Cool Hand Luke"],
    );

    const page = harness.recs.queryRecommendations({ limit: 100 });
    assert.equal(page.total, 5);
    const byTitle = new Map(page.items.map((item) => [item.title.title, item]));
    assert.equal(byTitle.has("The Shawshank Redemption"), false);
    assert.equal(byTitle.has("Rated Show"), false);
    assert.deepEqual([...byTitle.keys()].sort(), [
      "Cool Hand Luke",
      "Goodfellas",
      "Heat",
      "Some Show",
      "Невский",
    ]);

    const goodfellas = byTitle.get("Goodfellas")!;
    assert.equal(goodfellas.title.id, "tt0099685");
    assert.equal(goodfellas.title.year, 1990);
    assert.equal(goodfellas.title.kind, "film");
    assert.deepEqual(goodfellas.title.genres, ["Crime", "Drama"]);
    assert.equal(
      goodfellas.title.posterUrl,
      "https://image.tmdb.org/t/p/w342/goodfellas.jpg",
    );
    assert.equal(goodfellas.title.runtime, 146);
    assert.deepEqual(Object.keys(goodfellas.signals).sort(), [
      "cr",
      "kp",
      "lb",
      "ml",
    ]);
    assert.equal(goodfellas.signals.ml?.blend, 9.5);
    assert.equal(goodfellas.signals.kp?.rank, 2);
    assert.equal(goodfellas.signals.cr?.psi, 100);
    assert.equal(goodfellas.signals.lb?.score, 1.5);
    assert.equal(goodfellas.sourceCount, 4);

    const heat = byTitle.get("Heat")!;
    assert.equal(heat.title.id, "tt0113277");
    assert.deepEqual(Object.keys(heat.signals).sort(), [
      "cr",
      "imdb",
      "lb",
      "ml",
    ]);
    assert.equal(heat.signals.cr?.psi, 90);
    assert.equal(heat.signals.imdb?.rank, 1);
    assert.equal(heat.signals.imdb?.rating, 8.3);
    assert.equal(heat.signals.lb?.score, 0.8);

    const luke = byTitle.get("Cool Hand Luke")!;
    assert.equal(luke.title.id, "tt0061512");
    assert.equal(luke.title.imdbId, "tt0061512");
    assert.deepEqual(Object.keys(luke.signals).sort(), ["cr", "ml"]);
    assert.equal(luke.signals.ml?.blend, 8.7);
    assert.equal(
      luke.title.posterUrl,
      "https://image.tmdb.org/t/p/w342/luke.jpg",
    );
    assert.equal(luke.sourceCount, 2);

    const someShow = byTitle.get("Some Show")!;
    assert.equal(someShow.title.kind, "tv");
    assert.deepEqual(Object.keys(someShow.signals), ["ms"]);
    assert.equal(someShow.title.id.startsWith("local:tv:2020:"), true);
    assert.equal(someShow.signals.ms?.percent, 95);

    assert.equal(byTitle.get("Невский")?.title.kind, "tv");

    // Every task is recorded with success timestamps and counts.
    const statuses = new Map(
      harness.recs.listSourceStatuses().map((status) => [status.task, status]),
    );
    assert.equal(statuses.size, 14);
    assert.equal(statuses.get("ratings:movielens")?.itemCount, 2);
    assert.equal(statuses.get("ratings:criticker")?.itemCount, 1);
    assert.equal(statuses.get("source:letterboxd")?.itemCount, 3);
    assert.equal(statuses.get("lookup:criticker")?.itemCount, 1);
    assert.equal(statuses.get("lookup:movielens")?.itemCount, 1);
    assert.equal(
      statuses.get("ratings:imdb")?.lastSuccessAt,
      "2026-01-01T10:00:00.000Z",
    );
    assert.equal(
      harness.recs.getMetaData().lastRefreshAt,
      "2026-01-01T10:00:00.000Z",
    );

    // Second identical refresh: histories stay put and lookup caches satisfy every target.
    harness.current = new Date("2026-01-01T12:00:00.000Z");
    const second = await harness.run();
    assert.equal(second.ok, true);
    assert.equal(second.recommendations, 5);
    assert.equal(second.lookups.criticker.cached, 4);
    assert.equal(second.lookups.criticker.fetched, 0);
    assert.equal(second.lookups.criticker.hits, 1);
    assert.equal(second.lookups.movielens.cached, 1);
    assert.equal(second.lookups.movielens.fetched, 0);
    assert.equal(second.lookups.movielens.hits, 1);
    // 4 CR targets from run one read from cache; no new fetch calls.
    assert.equal(harness.calls.cr.length, 4);
    assert.equal(harness.calls.ml.length, 1);
    assert.equal(harness.recs.getProfile().totalRatings, 7);
    assert.equal(
      harness.recs.getMetaData().lastRefreshAt,
      "2026-01-01T12:00:00.000Z",
    );
  } finally {
    harness.close();
  }
});

test("runRecsRefresh uses expanded default lookup budgets for larger feeds", async () => {
  const harness = makeHarness();
  try {
    harness.feeds.movielens = [
      ...(harness.feeds.movielens as StoredSourceItem[]),
      ...Array.from({ length: 50 }, (_, index) =>
        stored(
          "movielens",
          `extra-${index}`,
          mlItem({
            movieId: `extra-${index}`,
            title: `Extra Film ${index}`,
            year: 2025,
            imdb: `tt${3000000 + index}`,
            blend: 8.5,
          }),
        ),
      ),
    ];
    harness.feeds.criticker = [
      ...(harness.feeds.criticker as StoredSourceItem[]),
      ...Array.from({ length: 40 }, (_, index) =>
        stored("criticker", `cr-extra-${index}`, {
          title: `Criticker Only ${index}`,
          year: 2025,
          kind: "film",
          psi: 80,
          url: `https://www.criticker.com/film/Criticker-Only-${index}/`,
        } satisfies CrFeedItem),
      ),
    ];
    const report = await harness.run();
    assert.equal(report.lookups.criticker.fetched > 40, true);
    assert.equal(report.lookups.movielens.fetched > 30, true);
  } finally {
    harness.close();
  }
});

test("runRecsRefresh keeps last-good data and records failures when some tasks fail", async () => {
  const harness = makeHarness();
  try {
    const first = await harness.run();
    assert.equal(first.ok, true);
    const baselineStatuses = new Map(
      harness.recs.listSourceStatuses().map((status) => [status.task, status]),
    );
    const baselineHistory = harness.recs.getTitleDetail("tt0111161")?.ratings;

    const lines: string[] = [];
    harness.fixtures.imdb = new Error("IMDb session expired");
    harness.feeds.kinopoisk = new Error("Kinopoisk layout changed");
    harness.feeds.movielens = [
      ...(harness.feeds.movielens as StoredSourceItem[]),
      stored(
        "movielens",
        "new-movie",
        mlItem({
          movieId: "new-movie",
          title: "New Movie",
          year: 2025,
          imdb: "tt2000000",
          blend: 9.2,
          plot: "Fresh pick.",
          posterPath: "/new.jpg",
          runtime: 100,
        }),
      ),
    ];
    harness.feeds.criticker = [
      ...(harness.feeds.criticker as StoredSourceItem[]),
      stored("criticker", "cr-fresh", {
        title: "Fresh Lookup Film",
        year: 2025,
        kind: "film",
        psi: 100,
        url: "https://www.criticker.com/film/Fresh-Lookup-Film/",
      } satisfies CrFeedItem),
    ];
    const previousMlLookup = harness.mlLookup;
    harness.mlLookup = (query, year, imdbId) => {
      if (query === "Fresh Lookup Film")
        throw new Error("MovieLens search failed");
      return previousMlLookup(query, year, imdbId);
    };
    harness.current = new Date("2026-01-02T08:30:00.000Z");
    const report = await harness.run({ lines });

    assert.equal(report.ok, false);
    assert.deepEqual(report.failedTasks.map((task) => task.task).sort(), [
      "lookup:movielens",
      "ratings:imdb",
      "source:kinopoisk",
    ]);
    assert.equal(report.tasks.length, 14);
    const failed = new Map(report.failedTasks.map((task) => [task.task, task]));
    assert.equal(failed.get("ratings:imdb")?.error, "IMDb session expired");
    assert.equal(failed.get("ratings:imdb")?.itemCount, 1);
    assert.equal(
      failed.get("source:kinopoisk")?.error,
      "Kinopoisk layout changed",
    );
    assert.equal(failed.get("source:kinopoisk")?.itemCount, 3);
    assert.equal(
      failed.get("lookup:movielens")?.error,
      "MovieLens search failed",
    );
    assert.equal(failed.get("lookup:movielens")?.itemCount, 1);
    assert.ok(lines.some((line) => line.includes("3 task(s) failed")));

    // Failed ratings keep the old IMDb rows; successful sites still update.
    assert.equal(harness.fixtures.imdb instanceof Error, true);
    const ratings = harness.recs.getTitleDetail("tt0111161")?.ratings ?? [];
    assert.deepEqual(
      ratings.map(
        (entry) => `${entry.site}:${entry.rawValue}:${entry.normalized}`,
      ),
      baselineHistory?.map(
        (entry) => `${entry.site}:${entry.rawValue}:${entry.normalized}`,
      ),
    );
    assert.deepEqual(
      ratings.map((entry) => entry.site),
      ["imdb", "letterboxd", "movielens"],
    );
    // The failed site keeps its last observation time; successful sites were re-observed.
    assert.equal(
      ratings.find((entry) => entry.site === "imdb")?.observedAt,
      "2026-01-01T10:00:00.000Z",
    );
    assert.equal(
      ratings.find((entry) => entry.site === "letterboxd")?.observedAt,
      "2026-01-02T08:30:00.000Z",
    );
    assert.equal(
      ratings.find((entry) => entry.site === "movielens")?.observedAt,
      "2026-01-02T08:30:00.000Z",
    );

    // Failed feed keeps old Kinopoisk source items and they still contribute candidates.
    const kpItems = harness.recs.listSourceItems("kinopoisk");
    assert.equal(kpItems.length, 3);
    assert.equal(
      kpItems.some((item) => item.title === "Невский"),
      true,
    );

    // Successful feeds replaced their stored items.
    assert.equal(harness.recs.listSourceItems("movielens").length, 4);
    assert.equal(harness.recs.listSourceItems("criticker").length, 3);

    // The failed lookup target still contributes its Criticker signal; other lookups stay cached.
    assert.equal(report.lookups.criticker.fetched, 1);
    assert.equal(report.lookups.criticker.cached, 4);
    assert.equal(report.lookups.movielens.targets, 2);
    assert.equal(report.lookups.movielens.cached, 1);
    assert.equal(report.lookups.movielens.fetched, 0);

    const page = harness.recs.queryRecommendations({ limit: 100 });
    // Fresh Lookup Film only has Criticker PSI (its MovieLens lookup failed), so it is not eligible.
    assert.equal(page.total, 6);
    const byTitle = new Map(page.items.map((item) => [item.title.title, item]));
    assert.ok(byTitle.has("New Movie"));
    assert.ok(byTitle.has("Невский"));
    assert.equal(byTitle.has("Fresh Lookup Film"), false);
    assert.equal(byTitle.has("The Shawshank Redemption"), false);
    assert.equal(byTitle.has("Rated Show"), false);
    const newMovie = byTitle.get("New Movie")!;
    assert.equal(newMovie.title.id, "tt2000000");
    assert.deepEqual(Object.keys(newMovie.signals), ["ml"]);

    // Failed tasks keep their previous success timestamp; successes update.
    const statuses = new Map(
      harness.recs.listSourceStatuses().map((status) => [status.task, status]),
    );
    assert.equal(statuses.get("ratings:imdb")?.ok, false);
    assert.equal(
      statuses.get("ratings:imdb")?.lastSuccessAt,
      baselineStatuses.get("ratings:imdb")?.lastSuccessAt,
    );
    assert.equal(
      statuses.get("ratings:imdb")?.lastAttemptAt,
      "2026-01-02T08:30:00.000Z",
    );
    assert.equal(statuses.get("source:kinopoisk")?.ok, false);
    assert.equal(
      statuses.get("source:kinopoisk")?.lastSuccessAt,
      baselineStatuses.get("source:kinopoisk")?.lastSuccessAt,
    );
    assert.equal(statuses.get("source:kinopoisk")?.itemCount, 3);
    assert.equal(statuses.get("lookup:movielens")?.ok, false);
    assert.equal(
      statuses.get("lookup:movielens")?.lastSuccessAt,
      baselineStatuses.get("lookup:movielens")?.lastSuccessAt,
    );
    assert.equal(statuses.get("source:movielens")?.ok, true);
    assert.equal(statuses.get("source:movielens")?.itemCount, 4);
    assert.equal(statuses.get("lookup:criticker")?.ok, true);
    assert.equal(
      harness.recs.getMetaData().lastRefreshAt,
      "2026-01-02T08:30:00.000Z",
    );
  } finally {
    harness.close();
  }
});

test("runRecsRefresh surfaces failures without data", async () => {
  const harness = makeHarness();
  try {
    for (const site of SITES)
      harness.fixtures[site] = new Error(`${site} down`);
    for (const key of Object.keys(
      harness.feeds,
    ) as (keyof typeof harness.feeds)[]) {
      harness.feeds[key] = new Error(`${key} feed down`);
    }
    const report = await harness.run();
    assert.equal(report.ok, false);
    assert.equal(report.candidates, 0);
    assert.equal(report.recommendations, 0);
    assert.equal(report.excludedRated, 0);
    assert.equal(report.tasks.length, 14);
    assert.equal(report.failedTasks.length, 12); // lookups have no targets and succeed vacuously
    assert.equal(report.lookups.criticker.targets, 0);
    assert.equal(report.lookups.movielens.targets, 0);
    for (const failed of report.failedTasks) {
      assert.equal(failed.ok, false);
      assert.ok(failed.error && failed.error.length > 0, failed.task);
      assert.equal(failed.itemCount, 0, failed.task);
    }
    const statuses = harness.recs.listSourceStatuses();
    assert.equal(statuses.length, 14);
    for (const status of statuses) {
      if (status.task.startsWith("lookup:")) {
        assert.equal(status.ok, true);
        assert.equal(status.error, undefined);
      } else {
        assert.equal(status.ok, false);
        assert.equal(status.lastSuccessAt, undefined);
        assert.ok(status.error);
      }
    }
    assert.equal(harness.recs.listSourceItems().length, 0);
    assert.equal(harness.recs.queryRecommendations().total, 0);
    const meta = harness.recs.getMetaData();
    assert.equal(meta.lastRefreshAt, "2026-01-01T10:00:00.000Z");
    assert.equal(meta.totalRecommendations, 0);
  } finally {
    harness.close();
  }
});

test("runRecsRefresh stops before reading anything when the signal is already aborted", async () => {
  const harness = makeHarness();
  try {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () => harness.run({ signal: controller.signal }),
      InterruptedError,
    );
    assert.equal(harness.calls.feeds.movielens, 0);
    assert.equal(harness.recs.listSourceStatuses().length, 0);
  } finally {
    harness.close();
  }
});
