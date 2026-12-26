import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ChromeSession } from "../src/browser.ts";
import type { Config } from "../src/config.ts";
import { SiteError } from "../src/errors.ts";
import { createMovielensAdapter } from "../src/sites/movielens.ts";
import { StateStore } from "../src/state.ts";

const CONFIG: Config = {
  critickerUsername: "sample_criticker",
  imdbUserId: "ur12345678",
  kinopoiskUserId: "1234567",
  letterboxdUsername: "sample_user",
  movielensUsername: "sample_movielens",
  myshowsUsername: "sample_myshows",
};
const ratingsCsv = readFileSync(
  path.join(import.meta.dirname, "fixtures", "movielens-ratings.csv"),
  "utf8",
);

function exploreJson(
  matches: { movieId: number; imdbMovieId: string; title: string }[],
): string {
  return JSON.stringify({
    status: "success",
    data: {
      searchResults: matches.map((match) => ({
        movieId: match.movieId,
        movie: {
          movieId: match.movieId,
          imdbMovieId: match.imdbMovieId,
          title: match.title,
          releaseYear: "1994",
        },
      })),
    },
  });
}

function fakeSession(
  respond: (input: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }) => { status: number; text: string; contentType?: string },
) {
  const calls: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }[] = [];
  const page = {
    title: async () => "MovieLens",
    url: () => "https://movielens.org/profile",
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
    content: async () => "<html></html>",
    evaluate: async (
      _fn: unknown,
      payload: {
        url: string;
        method?: string;
        headers?: Record<string, string>;
        body?: string;
      },
    ) => {
      calls.push(payload);
      const res = respond(payload);
      return {
        status: res.status,
        url: payload.url,
        contentType: res.contentType ?? "application/json",
        text: res.text,
      };
    },
  };
  return {
    session: {
      pageFor: async () => page,
      ensureTab: async () => page,
    } as unknown as ChromeSession,
    calls,
  };
}

test("MovieLens identity accepts the configured account and rejects wrong or missing sessions", async () => {
  const ok = fakeSession(() => ({
    status: 200,
    text: JSON.stringify({
      data: { account: { userName: "Sample_MovieLens" } },
    }),
  }));
  assert.deepEqual(
    await createMovielensAdapter().checkIdentity(ok.session, CONFIG),
    { ok: true, observed: "Sample_MovieLens" },
  );

  const wrong = fakeSession(() => ({
    status: 200,
    text: JSON.stringify({ data: { account: { userName: "someone_else" } } }),
  }));
  assert.deepEqual(
    await createMovielensAdapter().checkIdentity(wrong.session, CONFIG),
    { ok: false, reason: "wrong_account", observed: "someone_else" },
  );

  const loggedOut = fakeSession(() => ({ status: 401, text: "Unauthorized" }));
  assert.deepEqual(
    await createMovielensAdapter().checkIdentity(loggedOut.session, CONFIG),
    { ok: false, reason: "not_logged_in" },
  );
});

test("MovieLens read fetches the ratings export and fails closed on a login page", async () => {
  const { session, calls } = fakeSession(() => ({
    status: 200,
    text: ratingsCsv,
    contentType: "text/csv",
  }));
  const store = new StateStore(":memory:");
  const snap = await createMovielensAdapter().read(session, CONFIG, store);
  assert.equal(
    calls[0]?.url,
    "https://movielens.org/api/users/me/movielens-ratings.csv",
  );
  assert.equal(snap.ratedRows.length, 3);
  assert.equal(snap.filmsByImdb.get("tt0111161")?.[0]?.normalized, 10);

  const loginPage = fakeSession(() => ({
    status: 200,
    text: "<!doctype html><html><body>sign in</body></html>",
    contentType: "text/html",
  }));
  await assert.rejects(
    createMovielensAdapter().read(loginPage.session, CONFIG, store),
    (error: unknown) =>
      error instanceof SiteError &&
      error.kind === "auth" &&
      /login page/i.test(error.message),
  );
  store.close();
});

test("MovieLens target lookup verifies exact IMDb ID from explore results and caches the link", async () => {
  const { session, calls } = fakeSession(() => ({
    status: 200,
    text: exploreJson([
      { movieId: 123, imdbMovieId: "9999999", title: "Wrong Film" },
      {
        movieId: 318,
        imdbMovieId: "0111161",
        title: "The Shawshank Redemption",
      },
    ]),
  }));
  const store = new StateStore(":memory:");
  const adapter = createMovielensAdapter();
  const film = {
    imdbId: "tt0111161",
    title: "The Shawshank Redemption",
    originalTitle: "The Shawshank Redemption",
    year: 1994,
  };
  const first = await adapter.resolveTarget(session, film, store, CONFIG);
  assert.deepEqual(first, {
    ok: true,
    ref: {
      site: "movielens",
      imdbId: "tt0111161",
      nativeKey: "318",
      filmId: "318",
    },
  });
  assert.equal(calls.length, 1);
  assert.match(
    calls[0]!.url,
    /\/api\/movies\/explore\?q=The\+Shawshank\+Redemption&num=50$/,
  );
  const link = store.getLink("movielens", "318");
  assert.equal(link?.imdbId, "tt0111161");
  assert.equal(link?.kind, "film");
  assert.equal(link?.siteRef?.movieId, "318");
  assert.equal(link?.tmdbId, undefined);

  const cached = await adapter.resolveTarget(session, film, store, CONFIG);
  assert.deepEqual(cached, first);
  assert.equal(calls.length, 1);
  store.close();
});

