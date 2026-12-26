import test from "node:test";
import assert from "node:assert/strict";
import type { ChromeSession } from "../src/browser.ts";
import type { Config } from "../src/config.ts";
import { SiteError } from "../src/errors.ts";
import { createLetterboxdAdapter } from "../src/sites/letterboxd.ts";
import { StateStore } from "../src/state.ts";

const CONFIG: Config = {
  critickerUsername: "sample_criticker",
  imdbUserId: "ur12345678",
  kinopoiskUserId: "1234567",
  letterboxdUsername: "sample_user",
  movielensUsername: "sample_movielens",
  myshowsUsername: "sample_myshows",
};

function item(
  filmId: string,
  rating: number,
  name = "Some Film (2000)",
): string {
  return `<li class="griditem"><div data-item-slug="film-${filmId}" data-item-name="${name}" data-postered-identifier="{&quot;uid&quot;:&quot;film:${filmId}&quot;}"></div><span class="rating rated-${rating}"></span></li>`;
}

function listing(html: string, lastPage?: number): string {
  const pagination =
    lastPage === undefined
      ? ""
      : `<a href="/sample_user/films/by/rating/page/${lastPage}/">${lastPage}</a>`;
  return `<html><body><ul>${html}</ul>${pagination}</body></html>`;
}

function filmPage(imdbId: string): string {
  return `<html><body><a href="http://www.imdb.com/title/${imdbId}/maindetails">IMDb</a></body></html>`;
}

function fakeSession(
  firstPageHtml: string,
  respond: (url: string) => { status: number; text: string },
): { session: ChromeSession; calls: string[] } {
  const calls: string[] = [];
  const page = {
    title: async () => "Letterboxd",
    url: () => "https://letterboxd.com/sample_user/films/by/rating/",
    waitForLoadState: async () => {},
    content: async () => firstPageHtml,
    waitForTimeout: async () => {},
    evaluate: async (_fn: unknown, payload: { url: string }) => {
      calls.push(payload.url);
      const res = respond(payload.url);
      return {
        status: res.status,
        url: payload.url,
        contentType: "text/html",
        text: res.text,
      };
    },
  };
  return {
    session: { pageFor: async () => page } as unknown as ChromeSession,
    calls,
  };
}

test("Letterboxd read aborts on a film-page 404 instead of planning from an incomplete snapshot", async () => {
  const { session } = fakeSession(listing(item("1", 8)), (url) => {
    if (url.includes("/page/2/")) return { status: 404, text: "Not found" };
    return { status: 404, text: "Film page not found" };
  });
  const store = new StateStore(":memory:");
  await assert.rejects(
    createLetterboxdAdapter().read(session, CONFIG, store),
    (error: unknown) =>
      error instanceof SiteError && /film page/i.test(error.message),
  );
  store.close();
});

test("Letterboxd read preserves conflicting duplicate scores, strips the year and resolves one IMDb ID", async () => {
  const { session } = fakeSession(
    listing(
      item("1", 8, "Some Film (2000)") + item("1", 9, "Some Film (2000)"),
    ),
    (url) => {
      if (url.includes("/page/2/")) return { status: 404, text: "Not found" };
      if (url.includes("/film/film-1/"))
        return { status: 200, text: filmPage("tt0000001") };
      throw new Error(`unexpected URL ${url}`);
    },
  );
  const store = new StateStore(":memory:");
  const snap = await createLetterboxdAdapter().read(session, CONFIG, store);
  assert.equal(snap.ratedRows.length, 2);
  assert.deepEqual(
    snap.ratedRows.map((r) => r.normalized),
    [8, 9],
  );
  assert.equal(snap.ratedRows[0]?.title, "Some Film");
  assert.equal(snap.ratedRows[0]?.year, 2000);
  assert.equal(snap.ratedRows[0]?.imdbId, "tt0000001");
  assert.equal(snap.ratedRows[1]?.imdbId, "tt0000001");
  assert.equal(snap.filmsByImdb.get("tt0000001")?.length, 2);
  assert.equal(snap.nativeKeys.size, 1);
  store.close();
});

test("Letterboxd read aborts when an explicit page repeats earlier films", async () => {
  const repeated = listing(item("1", 8), 2);
  const { session } = fakeSession(repeated, (url) => {
    if (url.includes("/page/2/")) return { status: 200, text: repeated };
    throw new Error(`unexpected URL ${url}`);
  });
  const store = new StateStore(":memory:");
  await assert.rejects(
    createLetterboxdAdapter().read(session, CONFIG, store),
    (error: unknown) =>
      error instanceof SiteError && /repeated|incomplete/i.test(error.message),
  );
  store.close();
});

