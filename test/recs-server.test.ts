import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { RecsStore } from "../src/recs/db.ts";
import {
  isLoopbackHost,
  startRecsServer,
  type RecsServerHandle,
} from "../src/recs/server.ts";
import type {
  RecommendationRecord,
  RecKind,
  RecSignals,
} from "../src/recs/types.ts";

function ml(title: string): NonNullable<RecSignals["ml"]> {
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

function record(input: {
  id: string;
  title: string;
  year?: number;
  kind?: RecKind;
  genres: string[];
  signals: RecSignals;
  score: number;
  rankScore: number;
  quality?: number;
  sourceCount: number;
  plot?: string;
}): RecommendationRecord {
  return {
    title: {
      id: input.id,
      imdbId: input.id.startsWith("tt") ? input.id : undefined,
      title: input.title,
      year: input.year,
      kind: input.kind ?? "film",
      genres: input.genres,
      plot: input.plot ?? `Plot for ${input.title}`,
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

let store: RecsStore;
let handle: RecsServerHandle;

function seed(): void {
  store.replaceRecommendations(
    [
      record({
        id: "tt0000001",
        title: "The Matrix",
        year: 1999,
        genres: ["Science Fiction", "Action"],
        signals: {
          ml: { ...ml("The Matrix"), avg: 4.5, numRatings: 5000 },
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
      record({
        id: "tt0000002",
        title: "Heat",
        year: 1995,
        genres: ["Crime", "Drama"],
        signals: {
          ml: { ...ml("Heat"), avg: 4.0, numRatings: 800 },
          kp: {
            rank: 1,
            kpId: "1",
            title: "Heat",
            rating: 8.3,
            countries: ["США"],
          },
          lb: { slug: "heat", title: "Heat", score: 1, hits: [] },
        },
        score: 9.1,
        rankScore: 9.3,
        quality: 8.3,
        sourceCount: 3,
      }),
      record({
        id: "tt0000003",
        title: "Planet Earth",
        year: 2006,
        kind: "tv",
        genres: ["Documentary"],
        signals: { ml: ml("Planet Earth"), cr: { psi: 95 } },
        score: 8.2,
        rankScore: 8.5,
        sourceCount: 2,
      }),
      record({
        id: "local:film:2020:abc",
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
        quality: 7,
        sourceCount: 1,
      }),
    ],
    "2026-01-01T00:00:00.000Z",
  );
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
    ],
    "2026-01-01T00:00:00.000Z",
  );
  store.setSourceStatus({
    task: "ratings:imdb",
    ok: true,
    lastAttemptAt: "2026-01-01T00:00:00.000Z",
    lastSuccessAt: "2026-01-01T00:00:00.000Z",
    itemCount: 2,
  });
  store.setMetaValue("last_refresh_at", "2026-01-01T00:00:00.000Z");
}

test.before(async () => {
  store = new RecsStore(":memory:");
  seed();
  handle = await startRecsServer({ store, port: 0 });
});

test.after(async () => {
  await handle.close();
  store.close();
});

async function get(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${handle.url.replace(/\/$/, "")}${path}`, init);
}

test("server binds loopback, exposes health/meta/profile", async () => {
  const address = handle.server.address() as AddressInfo;
  assert.equal(address.address, "127.0.0.1");
  assert.equal(handle.port, address.port);
  assert.equal(handle.url, `http://127.0.0.1:${address.port}/`);

  const health = await get("/api/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });

  const metaRes = await get("/api/meta");
  assert.equal(metaRes.status, 200);
  assert.match(metaRes.headers.get("content-type") ?? "", /^application\/json/);
  assert.equal(metaRes.headers.get("cache-control"), "no-store");
  const meta = (await metaRes.json()) as Record<string, unknown>;
  assert.equal(meta.totalRecommendations, 4);
  assert.deepEqual(meta.kinds, { film: 3, tv: 1 });
  assert.equal(meta.lastRefreshAt, "2026-01-01T00:00:00.000Z");
  assert.equal(meta.totalTitles, 2);
  assert.equal(meta.totalRatings, 3);
  assert.equal((meta.sources as unknown[]).length, 6);
  assert.equal((meta.sourceStatuses as unknown[]).length, 1);
  assert.deepEqual(meta.decades, [
    { decade: 2020, count: 1 },
    { decade: 2000, count: 1 },
    { decade: 1990, count: 2 },
  ]);
  assert.deepEqual(meta.countries, [
    { name: "Россия", count: 1 },
    { name: "США", count: 1 },
  ]);

  const profileRes = await get("/api/profile");
  assert.equal(profileRes.status, 200);
  const profile = (await profileRes.json()) as Record<string, unknown>;
  assert.equal(profile.totalTitles, 2);
  assert.equal(profile.totalRatings, 3);
  assert.deepEqual(profile.siteCounts, [
    { site: "imdb", count: 2, average: 9.5 },
    { site: "letterboxd", count: 1, average: 10 },
  ]);
  assert.deepEqual(profile.kindCounts, { film: 2, tv: 0, unknown: 0 });
});

test("GET /api/recommendations applies query filters, sorts and pagination", async () => {
  const defaults = await get("/api/recommendations");
  assert.equal(defaults.status, 200);
  const defaultBody = (await defaults.json()) as {
    total: number;
    limit: number;
    offset: number;
    items: { title: { id: string } }[];
  };
  assert.equal(defaultBody.total, 4);
  assert.equal(defaultBody.limit, 50);
  assert.equal(defaultBody.offset, 0);
  const firstItem = defaultBody.items[0] as {
    title: { justwatchUrl?: string };
  };
  assert.equal(
    firstItem.title.justwatchUrl,
    "https://www.justwatch.com/us/search?q=The%20Matrix%20(1999)",
  );
  assert.deepEqual(
    defaultBody.items.map((item) => item.title.id),
    ["tt0000001", "tt0000002", "tt0000003", "local:film:2020:abc"],
  );

  async function ids(query: string): Promise<string[]> {
    const res = await get(`/api/recommendations?${query}`);
    assert.equal(res.status, 200, query);
    const body = (await res.json()) as { items: { title: { id: string } }[] };
    return body.items.map((item) => item.title.id);
  }

  assert.deepEqual(await ids("q=matrix"), ["tt0000001"]);
  assert.deepEqual(await ids("q=100%25"), ["local:film:2020:abc"]);
  assert.deepEqual(await ids("type=tv"), ["tt0000003"]);
  assert.deepEqual(await ids("type=film"), [
    "tt0000001",
    "tt0000002",
    "local:film:2020:abc",
  ]);
  assert.deepEqual(await ids("after=1999&before=2007"), ["tt0000003"]);
  assert.deepEqual(await ids("after=1999"), [
    "tt0000003",
    "local:film:2020:abc",
  ]);
  assert.deepEqual(await ids("genre=crime"), ["tt0000002"]);
  assert.deepEqual(await ids("genre=SCIENCE%20FICTION"), ["tt0000001"]);
  assert.deepEqual(await ids("source=imdb"), ["tt0000001"]);
  assert.deepEqual(await ids("sources=imdb,kinopoisk&sourceMode=any"), [
    "tt0000001",
    "tt0000002",
    "local:film:2020:abc",
  ]);
  assert.deepEqual(
    await ids("source=movielens&source=kinopoisk&sourceMode=all"),
    ["tt0000002"],
  );
  assert.deepEqual(await ids("minSources=2"), [
    "tt0000001",
    "tt0000002",
    "tt0000003",
  ]);
  assert.deepEqual(await ids("minSources=3"), ["tt0000001", "tt0000002"]);
  assert.deepEqual(await ids("minScore=8.2&maxScore=9.3"), [
    "tt0000002",
    "tt0000003",
  ]);
  assert.deepEqual(await ids("minScore=9.2"), ["tt0000001"]);
  assert.deepEqual(await ids("maxScore=8.9"), [
    "tt0000003",
    "local:film:2020:abc",
  ]);
  assert.deepEqual(await ids("sort=year_asc"), [
    "tt0000002",
    "tt0000001",
    "tt0000003",
    "local:film:2020:abc",
  ]);
  assert.deepEqual(await ids("sort=title"), [
    "local:film:2020:abc",
    "tt0000002",
    "tt0000003",
    "tt0000001",
  ]);
  assert.deepEqual(await ids("sort=community"), [
    "tt0000001",
    "tt0000002",
    "local:film:2020:abc",
    "tt0000003",
  ]);
  assert.deepEqual(await ids("sort=sources"), [
    "tt0000001",
    "tt0000002",
    "tt0000003",
    "local:film:2020:abc",
  ]);
  assert.deepEqual(await ids("sort=year_desc"), [
    "local:film:2020:abc",
    "tt0000003",
    "tt0000001",
    "tt0000002",
  ]);
  assert.deepEqual(await ids("limit=2&offset=1"), ["tt0000002", "tt0000003"]);
  assert.deepEqual(await ids("limit=2&offset=99"), []);

  // Multi-genre, exclusions, countries, year/decade, rating and vote filters.
  assert.deepEqual(await ids("genres=crime,drama&genreMode=all"), [
    "tt0000002",
  ]);
  assert.deepEqual(await ids("genres=science%20fiction,action&genreMode=any"), [
    "tt0000001",
  ]);
  assert.deepEqual(
    await ids("genres=science%20fiction&genres=action&genreMode=all"),
    ["tt0000001"],
  );
  assert.deepEqual(await ids("excludeGenres=action"), [
    "tt0000002",
    "tt0000003",
    "local:film:2020:abc",
  ]);
  assert.deepEqual(await ids(`countries=${encodeURIComponent("США")}`), [
    "tt0000002",
  ]);
  assert.deepEqual(await ids(`countries=${encodeURIComponent("США,Россия")}`), [
    "tt0000002",
    "local:film:2020:abc",
  ]);
  assert.deepEqual(await ids(`excludeCountries=${encodeURIComponent("США")}`), [
    "tt0000001",
    "tt0000003",
    "local:film:2020:abc",
  ]);
  assert.deepEqual(await ids("decade=1990"), ["tt0000001", "tt0000002"]);
  assert.deepEqual(await ids("year=2006"), ["tt0000003"]);
  assert.deepEqual(await ids("yearFrom=1995&yearTo=1999"), [
    "tt0000001",
    "tt0000002",
  ]);
  assert.deepEqual(await ids("minImdbRating=8.5"), ["tt0000001"]);
  assert.deepEqual(await ids("minKpRating=8"), ["tt0000002"]);
  assert.deepEqual(await ids("maxKpRating=7"), ["local:film:2020:abc"]);
  assert.deepEqual(await ids("minCritickerPsi=98"), ["tt0000001"]);
  assert.deepEqual(await ids("maxCritickerPsi=99"), ["tt0000003"]);
  assert.deepEqual(await ids("minMlAvg=4.2"), ["tt0000001"]);
  assert.deepEqual(await ids("minQuality=8.4"), ["tt0000001"]);
  assert.deepEqual(await ids("minVotes=1000000"), ["tt0000001"]);
  assert.deepEqual(await ids("minVotes=5000&votesSource=movielens"), [
    "tt0000001",
  ]);
  assert.deepEqual(
    await ids(
      `countries=${encodeURIComponent("США")}&genres=Drama&decade=1990&type=film`,
    ),
    ["tt0000002"],
  );

  const clamped = await get("/api/recommendations?limit=500");
  assert.equal(clamped.status, 200);
  const clampedBody = (await clamped.json()) as {
    limit: number;
    total: number;
  };
  assert.equal(clampedBody.limit, 100);
  assert.equal(clampedBody.total, 4);
});

test("GET /api/recommendations rejects invalid query parameters with 400 JSON", async () => {
  const cases: [string, RegExp][] = [
    ["type=series", /type/],
    ["sort=bogus", /sort/],
    ["after=abc", /after/],
    ["after=1700", /after/],
    ["before=9999", /before/],
    ["limit=0", /limit/],
    ["limit=abc", /limit/],
    ["offset=-1", /offset/],
    ["minSources=7", /minSources/],
    ["minSources=-1", /minSources/],
    ["minScore=11", /minScore/],
    ["minScore=abc", /minScore/],
    ["maxScore=-1", /maxScore/],
    ["minScore=9&maxScore=5", /minScore must not exceed maxScore/],
    ["source=bogus", /Unknown source/],
    ["sourceMode=both", /sourceMode/],
    [`q=${"a".repeat(201)}`, /q must be at most/],
    ["year=abc", /year/],
    ["year=1700", /year/],
    ["yearFrom=1700", /yearFrom/],
    ["yearTo=abc", /yearTo/],
    ["yearFrom=2000&yearTo=1990", /yearFrom must not exceed yearTo/],
    ["decade=1995", /decade must be a multiple of 10/],
    ["decade=1700", /decade/],
    ["genreMode=both", /genreMode/],
    [`excludeGenres=${"a".repeat(61)}`, /excludeGenres/],
    [`countries=${"a".repeat(81)}`, /countries/],
    [`excludeCountries=${"a".repeat(81)}`, /excludeCountries/],
    ["minImdbRating=11", /minImdbRating/],
    ["minImdbRating=abc", /minImdbRating/],
    [
      "minImdbRating=9&maxImdbRating=5",
      /minImdbRating must not exceed maxImdbRating/,
    ],
    ["maxKpRating=11", /maxKpRating/],
    ["minCritickerPsi=101", /minCritickerPsi/],
    ["maxCritickerPsi=-1", /maxCritickerPsi/],
    ["minMlAvg=6", /minMlAvg/],
    ["maxMlAvg=abc", /maxMlAvg/],
    ["minMsPercent=101", /minMsPercent/],
    ["maxMsPercent=-1", /maxMsPercent/],
    ["minQuality=11", /minQuality/],
    ["minQuality=9&maxQuality=5", /minQuality must not exceed maxQuality/],
    ["minVotes=abc", /minVotes/],
    ["minVotes=-1", /minVotes/],
    ["votesSource=letterboxd", /votesSource/],
  ];
  for (const [query, pattern] of cases) {
    const res = await get(`/api/recommendations?${query}`);
    assert.equal(res.status, 400, query);
    const body = (await res.json()) as { error?: unknown };
    assert.equal(typeof body.error, "string", query);
    assert.match(body.error as string, pattern, query);
  }
});

test("GET /api/titles/:id returns detail, 404 for unknown and 400 for malformed ids", async () => {
  const matrixRes = await get("/api/titles/tt0000001");
  assert.equal(matrixRes.status, 200);
  const matrix = (await matrixRes.json()) as {
    title: { id: string; title: string; year: number; justwatchUrl?: string };
    ratings: { site: string; normalized: number }[];
    recommendation: { score: number; title: { id: string } };
  };
  assert.equal(matrix.title.id, "tt0000001");
  assert.equal(matrix.title.title, "The Matrix");
  assert.equal(matrix.title.year, 1999);
  assert.equal(
    matrix.title.justwatchUrl,
    "https://www.justwatch.com/us/search?q=The%20Matrix%20(1999)",
  );
  assert.deepEqual(
    matrix.ratings.map((entry) => `${entry.site}:${entry.normalized}`),
    ["imdb:10", "letterboxd:10"],
  );
  assert.equal(matrix.recommendation.score, 9.4);

  const heatRes = await get("/api/titles/tt0000002");
  assert.equal(heatRes.status, 200);
  const heat = (await heatRes.json()) as { title: { countries?: string[] } };
  assert.deepEqual(heat.title.countries, ["США"]);

  const localRes = await get(
    `/api/titles/${encodeURIComponent("local:film:2020:abc")}`,
  );
  assert.equal(localRes.status, 200);
  const local = (await localRes.json()) as {
    title: { id: string };
    recommendation: { title: { id: string } };
  };
  assert.equal(local.title.id, "local:film:2020:abc");
  assert.equal(local.recommendation.title.id, "local:film:2020:abc");

  const missing = await get("/api/titles/tt9999999");
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Title not found" });

  const emptyId = await get("/api/titles/");
  assert.equal(emptyId.status, 404);

  const malformed = await get("/api/titles/%E0%A4%A");
  assert.equal(malformed.status, 400);
  assert.equal(
    typeof ((await malformed.json()) as { error?: unknown }).error,
    "string",
  );

  const unknownApi = await get("/api/unknown");
  assert.equal(unknownApi.status, 404);
  assert.deepEqual(await unknownApi.json(), { error: "Not found" });
});

test("GET /api/config reports local mode with standard security headers", async () => {
  const res = await get("/api/config");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|clerk\./);
  assert.deepEqual(await res.json(), { hosted: false });
});

test("static assets are served with security headers and unknown paths 404", async () => {
  const home = await get("/");
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type") ?? "", /^text\/html/);
  const csp = home.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.match(csp, /img-src 'self' https: data:/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(home.headers.get("x-content-type-options"), "nosniff");
  assert.equal(home.headers.get("referrer-policy"), "no-referrer");
  assert.equal(home.headers.get("x-frame-options"), "DENY");
  const html = await home.text();
  assert.match(html, /Moviesync/);
  assert.match(html, /\/app\.js/);
  assert.match(html, /\/styles\.css/);

  for (const [path, type] of [
    ["/app.js", /^text\/javascript/],
    ["/styles.css", /^text\/css/],
    ["/favicon.svg", /^image\/svg\+xml/],
  ] as [string, RegExp][]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type") ?? "", type);
    assert.ok((await res.text()).length > 100, path);
  }

  for (const path of [
    "/nope",
    "/../package.json",
    "/%2e%2e/package.json",
    "/server.ts",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
  }
});

test("non-GET methods return 405 with Allow", async () => {
  const apiPost = await get("/api/recommendations", { method: "POST" });
  assert.equal(apiPost.status, 405);
  assert.equal(apiPost.headers.get("allow"), "GET");
  assert.deepEqual(await apiPost.json(), { error: "Method not allowed" });

  const rootPost = await get("/", { method: "POST" });
  assert.equal(rootPost.status, 405);
  assert.equal(rootPost.headers.get("allow"), "GET");
  assert.match(await rootPost.text(), /Method not allowed/);
});

test("startRecsServer reports a clear error when the port is already taken", async () => {
  await assert.rejects(
    () => startRecsServer({ store, port: handle.port }),
    /already in use/,
  );
});

test("skip endpoint hides a pick locally, lists skipped titles, and unskip restores it", async () => {
  const origin = `http://127.0.0.1:${handle.port}`;
  const jsonHeaders = { "content-type": "application/json", origin };

  const initialSkipped = await get("/api/skipped");
  assert.equal(initialSkipped.status, 200);
  assert.deepEqual(await initialSkipped.json(), { total: 0, items: [] });

  // Local mutation safety: JSON content type and same-origin checks.
  const noType = await get("/api/titles/tt0000001/skip", { method: "POST" });
  assert.equal(noType.status, 415);
  assert.match(
    ((await noType.json()) as { error: string }).error,
    /Content-Type/,
  );
  const textType = await get("/api/titles/tt0000001/skip", {
    method: "POST",
    headers: { "content-type": "text/plain" },
  });
  assert.equal(textType.status, 415);
  const crossOrigin = await get("/api/titles/tt0000001/skip", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://evil.example",
    },
  });
  assert.equal(crossOrigin.status, 403);
  const crossSite = await get("/api/titles/tt0000001/skip", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "cross-site",
    },
  });
  assert.equal(crossSite.status, 403);
  const wrongMethod = await get("/api/titles/tt0000001/skip");
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "POST, DELETE");

  // Skip Matrix.
  const skippedRes = await get("/api/titles/tt0000001/skip", {
    method: "POST",
    headers: jsonHeaders,
  });
  assert.equal(skippedRes.status, 200);
  const skippedBody = (await skippedRes.json()) as {
    titleId: string;
    skipped: boolean;
    skippedAt: string;
  };
  assert.equal(skippedBody.titleId, "tt0000001");
  assert.equal(skippedBody.skipped, true);
  assert.ok(!Number.isNaN(Date.parse(skippedBody.skippedAt)));

  // Hidden from recommendations under every filter/search and from meta counts.
  const remaining = (await (await get("/api/recommendations")).json()) as {
    total: number;
    items: { title: { id: string } }[];
  };
  assert.equal(remaining.total, 3);
  assert.deepEqual(
    remaining.items.map((item) => item.title.id),
    ["tt0000002", "tt0000003", "local:film:2020:abc"],
  );
  const filtered = (await (
    await get("/api/recommendations?q=matrix")
  ).json()) as { total: number };
  assert.equal(filtered.total, 0);
  const metaAfterSkip = (await (await get("/api/meta")).json()) as {
    totalRecommendations: number;
    skippedCount: number;
    kinds: { film: number; tv: number };
    sources: { site: string; count: number }[];
    genres: { name: string; count: number }[];
  };
  assert.equal(metaAfterSkip.totalRecommendations, 3);
  assert.equal(metaAfterSkip.skippedCount, 1);
  assert.deepEqual(metaAfterSkip.kinds, { film: 2, tv: 1 });
  assert.equal(
    metaAfterSkip.sources.find((source) => source.site === "imdb")?.count,
    0,
  );
  assert.equal(
    metaAfterSkip.genres.some((genre) => genre.name === "Action"),
    false,
  );

  // Detail flag and skipped list.
  const skippedDetail = (await (await get("/api/titles/tt0000001")).json()) as {
    skipped: boolean;
    recommendation?: unknown;
  };
  assert.equal(skippedDetail.skipped, true);
  assert.ok(skippedDetail.recommendation);
  const skippedList = (await (await get("/api/skipped")).json()) as {
    total: number;
    items: { title: { id: string; title: string; justwatchUrl?: string } }[];
  };
  assert.equal(skippedList.total, 1);
  assert.equal(skippedList.items[0]?.title.id, "tt0000001");
  assert.equal(skippedList.items[0]?.title.title, "The Matrix");
  assert.equal(
    skippedList.items[0]?.title.justwatchUrl,
    "https://www.justwatch.com/us/search?q=The%20Matrix%20(1999)",
  );

  // Idempotent repeat skip updates the timestamp without duplicating the row.
  const repeat = await get("/api/titles/tt0000001/skip", {
    method: "POST",
    headers: jsonHeaders,
  });
  assert.equal(repeat.status, 200);
  const repeatList = (await (await get("/api/skipped")).json()) as {
    total: number;
  };
  assert.equal(repeatList.total, 1);

  // Skip a local ID too, then 404/400 handling.
  const localOk = await get(
    `/api/titles/${encodeURIComponent("local:film:2020:abc")}/skip`,
    {
      method: "POST",
      headers: jsonHeaders,
    },
  );
  assert.equal(localOk.status, 200);
  const afterLocalSkip = (await (await get("/api/meta")).json()) as {
    skippedCount: number;
    totalRecommendations: number;
  };
  assert.equal(afterLocalSkip.skippedCount, 2);
  assert.equal(afterLocalSkip.totalRecommendations, 2);

  const missing = await get("/api/titles/tt9999999/skip", {
    method: "POST",
    headers: jsonHeaders,
  });
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Recommendation not found" });
  const malformed = await get("/api/titles/%E0%A4%A/skip", {
    method: "POST",
    headers: jsonHeaders,
  });
  assert.equal(malformed.status, 400);

  // Unskip restores both titles.
  const deleteNoType = await get("/api/titles/tt0000001/skip", {
    method: "DELETE",
  });
  assert.equal(deleteNoType.status, 415);
  const unskipMatrix = await get("/api/titles/tt0000001/skip", {
    method: "DELETE",
    headers: jsonHeaders,
  });
  assert.equal(unskipMatrix.status, 200);
  assert.deepEqual(await unskipMatrix.json(), {
    titleId: "tt0000001",
    skipped: false,
  });
  const unskipMatrixAgain = await get("/api/titles/tt0000001/skip", {
    method: "DELETE",
    headers: jsonHeaders,
  });
  assert.equal(unskipMatrixAgain.status, 200);
  const unskipLocal = await get(
    `/api/titles/${encodeURIComponent("local:film:2020:abc")}/skip`,
    {
      method: "DELETE",
      headers: jsonHeaders,
    },
  );
  assert.equal(unskipLocal.status, 200);
  assert.equal(
    ((await (await get("/api/skipped")).json()) as { total: number }).total,
    0,
  );
  const restored = (await (await get("/api/recommendations")).json()) as {
    total: number;
  };
  assert.equal(restored.total, 4);
  const metaRestored = (await (await get("/api/meta")).json()) as {
    totalRecommendations: number;
    skippedCount: number;
  };
  assert.equal(metaRestored.totalRecommendations, 4);
  assert.equal(metaRestored.skippedCount, 0);
  assert.equal(
    (
      (await (await get("/api/titles/tt0000001")).json()) as {
        skipped: boolean;
      }
    ).skipped,
    false,
  );
  const deleteMissing = await get("/api/titles/tt9999999/skip", {
    method: "DELETE",
    headers: jsonHeaders,
  });
  assert.equal(deleteMissing.status, 404);
});

function rawRequest(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("server rejects non-loopback Host headers (DNS rebinding) on all routes", async () => {
  for (const host of [
    "evil.example",
    "evil.example:4310",
    "127.0.0.1.evil.example:4310",
    "localhost.evil.example",
    "127.0.0.1@evil.example",
    "127.0.0.1, evil.example",
    "127.0.0.2:4310",
    "[::ffff:127.0.0.1]:4310",
  ]) {
    assert.equal(isLoopbackHost(host), false, host);
  }
  for (const host of [
    "127.0.0.1",
    "127.0.0.1:4310",
    "localhost",
    "localhost:4310",
    "LOCALHOST:4310",
    "[::1]:4310",
  ]) {
    assert.equal(isLoopbackHost(host), true, host);
  }
  assert.equal(isLoopbackHost(undefined), false);
  assert.equal(isLoopbackHost(""), false);

  // Plain GET API and static requests from a rebinding host are rejected.
  for (const path of ["/api/meta", "/api/recommendations", "/", "/app.js"]) {
    const response = await rawRequest(handle.port, path, {
      headers: { Host: `evil.example:${handle.port}` },
    });
    assert.equal(response.status, 403, path);
    assert.match(response.body, /Host not allowed/, path);
  }

  // Mutating requests are rejected before any skip state change.
  const blockedMutation = await rawRequest(
    handle.port,
    "/api/titles/tt0000001/skip",
    {
      method: "POST",
      headers: {
        Host: `evil.example:${handle.port}`,
        Origin: `http://evil.example:${handle.port}`,
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "same-origin",
      },
    },
  );
  assert.equal(blockedMutation.status, 403);
  assert.match(blockedMutation.body, /Host not allowed/);
  const metaAfterBlocked = (await (await get("/api/meta")).json()) as {
    skippedCount: number;
  };
  assert.equal(metaAfterBlocked.skippedCount, 0);

  // Loopback host names remain accepted.
  for (const host of ["127.0.0.1", "localhost"]) {
    const response = await rawRequest(handle.port, "/api/health", {
      headers: { Host: `${host}:${handle.port}` },
    });
    assert.equal(response.status, 200, host);
    assert.deepEqual(JSON.parse(response.body), { ok: true });
  }
});