test("MovieLens target lookup fails closed for no match, ambiguity and TV", async () => {
  const store = new StateStore(":memory:");
  const film = { imdbId: "tt0111161", title: "The Shawshank Redemption" };

  const none = fakeSession(() => ({
    status: 200,
    text: exploreJson([{ movieId: 1, imdbMovieId: "0000001", title: "Other" }]),
  }));
  assert.deepEqual(
    await createMovielensAdapter().resolveTarget(
      none.session,
      film,
      store,
      CONFIG,
    ),
    { ok: false, reason: "no MovieLens film matched exact IMDb ID" },
  );
  assert.equal(none.calls.length, 1);

  const ambiguous = fakeSession(() => ({
    status: 200,
    text: exploreJson([
      { movieId: 1, imdbMovieId: "0111161", title: "One" },
      { movieId: 2, imdbMovieId: "0111161", title: "Two" },
    ]),
  }));
  assert.deepEqual(
    await createMovielensAdapter().resolveTarget(
      ambiguous.session,
      film,
      store,
      CONFIG,
    ),
    { ok: false, reason: "multiple MovieLens films matched" },
  );

  const tv = fakeSession(() => {
    throw new Error("must not fetch for TV");
  });
  assert.deepEqual(
    await createMovielensAdapter().resolveTarget(
      tv.session,
      { ...film, kind: "tv" },
      store,
      CONFIG,
    ),
    { ok: false, reason: "MovieLens does not support TV" },
  );
  assert.equal(tv.calls.length, 0);
  store.close();
});

test("MovieLens write fetches the prediction, posts stars and reports rejections", async () => {
  const ok = fakeSession((input) => {
    if (input.url === "https://movielens.org/api/movies/318") {
      return {
        status: 200,
        text: JSON.stringify({
          status: "success",
          data: { movieDetails: { movieUserData: { prediction: 4.25 } } },
        }),
      };
    }
    return {
      status: 200,
      text: JSON.stringify({ status: "success", data: { numRatings: 487 } }),
    };
  });
  const store = new StateStore(":memory:");
  await createMovielensAdapter().write(
    ok.session,
    { site: "movielens", imdbId: "tt0111161", nativeKey: "318", filmId: "318" },
    4.5,
    CONFIG,
  );
  assert.equal(ok.calls.length, 2);
  assert.equal(ok.calls[0]?.url, "https://movielens.org/api/movies/318");
  const call = ok.calls[1]!;
  assert.equal(call.url, "https://movielens.org/api/users/me/ratings");
  assert.equal(call.method, "POST");
  assert.equal(call.headers?.["content-type"], "application/json");
  assert.deepEqual(JSON.parse(call.body ?? "{}"), {
    movieId: 318,
    rating: 4.5,
    predictedRating: 4.25,
    previousRating: null,
  });

  const fallback = fakeSession((input) => {
    if (input.url === "https://movielens.org/api/movies/318") {
      return {
        status: 200,
        text: JSON.stringify({ status: "success", data: { movieDetails: {} } }),
      };
    }
    return {
      status: 200,
      text: JSON.stringify({ status: "success", data: { numRatings: 487 } }),
    };
  });
  await createMovielensAdapter().write(
    fallback.session,
    { site: "movielens", imdbId: "tt0111161", nativeKey: "318", filmId: "318" },
    4.5,
    CONFIG,
  );
  assert.equal(
    (JSON.parse(fallback.calls[1]?.body ?? "{}") as { predictedRating: number })
      .predictedRating,
    4.5,
  );

  const rejected = fakeSession((input) => {
    if (input.url === "https://movielens.org/api/movies/318") {
      return {
        status: 200,
        text: JSON.stringify({
          data: { movieDetails: { movieUserData: { prediction: 3.5 } } },
        }),
      };
    }
    return {
      status: 200,
      text: JSON.stringify({ status: "error", message: "rating rejected" }),
    };
  });
  await assert.rejects(
    createMovielensAdapter().write(
      rejected.session,
      {
        site: "movielens",
        imdbId: "tt0111161",
        nativeKey: "318",
        filmId: "318",
      },
      4.5,
      CONFIG,
    ),
    (error: unknown) =>
      error instanceof SiteError &&
      error.kind === "rejected" &&
      /rating rejected/.test(error.message),
  );
  store.close();
});
