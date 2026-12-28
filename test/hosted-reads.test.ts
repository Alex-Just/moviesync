import test from "node:test";
import assert from "node:assert/strict";
import type { D1Database } from "../src/hosted/d1.ts";
import { parseRecommendationsQuery } from "../src/recs/query-params.ts";
import { buildHistoryProfile } from "../src/recs/score.ts";
import type { RecsSnapshot } from "../src/recs/snapshot.ts";
import type { RecommendationRecord } from "../src/recs/types.ts";
import {
  HOSTED_ORIGIN,
  clerkHeaders,
  createHostedTestApp,
  createSyncTokenViaApi,
  hostedRequest,
} from "./helpers/hosted-app.ts";
import type { HostedTestApp } from "./helpers/hosted-app.ts";
import {
  makeFixtureSnapshot,
  makeFixtureStore,
  seedActiveSnapshot,
} from "./helpers/recs-fixture.ts";

const NOW = "2026-12-28T00:00:00.000Z";

function authHeaders(userToken = "alice"): Record<string, string> {
  return { authorization: `Bearer ${userToken}` };
}

function limitCheckingDb(base: D1Database): D1Database {
  type Values = Array<string | number | null>;
  const check = (sql: string, values: Values): void => {
    if (values.length > 100) {
      throw new Error("D1_ERROR: too many SQL variables");
    }
    if (/\bLIKE\b/i.test(sql)) {
      for (const value of values) {
        if (
          typeof value === "string" &&
          new TextEncoder().encode(value).byteLength > 50
        ) {
          throw new Error("D1_ERROR: LIKE pattern too long");
        }
      }
    }
  };
  const makeStatement = (sql: string, values: Values = []) => ({
    bind: (...next: Values) => makeStatement(sql, next),
    first: async (column?: string) => {
      check(sql, values);
      return base
        .prepare(sql)
        .bind(...values)
        .first(column);
    },
    all: async () => {
      check(sql, values);
      return base
        .prepare(sql)
        .bind(...values)
        .all();
    },
    run: async () => {
      check(sql, values);
      return base
        .prepare(sql)
        .bind(...values)
        .run();
    },
    __sql: sql,
    __values: values,
  });
  const wrapped = {
    prepare: (sql: string) => makeStatement(sql),
    batch: async (statements: Array<ReturnType<typeof makeStatement>>) =>
      base.batch(
        statements.map((statement) => {
          check(statement.__sql, statement.__values);
          return base.prepare(statement.__sql).bind(...statement.__values);
        }),
      ),
  };
  return wrapped as unknown as D1Database;
}

