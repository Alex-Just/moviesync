import test from "node:test";
import assert from "node:assert/strict";
import type { ChromeSession } from "../src/browser.ts";
import type { Config } from "../src/config.ts";
import { SiteError } from "../src/errors.ts";
import { createMyshowsAdapter } from "../src/sites/myshows.ts";
import { StateStore } from "../src/state.ts";

const CONFIG: Config = {
  critickerUsername: "sample_criticker",
  imdbUserId: "ur12345678",
  kinopoiskUserId: "1234567",
  letterboxdUsername: "sample_user",
  movielensUsername: "sample_movielens",
  myshowsUsername: "sample_myshows",
};

type FetchCall = {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

type HandlerReply = {
  result?: unknown;
  error?: { code: number; message: string };
  httpStatus?: number;
  text?: string;
  contentType?: string;
};

function fakeMyshows(
  handler: (
    method: string,
    params: Record<string, unknown>,
    call: number,
  ) => HandlerReply,
  opts: {
    sessionReply?: (call: number) => { status: number; text: string };
  } = {},
) {
  const calls: FetchCall[] = [];
  let sessionCalls = 0;
  let rpcCalls = 0;
  let currentUrl = "https://en.myshows.me/";
  const page = {
    title: async () => "MyShows",
    url: () => currentUrl,
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
    content: async () => "<html></html>",
    evaluate: async (_fn: unknown, payload: FetchCall) => {
      calls.push(payload);
      if (payload.url === "https://en.myshows.me/api/session") {
        sessionCalls += 1;
        const reply = opts.sessionReply?.(sessionCalls) ?? {
          status: 200,
          text: JSON.stringify({ token: `tok-${sessionCalls}` }),
        };
        return {
          status: reply.status,
          url: payload.url,
          contentType: "application/json",
          text: reply.text,
        };
      }
      if (payload.url === "https://en.myshows.me/v3/rpc/") {
        const parsed = JSON.parse(payload.body ?? "{}") as
          | { id: number; method: string; params: Record<string, unknown> }
          | { id: number; method: string; params: Record<string, unknown> }[];
        const batch = Array.isArray(parsed);
        const requests = batch ? parsed : [parsed];
        const replies = requests.map((body) => {
          rpcCalls += 1;
          return handler(body.method, body.params, rpcCalls);
        });
        const httpFailure = replies.find(
          (reply) => reply.httpStatus !== undefined,
        );
        if (httpFailure) {
          return {
            status: httpFailure.httpStatus ?? 200,
            url: payload.url,
            contentType: httpFailure.contentType ?? "text/html",
            text: httpFailure.text ?? "<html>error</html>",
          };
        }
        const envelopes = requests.map((body, index) => {
          const reply = replies[index]!;
          return reply.error
            ? { jsonrpc: "2.0", id: body.id, error: reply.error }
            : { jsonrpc: "2.0", id: body.id, result: reply.result };
        });
        return {
          status: 200,
          url: payload.url,
          contentType: "application/json",
          // Return batch envelopes in reverse order to exercise id matching.
          text: JSON.stringify(batch ? [...envelopes].reverse() : envelopes[0]),
        };
      }
      throw new Error(`unexpected fetch URL ${payload.url}`);
    },
  };
  return {
    session: {
      pageFor: async (_site: string, url: string) => {
        currentUrl = url;
        return page;
      },
      ensureTab: async (_site: string, url: string) => {
        currentUrl = url;
        return page;
      },
    } as unknown as ChromeSession,
    calls,
    get sessionCalls() {
      return sessionCalls;
    },
    get rpcCalls() {
      return rpcCalls;
    },
  };
}

function rpcEntries(calls: FetchCall[]): {
  method: string;
  params: Record<string, unknown>;
}[] {
  return calls
    .filter((call) => call.url.endsWith("/v3/rpc/"))
    .flatMap((call) => {
      const parsed = JSON.parse(call.body ?? "{}") as
        | { method: string; params: Record<string, unknown> }
        | { method: string; params: Record<string, unknown> }[];
      return Array.isArray(parsed) ? parsed : [parsed];
    });
}

test("MyShows identity matches the current profile login and handles auth failures", async () => {
  const ok = fakeMyshows(() => ({
    result: { id: 315356, user: { login: "Sample_MyShows" } },
  }));
  assert.deepEqual(
    await createMyshowsAdapter().checkIdentity(ok.session, CONFIG),
    { ok: true, observed: "Sample_MyShows" },
  );

  const wrong = fakeMyshows(() => ({
    result: { user: { login: "someone_else" } },
  }));
  assert.deepEqual(
    await createMyshowsAdapter().checkIdentity(wrong.session, CONFIG),
    { ok: false, reason: "wrong_account", observed: "someone_else" },
  );

  const unauthorised = fakeMyshows(() => ({
    error: { code: 401, message: "Unauthorized" },
  }));
  assert.deepEqual(
    await createMyshowsAdapter().checkIdentity(unauthorised.session, CONFIG),
    { ok: false, reason: "not_logged_in" },
  );
  assert.equal(unauthorised.sessionCalls, 2);

  const noSession = fakeMyshows(() => ({ result: {} }), {
    sessionReply: () => ({ status: 401, text: "Unauthorized" }),
  });
  assert.deepEqual(
    await createMyshowsAdapter().checkIdentity(noSession.session, CONFIG),
    { ok: false, reason: "not_logged_in" },
  );
  assert.equal(noSession.rpcCalls, 0);
});

test("MyShows read loads rated shows, uses cached links, skips unrated and reports missing IMDb IDs", async () => {
  const fake = fakeMyshows((method, params) => {
    if (method === "profile.ShowStatuses") {
      return {
        result: [
          { showId: 42924, watchStatus: "watching", rating: 5 },
          { showId: 1, watchStatus: "later", rating: 0 },
          { showId: 64915, watchStatus: "watching", rating: 3.5 },
          { showId: 77, watchStatus: "finished", rating: 4 },
        ],
      };
    }
    if (method === "profile.MovieStatuses") {
      return { result: [] };
    }
    if (method === "shows.GetById") {
      if (params.showId === 42924) {
        return {
          result: {
            id: 42924,
            title: "Fear the Walking Dead",
            titleOriginal: "Fear the Walking Dead",
            year: 2015,
            imdbId: 3743822,
            imdbUrl: "https://www.imdb.com/title/tt3743822/",
          },
        };
      }
      if (params.showId === 77) {
        return {
          result: { id: 77, title: "No IMDb Show", year: 2001, imdbId: 0 },
        };
      }
      throw new Error(
        `unexpected show detail request ${String(params.showId)}`,
      );
    }
    throw new Error(`unexpected method ${method}`);
  });
  const store = new StateStore(":memory:");
  store.putLink({
    site: "myshows",
    siteKey: "show:64915",
    imdbId: "tt11198330",
    title: "House of the Dragon",
    year: 2022,
    kind: "tv",
    siteRef: { showId: "64915" },
  });
  const snap = await createMyshowsAdapter().read(fake.session, CONFIG, store);
  assert.equal(snap.ratedRows.length, 3);
  assert.equal(snap.ignoredUnrated, 1);
  assert.deepEqual(
    snap.ratedRows.map((row) => [row.nativeKey, row.normalized, row.imdbId]),
    [
      ["show:42924", 10, "tt3743822"],
      ["show:64915", 7, "tt11198330"],
      ["show:77", 8, undefined],
    ],
  );
  assert.deepEqual([...snap.filmsByImdb.keys()], []);
  assert.deepEqual([...snap.tvByImdb.keys()].sort(), [
    "tt11198330",
    "tt3743822",
  ]);
  assert.equal(snap.unresolved.length, 1);
  assert.equal(snap.unresolved[0]?.nativeKey, "show:77");
  assert.match(snap.unresolved[0]?.reason ?? "", /IMDb ID/);
  assert.equal(fake.sessionCalls, 1);
  const rpcRequests = fake.calls.filter((call) =>
    call.url.endsWith("/v3/rpc/"),
  );
  // Show statuses, movie statuses, and one batched detail request.
  assert.equal(rpcRequests.length, 3);
  assert.deepEqual(
    rpcEntries(fake.calls)
      .filter((entry) => entry.method === "shows.GetById")
      .map((entry) => entry.params.showId),
    [42924, 77],
  );
  assert.equal(rpcRequests[0]?.headers?.Authorization2, "Bearer tok-1");
  assert.equal(rpcRequests[0]?.headers?.["x-apisrv-sql"], "true");
  const saved = store.getLink("myshows", "show:42924");
  assert.equal(saved?.imdbId, "tt3743822");
  assert.equal(saved?.kind, "tv");
  store.close();
});

test("MyShows target resolution uses the external IMDb lookup and caches the show link", async () => {
  const fake = fakeMyshows((method, params) => {
    if (method === "shows.GetByExternalId") {
      assert.deepEqual(params, { id: 3743822, source: "imdb" });
      return {
        result: {
          id: 42924,
          title: "Fear the Walking Dead",
          titleOriginal: "Fear the Walking Dead",
          year: 2015,
          imdbId: 3743822,
        },
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  const store = new StateStore(":memory:");
  const adapter = createMyshowsAdapter();
  const film = {
    imdbId: "tt3743822",
    title: "Fear the Walking Dead",
    year: 2015,
    kind: "tv" as const,
  };
  const first = await adapter.resolveTarget(fake.session, film, store, CONFIG);
  assert.deepEqual(first, {
    ok: true,
    ref: {
      site: "myshows",
      imdbId: "tt3743822",
      nativeKey: "show:42924",
      showId: "42924",
    },
  });
  assert.equal(fake.sessionCalls, 1);
  assert.equal(fake.rpcCalls, 1);
  const cached = await adapter.resolveTarget(fake.session, film, store, CONFIG);
  assert.deepEqual(cached, first);
  assert.equal(fake.rpcCalls, 1);
  const link = store.getLink("myshows", "show:42924");
  assert.equal(link?.imdbId, "tt3743822");
  assert.equal(link?.year, 2015);
  assert.equal(link?.kind, "tv");

  const stores = new StateStore(":memory:");
  const missing = fakeMyshows(() => ({
    error: { code: 404, message: "Not found" },
  }));
  assert.deepEqual(
    await createMyshowsAdapter().resolveTarget(
      missing.session,
      film,
      stores,
      CONFIG,
    ),
    { ok: false, reason: "no MyShows show matched exact IMDb ID" },
  );
  store.close();
  stores.close();
});

test("MyShows write rates the show through JSON-RPC and rejects invalid or unconfirmed writes", async () => {
  const ok = fakeMyshows((method, params) => {
    assert.equal(method, "manage.RateShow");
    assert.deepEqual(params, { id: 42924, rating: 4 });
    return { result: true };
  });
  await createMyshowsAdapter().write(
    ok.session,
    {
      site: "myshows",
      imdbId: "tt3743822",
      nativeKey: "show:42924",
      showId: "42924",
    },
    4,
    CONFIG,
  );
  const call = ok.calls.find((item) => item.url.endsWith("/v3/rpc/"));
  assert.equal(call?.method, "POST");
  assert.equal(call?.headers?.Authorization2, "Bearer tok-1");
  assert.equal(JSON.parse(call?.body ?? "{}").method, "manage.RateShow");

  const rejected = fakeMyshows(() => ({ result: false }));
  await assert.rejects(
    createMyshowsAdapter().write(
      rejected.session,
      {
        site: "myshows",
        imdbId: "tt3743822",
        nativeKey: "show:42924",
        showId: "42924",
      },
      4,
      CONFIG,
    ),
    (error: unknown) =>
      error instanceof SiteError &&
      error.kind === "rejected" &&
      /did not confirm rating 4/.test(error.message),
  );

  const invalid = fakeMyshows(() => {
    throw new Error("must not call RPC");
  });
  await assert.rejects(
    createMyshowsAdapter().write(
      invalid.session,
      {
        site: "myshows",
        imdbId: "tt3743822",
        nativeKey: "show:42924",
        showId: "42924",
      },
      3.25,
      CONFIG,
    ),
    SiteError,
  );
  await assert.rejects(
    createMyshowsAdapter().write(
      invalid.session,
      { site: "myshows", imdbId: "tt3743822", nativeKey: "show:bad" },
      4,
      CONFIG,
    ),
    SiteError,
  );

  const rateLimited = fakeMyshows(() => ({
    error: { code: 429, message: "too many requests" },
  }));
  await assert.rejects(
    createMyshowsAdapter().write(
      rateLimited.session,
      {
        site: "myshows",
        imdbId: "tt3743822",
        nativeKey: "show:42924",
        showId: "42924",
      },
      4,
      CONFIG,
    ),
    (error: unknown) =>
      error instanceof SiteError && error.kind === "rate_limit",
  );
});

test("MyShows write tracks an untracked show as watching before rating it", async () => {
  const methods: string[] = [];
  let rateCalls = 0;
  const untracked = fakeMyshows((method, params) => {
    methods.push(method);
    if (method === "manage.RateShow") {
      rateCalls += 1;
      assert.deepEqual(params, { id: 70904, rating: 5 });
      return { result: rateCalls > 1 };
    }
    if (method === "manage.SetShowStatus") {
      assert.deepEqual(params, { id: 70904, status: "watching" });
      return { result: true };
    }
    throw new Error(`unexpected method ${method}`);
  });
  await createMyshowsAdapter().write(
    untracked.session,
    {
      site: "myshows",
      imdbId: "tt13623632",
      nativeKey: "show:70904",
      showId: "70904",
    },
    5,
    CONFIG,
  );
  assert.deepEqual(methods, [
    "manage.RateShow",
    "manage.SetShowStatus",
    "manage.RateShow",
  ]);

  const trackFailedMethods: string[] = [];
  const trackFailed = fakeMyshows((method) => {
    trackFailedMethods.push(method);
    return { result: false };
  });
  await assert.rejects(
    createMyshowsAdapter().write(
      trackFailed.session,
      {
        site: "myshows",
        imdbId: "tt13623632",
        nativeKey: "show:70904",
        showId: "70904",
      },
      5,
      CONFIG,
    ),
    (error: unknown) =>
      error instanceof SiteError &&
      error.kind === "rejected" &&
      /did not confirm rating 5/.test(error.message),
  );
  assert.deepEqual(trackFailedMethods, [
    "manage.RateShow",
    "manage.SetShowStatus",
  ]);
});

test("MyShows read loads rated movies with cached links and skips unrated movies", async () => {
  const fake = fakeMyshows((method, params) => {
    if (method === "profile.ShowStatuses") return { result: [] };
    if (method === "profile.MovieStatuses") {
      return {
        result: [
          { id: 196, watchStatus: "finished", rating: 5 },
          { id: 589, watchStatus: "later", rating: 0 },
          { id: 950, watchStatus: "finished", rating: 4.5 },
          { id: 88, watchStatus: "finished", rating: 3.5 },
        ],
      };
    }
    if (method === "movies.GetById") {
      if (params.movieId === 196) {
        return {
          result: {
            id: 196,
            title: "Deadpool",
            titleOriginal: "Deadpool",
            year: 2016,
            imdbId: "tt1431045",
            imdbUrl: "https://www.imdb.com/title/tt1431045/",
          },
        };
      }
      if (params.movieId === 88) {
        return {
          result: { id: 88, title: "No IMDb Movie", year: 2001, imdbId: "" },
        };
      }
      throw new Error(
        `unexpected movie detail request ${String(params.movieId)}`,
      );
    }
    throw new Error(`unexpected method ${method}`);
  });
  const store = new StateStore(":memory:");
  store.putLink({
    site: "myshows",
    siteKey: "film:950",
    imdbId: "tt8946378",
    title: "Knives Out",
    year: 2019,
    kind: "film",
    siteRef: { movieId: "950" },
  });
  const snap = await createMyshowsAdapter().read(fake.session, CONFIG, store);
  assert.equal(snap.ratedRows.length, 3);
  assert.equal(snap.ignoredUnrated, 1);
  assert.deepEqual(
    snap.ratedRows.map((row) => [
      row.nativeKey,
      row.kind,
      row.normalized,
      row.imdbId,
      row.title,
    ]),
    [
      ["film:196", "film", 10, "tt1431045", "Deadpool"],
      ["film:950", "film", 9, "tt8946378", "Knives Out"],
      ["film:88", "film", 7, undefined, "No IMDb Movie"],
    ],
  );
  assert.deepEqual([...snap.filmsByImdb.keys()].sort(), [
    "tt1431045",
    "tt8946378",
  ]);
  assert.equal(snap.tvByImdb.size, 0);
  assert.equal(snap.unresolved.length, 1);
  assert.equal(snap.unresolved[0]?.nativeKey, "film:88");
  assert.match(snap.unresolved[0]?.reason ?? "", /IMDb ID/);
  const rpcRequests = fake.calls.filter((call) =>
    call.url.endsWith("/v3/rpc/"),
  );
  // Show statuses, movie statuses, and one batched detail request.
  assert.equal(rpcRequests.length, 3);
  const entries = rpcEntries(fake.calls);
  assert.deepEqual(
    entries.map((entry) => entry.method),
    [
      "profile.ShowStatuses",
      "profile.MovieStatuses",
      "movies.GetById",
      "movies.GetById",
    ],
  );
  assert.deepEqual(
    entries
      .filter((entry) => entry.method === "movies.GetById")
      .map((entry) => entry.params.movieId),
    [196, 88],
  );
  const saved = store.getLink("myshows", "film:196");
  assert.equal(saved?.imdbId, "tt1431045");
  assert.equal(saved?.kind, "film");
  assert.equal(saved?.title, "Deadpool");
  assert.equal(saved?.year, 2016);
  assert.equal(saved?.siteRef?.movieId, "196");
  store.close();
});

test("MyShows read refreshes the session token once when a detail batch is rejected", async () => {
  const fake = fakeMyshows((method) => {
    if (method === "profile.ShowStatuses") {
      return { result: [{ showId: 98, rating: 4.5 }] };
    }
    if (method === "profile.MovieStatuses") return { result: [] };
    if (method === "shows.GetById") {
      if (fake.sessionCalls === 1) {
        return { error: { code: 401, message: "Unauthorized" } };
      }
      return {
        result: {
          id: 98,
          title: "Agatha Christie's Poirot",
          year: 1989,
          imdbId: 94525,
        },
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  const store = new StateStore(":memory:");
  const snap = await createMyshowsAdapter().read(fake.session, CONFIG, store);
  assert.equal(fake.sessionCalls, 2);
  assert.equal(snap.ratedRows.length, 1);
  assert.equal(snap.ratedRows[0]?.nativeKey, "show:98");
  assert.equal(snap.ratedRows[0]?.normalized, 9);
  assert.equal(snap.ratedRows[0]?.imdbId, "tt0094525");
  assert.equal(store.getLink("myshows", "show:98")?.imdbId, "tt0094525");
  store.close();
});

test("MyShows target resolution searches movies, verifies exact IMDb ID and caches the film link", async () => {
  const fake = fakeMyshows((method, params) => {
    if (method === "movies.SearchExternalMovies") {
      assert.deepEqual(params, { source: "tmdb", query: "The Matrix" });
      return {
        result: [
          {
            id: 0,
            externalId: 1462579,
            title: "The Matrix",
            titleOriginal: "The Matrix",
            year: 1999,
          },
          {
            id: 1746,
            externalId: 604,
            title: "The Matrix Reloaded",
            titleOriginal: "The Matrix Reloaded",
            year: 2003,
          },
          {
            id: 960,
            externalId: 603,
            title: "The Matrix",
            titleOriginal: "The Matrix",
            year: 1999,
          },
        ],
      };
    }
    if (method === "movies.GetById") {
      if (params.movieId === 960) {
        return {
          result: {
            id: 960,
            title: "The Matrix",
            titleOriginal: "The Matrix",
            year: 1999,
            imdbId: "tt0133093",
          },
        };
      }
      throw new Error(
        `unexpected movie detail request ${String(params.movieId)}`,
      );
    }
    throw new Error(`unexpected method ${method}`);
  });
  const store = new StateStore(":memory:");
  // A cached TV link for the same IMDb ID must not be used for a film resolution.
  store.putLink({
    site: "myshows",
    siteKey: "show:77",
    imdbId: "tt0133093",
    kind: "tv",
    siteRef: { showId: "77" },
  });
  const adapter = createMyshowsAdapter();
  const film = { imdbId: "tt0133093", title: "The Matrix", year: 1999 };
  const first = await adapter.resolveTarget(fake.session, film, store, CONFIG);
  assert.deepEqual(first, {
    ok: true,
    ref: {
      site: "myshows",
      imdbId: "tt0133093",
      nativeKey: "film:960",
      filmId: "960",
    },
  });
  const link = store.getLink("myshows", "film:960");
  assert.equal(link?.imdbId, "tt0133093");
  assert.equal(link?.kind, "film");
  assert.equal(link?.title, "The Matrix");
  assert.equal(link?.year, 1999);
  assert.equal(link?.siteRef?.movieId, "960");
  const detailIds = fake.calls
    .filter((call) => call.url.endsWith("/v3/rpc/"))
    .map(
      (call) =>
        JSON.parse(call.body ?? "{}") as {
          method: string;
          params: Record<string, unknown>;
        },
    )
    .filter((body) => body.method === "movies.GetById")
    .map((body) => body.params.movieId);
  // The exact title/year candidate is ranked before the rest, so the first detail check matches.
  assert.deepEqual(detailIds, [960]);
  assert.equal(fake.sessionCalls, 1);
  const rpcBefore = fake.rpcCalls;
  const cached = await adapter.resolveTarget(fake.session, film, store, CONFIG);
  assert.deepEqual(cached, first);
  assert.equal(fake.rpcCalls, rpcBefore);

  const missing = fakeMyshows((method) => {
    if (method === "movies.SearchExternalMovies") return { result: [] };
    throw new Error(`unexpected method ${method}`);
  });
  const missingStore = new StateStore(":memory:");
  assert.deepEqual(
    await createMyshowsAdapter().resolveTarget(
      missing.session,
      film,
      missingStore,
      CONFIG,
    ),
    { ok: false, reason: "no MyShows movie matched exact IMDb ID" },
  );
  store.close();
  missingStore.close();
});

test("MyShows movie resolution tries original then localized titles and falls through to exact matches", async () => {
  const searched: { query: string; source: string }[] = [];
  const detailIds: number[] = [];
  const fake = fakeMyshows((method, params) => {
    if (method === "movies.SearchExternalMovies") {
      searched.push(params as { query: string; source: string });
      if (params.query === "Deadpool") {
        return {
          result: [
            {
              id: 196,
              title: "Deadpool",
              titleOriginal: "Deadpool",
              year: 2016,
            },
          ],
        };
      }
      if (params.query === "Дэдпул") {
        return { result: [{ id: 777, title: "Дэдпул", year: 2016 }] };
      }
      return { result: [] };
    }
    if (method === "movies.GetById") {
      detailIds.push(params.movieId as number);
      if (params.movieId === 196) {
        return {
          result: {
            id: 196,
            title: "Deadpool",
            titleOriginal: "Deadpool",
            year: 2016,
            imdbId: "tt1431045",
          },
        };
      }
    }
    throw new Error(`unexpected MyShows call ${method}`);
  });
  const store = new StateStore(":memory:");
  const res = await createMyshowsAdapter().resolveTarget(
    fake.session,
    {
      imdbId: "tt1431045",
      title: "Дэдпул",
      originalTitle: "Deadpool",
      year: 2016,
    },
    store,
    CONFIG,
  );
  assert.deepEqual(res, {
    ok: true,
    ref: {
      site: "myshows",
      imdbId: "tt1431045",
      nativeKey: "film:196",
      filmId: "196",
    },
  });
  assert.deepEqual(searched, [{ source: "tmdb", query: "Deadpool" }]);
  assert.deepEqual(detailIds, [196]);
  assert.equal(store.getLink("myshows", "film:196")?.title, "Deadpool");
  store.close();

  const fallbackSearches: string[] = [];
  const fallbackDetails: number[] = [];
  const fallback = fakeMyshows((method, params) => {
    if (method === "movies.SearchExternalMovies") {
      fallbackSearches.push(params.query as string);
      if (params.query === "Original Wrong") {
        return { result: [{ id: 500, title: "Original Wrong", year: 2020 }] };
      }
      return { result: [{ id: 501, title: "Localized Right", year: 2020 }] };
    }
    if (method === "movies.GetById") {
      fallbackDetails.push(params.movieId as number);
      if (params.movieId === 500) {
        return {
          result: {
            id: 500,
            title: "Original Wrong",
            year: 2020,
            imdbId: "tt9999999",
          },
        };
      }
      if (params.movieId === 501) {
        return {
          result: {
            id: 501,
            title: "Localized Right",
            year: 2020,
            imdbId: "tt1234567",
          },
        };
      }
    }
    throw new Error(`unexpected MyShows call ${method}`);
  });
  const fallbackStore = new StateStore(":memory:");
  const fallbackRes = await createMyshowsAdapter().resolveTarget(
    fallback.session,
    {
      imdbId: "tt1234567",
      title: "Localized Right",
      originalTitle: "Original Wrong",
      year: 2020,
    },
    fallbackStore,
    CONFIG,
  );
  assert.deepEqual(fallbackRes, {
    ok: true,
    ref: {
      site: "myshows",
      imdbId: "tt1234567",
      nativeKey: "film:501",
      filmId: "501",
    },
  });
  assert.deepEqual(fallbackSearches, ["Original Wrong", "Localized Right"]);
  assert.deepEqual(fallbackDetails, [500, 501]);
  fallbackStore.close();
});

test("MyShows movie resolution inspects at most twelve candidates per title search", async () => {
  const candidates = Array.from({ length: 15 }, (_, i) => ({
    id: 1000 + i,
    title: `Decoy ${i + 1}`,
    titleOriginal: `Decoy ${i + 1}`,
    year: 1990 + i,
  }));
  let detailCalls = 0;
  const fake = fakeMyshows((method, params) => {
    if (method === "movies.SearchExternalMovies") return { result: candidates };
    if (method === "movies.GetById") {
      detailCalls += 1;
      const movieId = params.movieId as number;
      return {
        result: {
          id: movieId,
          title: "Decoy",
          year: 1990,
          imdbId: `tt${String(90000000 + movieId)}`,
        },
      };
    }
    throw new Error(`unexpected MyShows call ${method}`);
  });
  const store = new StateStore(":memory:");
  const res = await createMyshowsAdapter().resolveTarget(
    fake.session,
    { imdbId: "tt1234567", title: "Wanted Film", year: 2020 },
    store,
    CONFIG,
  );
  assert.deepEqual(res, {
    ok: false,
    reason: "no MyShows movie matched exact IMDb ID",
  });
  assert.equal(detailCalls, 12);
  assert.equal(store.getLink("myshows", "film:1000"), undefined);
  store.close();
});

test("MyShows movie resolution fails closed on missing titles and ambiguous cached links", async () => {
  const store = new StateStore(":memory:");
  const noRpc = fakeMyshows((method) => {
    throw new Error(`must not call RPC for missing title (${method})`);
  });
  assert.deepEqual(
    await createMyshowsAdapter().resolveTarget(
      noRpc.session,
      { imdbId: "tt1234567", title: "   " },
      store,
      CONFIG,
    ),
    { ok: false, reason: "no title available to search MyShows" },
  );
  assert.equal(noRpc.rpcCalls, 0);

  store.putLink({
    site: "myshows",
    siteKey: "film:960",
    imdbId: "tt0133093",
    kind: "film",
  });
  assert.deepEqual(
    await createMyshowsAdapter().resolveTarget(
      noRpc.session,
      { imdbId: "tt0133093", title: "The Matrix" },
      store,
      CONFIG,
    ),
    {
      ok: true,
      ref: {
        site: "myshows",
        imdbId: "tt0133093",
        nativeKey: "film:960",
        filmId: "960",
      },
    },
  );
  assert.equal(noRpc.rpcCalls, 0);

  store.putLink({
    site: "myshows",
    siteKey: "film:1",
    imdbId: "tt1234567",
    kind: "film",
    siteRef: { movieId: "1" },
  });
  store.putLink({
    site: "myshows",
    siteKey: "film:2",
    imdbId: "tt1234567",
    kind: "film",
    siteRef: { movieId: "2" },
  });
  assert.deepEqual(
    await createMyshowsAdapter().resolveTarget(
      noRpc.session,
      { imdbId: "tt1234567", title: "Some Film" },
      store,
      CONFIG,
    ),
    { ok: false, reason: "multiple MyShows movies matched" },
  );
  assert.equal(noRpc.rpcCalls, 0);
  store.close();
});

test("MyShows write rates movies through manage.RateMovie and rejects invalid or unconfirmed writes", async () => {
  const ok = fakeMyshows((method, params) => {
    assert.equal(method, "manage.RateMovie");
    assert.deepEqual(params, { movieId: 196, rating: 3.5 });
    return { result: true };
  });
  await createMyshowsAdapter().write(
    ok.session,
    {
      site: "myshows",
      imdbId: "tt1431045",
      nativeKey: "film:196",
      filmId: "196",
    },
    3.5,
    CONFIG,
  );
  const call = ok.calls.find((item) => item.url.endsWith("/v3/rpc/"));
  assert.equal(call?.method, "POST");
  assert.equal(call?.headers?.Authorization2, "Bearer tok-1");
  assert.equal(JSON.parse(call?.body ?? "{}").method, "manage.RateMovie");

  const rejected = fakeMyshows(() => ({ result: false }));
  await assert.rejects(
    createMyshowsAdapter().write(
      rejected.session,
      {
        site: "myshows",
        imdbId: "tt1431045",
        nativeKey: "film:196",
        filmId: "196",
      },
      4,
      CONFIG,
    ),
    (error: unknown) =>
      error instanceof SiteError &&
      error.kind === "rejected" &&
      /did not confirm rating 4 for movie 196/.test(error.message),
  );

  const invalid = fakeMyshows(() => {
    throw new Error("must not call RPC");
  });
  await assert.rejects(
    createMyshowsAdapter().write(
      invalid.session,
      {
        site: "myshows",
        imdbId: "tt1431045",
        nativeKey: "film:196",
        filmId: "196",
      },
      3.25,
      CONFIG,
    ),
    SiteError,
  );
  await assert.rejects(
    createMyshowsAdapter().write(
      invalid.session,
      { site: "myshows", imdbId: "tt1431045", nativeKey: "film:bad" },
      4,
      CONFIG,
    ),
    (error: unknown) =>
      error instanceof SiteError && /no numeric movie id/.test(error.message),
  );
  await assert.rejects(
    createMyshowsAdapter().write(
      invalid.session,
      { site: "myshows", imdbId: "tt1431045", nativeKey: "movie:196" },
      4,
      CONFIG,
    ),
    SiteError,
  );
});