test("Letterboxd read recovers from a fetch challenge by loading the listing page in the browser tab", async () => {
  const page1 = listing(item("1", 8), 2);
  const page2 = listing(item("2", 6));
  const page2Url = "https://letterboxd.com/sample_user/films/by/rating/page/2/";
  let currentUrl = "https://letterboxd.com/sample_user/films/by/rating/";
  let currentContent = page1;
  let challenged = true;
  const pageForCalls: string[] = [];
  const page = {
    title: async () =>
      challenged && currentUrl === page2Url ? "Just a moment..." : "Letterboxd",
    url: () => currentUrl,
    waitForLoadState: async () => {},
    content: async () => currentContent,
    waitForTimeout: async () => {},
    evaluate: async (_fn: unknown, payload: { url: string }) => {
      if (payload.url === page2Url) {
        if (challenged) {
          return {
            status: 403,
            url: payload.url,
            contentType: "text/html",
            text: "<html><head><title>Just a moment...</title></head></html>",
          };
        }
        return {
          status: 200,
          url: payload.url,
          contentType: "text/html",
          text: page2,
        };
      }
      const film = payload.url.match(/\/film\/film-(\d+)\/$/)?.[1];
      if (film)
        return {
          status: 200,
          url: payload.url,
          contentType: "text/html",
          text: filmPage(`tt000000${film}`),
        };
      throw new Error(`unexpected URL ${payload.url}`);
    },
  };
  const session = {
    pageFor: async (_site: string, url: string) => {
      pageForCalls.push(url);
      if (url === page2Url) {
        // The browser tab completes the human check and renders the real listing.
        currentUrl = url;
        currentContent = page2;
        challenged = false;
      }
      return page;
    },
  } as unknown as ChromeSession;
  const store = new StateStore(":memory:");
  const snap = await createLetterboxdAdapter().read(session, CONFIG, store);
  assert.ok(
    pageForCalls.some((url) => url === page2Url),
    "should navigate the tab to the challenged listing page",
  );
  assert.deepEqual([...snap.filmsByImdb.keys()].sort(), [
    "tt0000001",
    "tt0000002",
  ]);
  store.close();
});

function fakeWriteSession(
  reply: (body: string) => { status: number; text: string },
): {
  session: ChromeSession;
  calls: { url: string; body: string; headers: Record<string, string> }[];
} {
  const calls: {
    url: string;
    body: string;
    headers: Record<string, string>;
  }[] = [];
  const page = {
    url: () => "https://letterboxd.com/film/some-film/",
    evaluate: async (
      _fn: unknown,
      arg?: {
        url?: string;
        method?: string;
        headers?: Record<string, string>;
        body?: string;
      },
    ) => {
      if (!arg || typeof arg.url !== "string") return "test-csrf";
      calls.push({
        url: arg.url,
        body: arg.body ?? "",
        headers: arg.headers ?? {},
      });
      const res = reply(arg.body ?? "");
      return {
        status: res.status,
        url: arg.url,
        contentType: "application/json",
        text: res.text,
      };
    },
  };
  return {
    session: { ensureTab: async () => page } as unknown as ChromeSession,
    calls,
  };
}

test("Letterboxd write sends ratings on the integer half-star form scale", async () => {
  for (const [stars, expected] of [
    [0.5, 1],
    [2.5, 5],
    [5, 10],
  ] as const) {
    const { session, calls } = fakeWriteSession(() => ({
      status: 200,
      text: JSON.stringify({ result: true, rating: expected }),
    }));
    const store = new StateStore(":memory:");
    await createLetterboxdAdapter().write(
      session,
      {
        site: "letterboxd",
        imdbId: "tt0000001",
        nativeKey: "film:1",
        filmId: "1",
        slug: "some-film",
      },
      stars,
      CONFIG,
    );
    assert.equal(calls.length, 1);
    assert.match(
      calls[0]!.body,
      new RegExp(`(?:^|&)rating=${expected}(?:&|$)`),
    );
    assert.equal(calls[0]!.headers["x-csrf-token"], "test-csrf");
    assert.match(calls[0]!.url, /\/s\/film:1\/rate\/$/);
    store.close();
  }
});

test("Letterboxd write rejects a response that confirms a different stored rating", async () => {
  const { session } = fakeWriteSession(() => ({
    status: 200,
    text: JSON.stringify({ result: true, rating: 5 }),
  }));
  const store = new StateStore(":memory:");
  await assert.rejects(
    createLetterboxdAdapter().write(
      session,
      {
        site: "letterboxd",
        imdbId: "tt0000001",
        nativeKey: "film:1",
        filmId: "1",
        slug: "some-film",
      },
      5,
      CONFIG,
    ),
    (error: unknown) =>
      error instanceof SiteError &&
      /stored rating 5 instead of 10/.test(error.message),
  );
  store.close();
});

function fakeIdentitySession(
  results: { loggedIn: boolean; username: string | null }[],
): { session: ChromeSession; pageForCalls: number } {
  let index = 0;
  const state = { pageForCalls: 0 };
  const page = {
    title: async () => "Letterboxd",
    url: () => "https://letterboxd.com/",
    waitForTimeout: async () => {},
    evaluateFixed: async () => {
      const result = results[Math.min(index, results.length - 1)];
      index += 1;
      return result;
    },
  };
  return {
    session: {
      pageFor: async () => {
        state.pageForCalls += 1;
        return page;
      },
    } as unknown as ChromeSession,
    get pageForCalls() {
      return state.pageForCalls;
    },
  };
}

test("Letterboxd identity retries while the home page hydrates the logged-in session", async () => {
  const fake = fakeIdentitySession([
    { loggedIn: false, username: null },
    { loggedIn: true, username: "sample_user" },
  ]);
  const result = await createLetterboxdAdapter().checkIdentity(
    fake.session,
    CONFIG,
  );
  assert.deepEqual(result, { ok: true, observed: "sample_user" });
  assert.equal(fake.pageForCalls, 2);
});

test("Letterboxd identity fails closed after bounded retries and returns immediately for a wrong account", async () => {
  const loggedOut = fakeIdentitySession([{ loggedIn: false, username: null }]);
  assert.deepEqual(
    await createLetterboxdAdapter().checkIdentity(loggedOut.session, CONFIG),
    { ok: false, reason: "not_logged_in" },
  );
  assert.equal(loggedOut.pageForCalls, 3);

  const wrong = fakeIdentitySession([
    { loggedIn: true, username: "someone_else" },
  ]);
  assert.deepEqual(
    await createLetterboxdAdapter().checkIdentity(wrong.session, CONFIG),
    { ok: false, reason: "wrong_account", observed: "someone_else" },
  );
  assert.equal(wrong.pageForCalls, 1);
});