async function getJson(
  ctx: HostedTestApp,
  pathname: string,
  userToken = "alice",
): Promise<{
  status: number;
  headers: Headers;
  // biome-ignore lint/suspicious/noExplicitAny: tests assert arbitrary JSON response shapes
  body: any;
}> {
  const res = await hostedRequest(ctx.app, ctx.env, pathname, {
    headers: authHeaders(userToken),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

function qs(params: Record<string, string>): string {
  return new URLSearchParams(params).toString();
}

function makeBobSnapshot(): RecsSnapshot {
  const record = {
    title: {
      id: "bob:title",
      title: "Bob Pick",
      year: 2021,
      kind: "film",
      genres: ["Comedy"],
      plot: "Bob's film",
    },
    signals: {
      kp: {
        rank: 1,
        kpId: "9",
        title: "Bob Pick",
        rating: 7.5,
        countries: ["Франция"],
      },
    },
    rankScore: 7,
    score: 7,
    baseScore: 6.8,
    sourceCount: 1,
    baseSourceCount: 1,
    updatedAt: "2026-12-27T12:00:00.000Z",
  } satisfies RecommendationRecord;
  return {
    manifest: {
      schemaVersion: 1,
      generatedAt: "2026-12-28T00:00:00.000Z",
      counts: { recommendations: 1, ratings: 0, skips: 0 },
      meta: {
        totalTitles: 1,
        totalRatings: 1,
        lastRefreshAt: "2026-12-27T12:00:00.000Z",
        recommendationsUpdatedAt: "2026-12-27T12:00:00.000Z",
        sourceStatuses: [],
      },
      profile: buildHistoryProfile([
        {
          titleId: "bob:title",
          site: "kinopoisk",
          normalized: 7,
          kind: "film",
          year: 2021,
          title: "Bob Pick",
        },
      ]),
    },
    recommendations: [record],
    ratings: [],
    skips: [],
  };
}

function failOnceDetailDb(base: D1Database): D1Database {
  type Values = Array<string | number | null>;
  let failed = false;
  const makeStatement = (sql: string, values: Values = []) => ({
    bind: (...next: Values) => makeStatement(sql, next),
    first: async (column?: string) => {
      if (!failed && sql.includes("FROM user_titles")) {
        failed = true;
        throw new Error("D1_ERROR: transient read failure");
      }
      return base
        .prepare(sql)
        .bind(...values)
        .first(column);
    },
    all: async () =>
      base
        .prepare(sql)
        .bind(...values)
        .all(),
    run: async () =>
      base
        .prepare(sql)
        .bind(...values)
        .run(),
    __sql: sql,
    __values: values,
  });
  const wrapped = {
    prepare: (sql: string) => makeStatement(sql),
    batch: async (statements: Array<ReturnType<typeof makeStatement>>) =>
      base.batch(
        statements.map((statement) =>
          base.prepare(statement.__sql).bind(...statement.__values),
        ),
      ),
  };
  return wrapped as unknown as D1Database;
}

test("hosted title details retry once after a transient read failure", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  const store = makeFixtureStore();
  try {
    const snapshot = makeFixtureSnapshot(store);
    const sync = await createSyncTokenViaApi(ctx, "alice");
    await seedActiveSnapshot(ctx, sync.token, snapshot);
    ctx.env.DB = failOnceDetailDb(ctx.db.db);
    const originalError = console.error;
    console.error = () => {};
    try {
      const res = await getJson(ctx, "/api/titles/tt0000001");
      assert.equal(res.status, 200);
      assert.equal(res.body.title.title, "The Matrix");
    } finally {
      console.error = originalError;
    }
  } finally {
    store.close();
    ctx.close();
  }
});

test("hosted recommendations match local query semantics across filters, sorts, and paging", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  const store = makeFixtureStore();
  try {
    const snapshot = makeFixtureSnapshot(store);
    const sync = await createSyncTokenViaApi(ctx, "alice");
    await seedActiveSnapshot(ctx, sync.token, snapshot);

    const queries = [
      "",
      "q=the",
      "q=matrix",
      "type=tv",
      "year=1999",
      "after=1995&before=2010",
      "yearFrom=2000&yearTo=2010",
      "decade=2000",
      "genres=Drama&genres=Crime&genreMode=all",
      "genres=Animation&genres=Documentary&genreMode=any",
      "excludeGenres=Drama",
      qs({ countries: "США" }),
      qs({ excludeCountries: "США" }),
      "minImdbRating=8.2&maxImdbRating=9.0",
      "minKpRating=8.0&maxKpRating=8.5",
      "minCritickerPsi=90",
      "minMlAvg=4.2&maxMlAvg=4.6",
      "minMsPercent=95",
      "minQuality=8.2&maxQuality=9.3",
      "minVotes=100000&votesSource=imdb",
      "minVotes=100000&votesSource=any",
      "minVotes=1000&votesSource=movielens",
      "minVotes=6000&votesSource=myshows",
      "sources=movielens,imdb&sourceMode=all",
      "sources=criticker,letterboxd&sourceMode=any",
      "minSources=4",
      "minSources=2",
      "minScore=8.5&maxScore=9.4",
      "sort=score",
      "sort=year_desc",
      "sort=year_asc",
      "sort=title",
      "sort=community",
      "sort=sources",
      "limit=2&offset=1",
      "limit=3&offset=3",
    ];

    for (const params of queries) {
      const { status, body } = await getJson(
        ctx,
        `/api/recommendations${params ? `?${params}` : ""}`,
      );
      assert.equal(status, 200, params || "(default)");
      const expected = store.queryRecommendations(
        parseRecommendationsQuery(new URLSearchParams(params)),
      );
      assert.deepEqual(
        body,
        expected,
        `parity failed for ${params || "(default)"}`,
      );
    }

    for (const params of [
      "sort=bogus",
      "type=bad",
      "yearFrom=2020&yearTo=2010",
      "minScore=abc",
      "source=bogus",
      "limit=0",
    ]) {
      const { status, body } = await getJson(
        ctx,
        `/api/recommendations?${params}`,
      );
      assert.equal(status, 400, params);
      assert.equal(typeof body.error, "string", params);
    }
  } finally {
    store.close();
    ctx.close();
  }
});

test("title detail returns picks, ratings, countries, skipped state, and validation", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  const store = makeFixtureStore();
  try {
    const snapshot = makeFixtureSnapshot(store);
    const sync = await createSyncTokenViaApi(ctx, "alice");
    await seedActiveSnapshot(ctx, sync.token, snapshot);

    const matrix = await getJson(ctx, "/api/titles/tt0000001");
    assert.equal(matrix.status, 200);
    assert.equal(matrix.body.title.title, "The Matrix");
    assert.deepEqual(matrix.body.title.countries, ["США", "Австралия"]);
    assert.equal(
      matrix.body.title.justwatchUrl,
      "https://www.justwatch.com/us/search?q=The%20Matrix%20(1999)",
    );
    assert.deepEqual(matrix.body.ratings, [
      {
        site: "imdb",
        rawValue: "9",
        normalized: 9,
        observedAt: "2026-12-27T11:00:00.000Z",
      },
    ]);
    assert.equal(matrix.body.skipped, false);
    assert.equal(matrix.body.recommendation.title.id, "tt0000001");
    assert.deepEqual(matrix.body.recommendation.title.countries, [
      "США",
      "Австралия",
    ]);

    const heat = await getJson(ctx, "/api/titles/tt0000002");
    assert.equal(heat.status, 200);
    assert.equal(heat.body.skipped, true);
    assert.equal(heat.body.recommendation.title.title, "Heat");
    assert.equal(heat.body.ratings[0].site, "letterboxd");

    const unknown = await getJson(ctx, "/api/titles/nope");
    assert.equal(unknown.status, 404);
    assert.deepEqual(unknown.body, { error: "Title not found" });
    const ratedOnly = await getJson(ctx, "/api/titles/tt0000009");
    assert.equal(ratedOnly.status, 404);
    const malformed = await getJson(ctx, "/api/titles/%E0%A4%A");
    assert.equal(malformed.status, 400);
    const tooLong = await getJson(ctx, `/api/titles/${"x".repeat(301)}`);
    assert.equal(tooLong.status, 400);
  } finally {
    store.close();
    ctx.close();
  }
});

