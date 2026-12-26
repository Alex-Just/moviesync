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
        rpcCalls += 1;
        const body = JSON.parse(payload.body ?? "{}") as {
          id: number;
          method: string;
          params: Record<string, unknown>;
        };
        const reply = handler(body.method, body.params, rpcCalls);
        if (reply.httpStatus !== undefined) {
          return {
            status: reply.httpStatus,
            url: payload.url,
            contentType: reply.contentType ?? "text/html",
            text: reply.text ?? "<html>error</html>",
          };
        }
        const envelope = reply.error
          ? { jsonrpc: "2.0", id: body.id, error: reply.error }
          : { jsonrpc: "2.0", id: body.id, result: reply.result };
        return {
          status: 200,
          url: payload.url,
          contentType: "application/json",
          text: JSON.stringify(envelope),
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
          { showId: 64915, watchStatus: "watching", rating: 3 },
          { showId: 77, watchStatus: "finished", rating: 4 },
        ],
      };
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
      ["show:64915", 6, "tt11198330"],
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
  const rpcCalls = fake.calls.filter((call) => call.url.endsWith("/v3/rpc/"));
  assert.equal(rpcCalls.length, 3);
  assert.equal(
    rpcCalls.filter(
      (call) => JSON.parse(call.body ?? "{}").method === "shows.GetById",
    ).length,
    2,
  );
  assert.equal(rpcCalls[0]?.headers?.Authorization2, "Bearer tok-1");
  assert.equal(rpcCalls[0]?.headers?.["x-apisrv-sql"], "true");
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
  const filmOnly = fakeMyshows(() => {
    throw new Error("must not call RPC for a film target");
  });
  assert.deepEqual(
    await createMyshowsAdapter().resolveTarget(
      filmOnly.session,
      { ...film, kind: undefined },
      stores,
      CONFIG,
    ),
    { ok: false, reason: "MyShows sync supports TV shows only" },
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
      3.5,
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