test("skips and dynamic meta stay in parity with the local store", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  const store = makeFixtureStore();
  try {
    const snapshot = makeFixtureSnapshot(store);
    const sync = await createSyncTokenViaApi(ctx, "alice");
    await seedActiveSnapshot(ctx, sync.token, snapshot);

    const initialMeta = await getJson(ctx, "/api/meta");
    assert.equal(initialMeta.status, 200);
    assert.deepEqual(
      initialMeta.body,
      JSON.parse(JSON.stringify(store.getMetaData())),
    );
    const initialSkipped = await getJson(ctx, "/api/skipped");
    assert.equal(initialSkipped.body.total, 1);
    assert.equal(initialSkipped.body.items[0].title.id, "tt0000002");
    assert.deepEqual(
      initialSkipped.body.items,
      JSON.parse(JSON.stringify(store.listSkippedRecommendations())),
    );

    const skipRes = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/titles/tt0000001/skip",
      {
        method: "POST",
        headers: clerkHeaders("alice"),
      },
    );
    assert.equal(skipRes.status, 200);
    const skipBody = (await skipRes.json()) as {
      titleId: string;
      skipped: boolean;
      skippedAt: string;
    };
    assert.equal(skipBody.titleId, "tt0000001");
    assert.equal(skipBody.skipped, true);
    assert.equal(skipBody.skippedAt, NOW);
    store.skipTitle("tt0000001", NOW);

    const afterSkipMeta = await getJson(ctx, "/api/meta");
    assert.deepEqual(
      afterSkipMeta.body,
      JSON.parse(JSON.stringify(store.getMetaData())),
    );
    assert.equal(afterSkipMeta.body.skippedCount, 2);
    assert.equal(
      afterSkipMeta.body.totalRecommendations,
      initialMeta.body.totalRecommendations - 1,
    );
    const afterSkipSkipped = await getJson(ctx, "/api/skipped");
    assert.equal(afterSkipSkipped.body.total, 2);
    assert.deepEqual(
      afterSkipSkipped.body.items.map(
        (item: RecommendationRecord) => item.title.id,
      ),
      ["tt0000001", "tt0000002"],
    );
    const skippedDetail = await getJson(ctx, "/api/titles/tt0000001");
    assert.equal(skippedDetail.body.skipped, true);
    const filtered = await getJson(ctx, "/api/recommendations");
    assert.deepEqual(
      filtered.body,
      store.queryRecommendations(
        parseRecommendationsQuery(new URLSearchParams()),
      ),
    );

    const restoreRes = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/titles/tt0000001/skip",
      {
        method: "DELETE",
        headers: clerkHeaders("alice"),
      },
    );
    assert.equal(restoreRes.status, 200);
    assert.deepEqual(await restoreRes.json(), {
      titleId: "tt0000001",
      skipped: false,
    });
    store.unskipTitle("tt0000001");
    const restoredMeta = await getJson(ctx, "/api/meta");
    assert.deepEqual(
      restoredMeta.body,
      JSON.parse(JSON.stringify(store.getMetaData())),
    );
    assert.equal(restoredMeta.body.skippedCount, 1);

    const idempotentRestore = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/titles/tt0000001/skip",
      {
        method: "DELETE",
        headers: clerkHeaders("alice"),
      },
    );
    assert.equal(idempotentRestore.status, 200);
    const unskippedExisting = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/titles/tt0000003/skip",
      {
        method: "DELETE",
        headers: clerkHeaders("alice"),
      },
    );
    assert.equal(unskippedExisting.status, 200);

    for (const [method, id] of [
      ["POST", "nope"],
      ["DELETE", "nope"],
    ] as const) {
      const res = await hostedRequest(
        ctx.app,
        ctx.env,
        `/api/titles/${id}/skip`,
        {
          method,
          headers: clerkHeaders("alice"),
        },
      );
      assert.equal(res.status, 404);
      assert.deepEqual(await res.json(), { error: "Recommendation not found" });
    }
    const noJson = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/titles/tt0000001/skip",
      {
        method: "POST",
        headers: {
          authorization: "Bearer alice",
          origin: HOSTED_ORIGIN,
          "sec-fetch-site": "same-origin",
        },
      },
    );
    assert.equal(noJson.status, 415);
    const wrongOrigin = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/titles/tt0000001/skip",
      {
        method: "POST",
        headers: clerkHeaders("alice", { origin: "https://evil.example" }),
      },
    );
    assert.equal(wrongOrigin.status, 403);
  } finally {
    store.close();
    ctx.close();
  }
});

test("profile, empty states, and account isolation are enforced", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  const store = makeFixtureStore();
  try {
    const snapshot = makeFixtureSnapshot(store);
    const aliceSync = await createSyncTokenViaApi(ctx, "alice");

    const bobBefore = await getJson(ctx, "/api/recommendations", "bob");
    assert.equal(bobBefore.status, 200);
    assert.deepEqual(bobBefore.body, {
      total: 0,
      limit: 50,
      offset: 0,
      items: [],
    });
    assert.equal(
      (await getJson(ctx, "/api/titles/tt0000001", "bob")).status,
      404,
    );
    assert.deepEqual((await getJson(ctx, "/api/skipped", "bob")).body, {
      total: 0,
      items: [],
    });
    assert.deepEqual(
      (await getJson(ctx, "/api/profile", "bob")).body,
      JSON.parse(JSON.stringify(buildHistoryProfile([]))),
    );
    const bobMeta = await getJson(ctx, "/api/meta", "bob");
    assert.equal(bobMeta.status, 200);
    assert.equal(bobMeta.body.totalRecommendations, 0);
    assert.equal(bobMeta.body.skippedCount, 0);
    assert.equal(bobMeta.body.totalTitles, 0);
    assert.deepEqual(bobMeta.body.kinds, { film: 0, tv: 0 });
    assert.deepEqual(bobMeta.body.genres, []);
    assert.equal(bobMeta.body.lastRefreshAt, null);

    await seedActiveSnapshot(ctx, aliceSync.token, snapshot);
    const aliceProfile = await getJson(ctx, "/api/profile", "alice");
    assert.deepEqual(
      aliceProfile.body,
      JSON.parse(JSON.stringify(snapshot.manifest.profile)),
    );

    const bobBeforeUpload = await getJson(ctx, "/api/recommendations", "bob");
    assert.equal(bobBeforeUpload.body.total, 0);

    const bobSync = await createSyncTokenViaApi(ctx, "bob");
    const bobSnapshot = makeBobSnapshot();
    await seedActiveSnapshot(ctx, bobSync.token, bobSnapshot);

    const bobRecs = await getJson(ctx, "/api/recommendations", "bob");
    assert.equal(bobRecs.body.total, 1);
    assert.equal(bobRecs.body.items[0].title.id, "bob:title");
    const bobMetaAfter = await getJson(ctx, "/api/meta", "bob");
    assert.equal(bobMetaAfter.body.totalRecommendations, 1);
    assert.deepEqual(bobMetaAfter.body.countries, [
      { name: "Франция", count: 1 },
    ]);
    const bobProfile = await getJson(ctx, "/api/profile", "bob");
    assert.equal(bobProfile.body.totalTitles, 1);
    assert.deepEqual(
      bobProfile.body,
      JSON.parse(JSON.stringify(bobSnapshot.manifest.profile)),
    );

    assert.equal(
      (await getJson(ctx, "/api/titles/tt0000001", "bob")).status,
      404,
    );
    const aliceOnlySkip = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/titles/tt0000001/skip",
      { method: "POST", headers: clerkHeaders("bob") },
    );
    assert.equal(aliceOnlySkip.status, 404);
    const bobOwnSkip = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/titles/bob:title/skip",
      { method: "POST", headers: clerkHeaders("bob") },
    );
    assert.equal(bobOwnSkip.status, 200);
    const bobSkipped = await getJson(ctx, "/api/skipped", "bob");
    assert.equal(bobSkipped.body.total, 1);
    assert.equal(bobSkipped.body.items[0].title.id, "bob:title");
    const aliceSkipped = await getJson(ctx, "/api/skipped", "alice");
    assert.equal(aliceSkipped.body.total, 1);
    assert.equal(aliceSkipped.body.items[0].title.id, "tt0000002");
    const aliceMetaAfterBob = await getJson(ctx, "/api/meta", "alice");
    assert.equal(aliceMetaAfterBob.body.totalRecommendations, 5);
    assert.equal(aliceMetaAfterBob.body.skippedCount, 1);
    const bobMetaAfterSkip = await getJson(ctx, "/api/meta", "bob");
    assert.equal(bobMetaAfterSkip.body.totalRecommendations, 0);
    assert.equal(bobMetaAfterSkip.body.skippedCount, 1);

    const bobDeleteAliceData = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/titles/tt0000002/skip",
      { method: "DELETE", headers: clerkHeaders("bob") },
    );
    assert.equal(bobDeleteAliceData.status, 404);
  } finally {
    store.close();
    ctx.close();
  }
});

test("hosted queries avoid D1 LIKE pattern limits for long titles and genres", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    ctx.env.DB = limitCheckingDb(ctx.db.db);
    const longTitle = "The Lord of the Rings: The Fellowship of the Ring";
    const longGenre = "Очень длинный жанр для проверки лимита D1";
    const record: RecommendationRecord = {
      title: {
        id: "tt-limit",
        imdbId: "tt-limit",
        title: longTitle,
        year: 2001,
        kind: "film",
        genres: [longGenre],
        plot: "",
      },
      signals: {
        kp: {
          rank: 1,
          kpId: "1",
          title: longTitle,
          countries: ["США"],
        },
      },
      rankScore: 8,
      score: 8,
      baseScore: 7.9,
      sourceCount: 1,
      baseSourceCount: 1,
      updatedAt: "2026-12-27T12:00:00.000Z",
    };
    const snapshot: RecsSnapshot = {
      manifest: {
        schemaVersion: 1,
        generatedAt: NOW,
        counts: { recommendations: 1, ratings: 0, skips: 0 },
        meta: {
          totalTitles: 1,
          totalRatings: 0,
          lastRefreshAt: null,
          recommendationsUpdatedAt: null,
          sourceStatuses: [],
        },
        profile: buildHistoryProfile([]),
      },
      recommendations: [record],
      ratings: [],
      skips: [],
    };
    const sync = await createSyncTokenViaApi(ctx, "alice");
    await seedActiveSnapshot(ctx, sync.token, snapshot);
    const params = new URLSearchParams({ q: longTitle, genres: longGenre });
    const { status, body } = await getJson(
      ctx,
      `/api/recommendations?${params}`,
    );
    assert.equal(status, 200);
    assert.equal(body.total, 1);
    assert.equal(body.items[0].title.id, "tt-limit");
  } finally {
    ctx.close();
  }
});

test("hosted query and criteria validation enforce the D1 bound parameter budget", async () => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const sync = await createSyncTokenViaApi(ctx, "alice");
    await seedActiveSnapshot(ctx, sync.token, makeFixtureSnapshot());
    ctx.env.DB = limitCheckingDb(ctx.db.db);
    const params = new URLSearchParams();
    for (let i = 0; i < 40; i += 1) params.append("genres", `g${i}`);
    for (let i = 0; i < 40; i += 1) params.append("excludeGenres", `ex${i}`);
    for (let i = 0; i < 20; i += 1) params.append("countries", `c${i}`);

    const recRes = await getJson(ctx, `/api/recommendations?${params}`);
    assert.equal(recRes.status, 400);
    assert.match(recRes.body.error, /too many filter values/i);

    const criteriaRes = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/me/criteria",
      {
        method: "PUT",
        headers: clerkHeaders("alice"),
        body: JSON.stringify({ criteria: params.toString() }),
      },
    );
    assert.equal(criteriaRes.status, 400);
    assert.match(
      ((await criteriaRes.json()) as { error: string }).error,
      /too many filter values/i,
    );
    const me = await getJson(ctx, "/api/me");
    assert.equal((me.body as { criteria: string }).criteria, "");
  } finally {
    ctx.close();
  }
});

test("meta handles the 2,000-recommendation snapshot cap using compact rows", async (t) => {
  const ctx = createHostedTestApp({ now: () => new Date(NOW) });
  try {
    const recs: RecommendationRecord[] = Array.from(
      { length: 2000 },
      (_, index) => {
        const id = `tt${String(index + 1).padStart(7, "0")}`;
        const film = index % 2 === 0;
        return {
          title: {
            id,
            imdbId: id,
            title: `Title ${index}`,
            year: 1980 + (index % 40),
            kind: film ? "film" : "tv",
            genres: index % 3 === 0 ? ["Drama"] : ["Comedy"],
            plot: "Plot",
          },
          signals: index % 5 === 0 ? { cr: { psi: 80 } } : {},
          rankScore: 8,
          score: 8,
          baseScore: 7.9,
          sourceCount: 0,
          baseSourceCount: 0,
          updatedAt: "2026-12-27T12:00:00.000Z",
        };
      },
    );
    const snapshot: RecsSnapshot = {
      manifest: {
        schemaVersion: 1,
        generatedAt: NOW,
        counts: { recommendations: 2000, ratings: 0, skips: 0 },
        meta: {
          totalTitles: 2000,
          totalRatings: 2000,
          lastRefreshAt: "2026-12-27T12:00:00.000Z",
          recommendationsUpdatedAt: "2026-12-27T12:00:00.000Z",
          sourceStatuses: [],
        },
        profile: buildHistoryProfile([]),
      },
      recommendations: recs,
      ratings: [],
      skips: [],
    };
    const sync = await createSyncTokenViaApi(ctx, "alice");
    await seedActiveSnapshot(ctx, sync.token, snapshot);

    const started = performance.now();
    const meta = await getJson(ctx, "/api/meta", "alice");
    const elapsed = performance.now() - started;
    t.diagnostic(`2,000-row meta request: ${elapsed.toFixed(1)} ms`);
    assert.equal(meta.status, 200);
    assert.equal(meta.body.totalRecommendations, 2000);
    assert.equal(meta.body.skippedCount, 0);
    assert.deepEqual(meta.body.kinds, { film: 1000, tv: 1000 });
    assert.deepEqual(
      meta.body.sources.find((s: { site?: string }) => s.site === "criticker")
        ?.count,
      400,
    );
    assert.equal(meta.body.totalTitles, 2000);
    assert.ok(elapsed < 250, `meta request took ${elapsed.toFixed(1)} ms`);

    const paged = await getJson(
      ctx,
      "/api/recommendations?limit=100&offset=1900",
      "alice",
    );
    assert.equal(paged.status, 200);
    assert.equal(paged.body.total, 2000);
    assert.equal(paged.body.items.length, 100);
  } finally {
    ctx.close();
  }
});
