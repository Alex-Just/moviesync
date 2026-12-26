import test from "node:test";
import assert from "node:assert/strict";
import type { ChromeSession } from "../src/browser.ts";
import type { Config } from "../src/config.ts";
import { SiteError } from "../src/errors.ts";
import { createImdbAdapter } from "../src/sites/imdb.ts";
import { StateStore } from "../src/state.ts";

const CONFIG: Config = {
  critickerUsername: "sample_criticker",
  imdbUserId: "ur12345678",
  kinopoiskUserId: "1234567",
  letterboxdUsername: "sample_user",
  movielensUsername: "sample_movielens",
  myshowsUsername: "sample_myshows",
};

function ratingsPage(
  total: number,
  entries: { id: string; rating: number }[],
): string {
  const dom = entries
    .map(
      ({ id, rating }) =>
        `<li class="ipc-metadata-list-summary-item"><a href="/title/${id}/"></a><button class="ipc-rate-button"><span class="ipc-rating-star--rating">${rating}</span></button></li>`,
    )
    .join("");
  const edges = [...new Set(entries.map((entry) => entry.id))].map((id) => ({
    node: {
      title: { id, titleText: { text: id }, titleType: { id: "movie" } },
    },
  }));
  const data = {
    props: {
      pageProps: {
        totalItems: total,
        mainColumnData: { advancedTitleSearch: { total, edges } },
      },
    },
  };
  return `<html><head><title>IMDb ratings</title></head><body><ul>${dom}</ul><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
}

function fakeSession(pages: Record<number, string>): ChromeSession {
  return {
    pageFor: async (_site: string, url: string) => {
      const pageNo = Number(new URL(url).searchParams.get("page") ?? "1");
      const html = pages[pageNo];
      if (html === undefined) throw new Error(`unexpected IMDb page ${pageNo}`);
      return {
        title: async () => "IMDb ratings",
        url: () => url,
        waitForLoadState: async () => {},
        content: async () => html,
        waitForTimeout: async () => {},
      };
    },
  } as unknown as ChromeSession;
}

test("IMDb adapter preserves conflicting duplicates across pages and collapses identical ones", async () => {
  const store = new StateStore(":memory:");
  const conflicting = await createImdbAdapter().read(
    fakeSession({
      1: ratingsPage(2, [{ id: "tt1", rating: 8 }]),
      2: ratingsPage(2, [
        { id: "tt1", rating: 9 },
        { id: "tt2", rating: 7 },
      ]),
    }),
    CONFIG,
    store,
  );
  assert.deepEqual(
    conflicting.ratedRows.map((row) => [row.imdbId, row.normalized]),
    [
      ["tt1", 8],
      ["tt1", 9],
      ["tt2", 7],
    ],
  );
  assert.deepEqual(
    conflicting.filmsByImdb.get("tt1")?.map((row) => row.normalized),
    [8, 9],
  );
  assert.deepEqual(
    conflicting.filmsByImdb.get("tt2")?.map((row) => row.normalized),
    [7],
  );
  assert.equal(conflicting.nativeKeys.size, 2);

  const identical = await createImdbAdapter().read(
    fakeSession({
      1: ratingsPage(2, [{ id: "tt1", rating: 8 }]),
      2: ratingsPage(2, [
        { id: "tt1", rating: 8 },
        { id: "tt2", rating: 7 },
      ]),
    }),
    CONFIG,
    store,
  );
  assert.deepEqual(
    identical.ratedRows.map((row) => [row.imdbId, row.normalized]),
    [
      ["tt1", 8],
      ["tt2", 7],
    ],
  );
  store.close();
});

test("IMDb adapter rejects a repeated page instead of silently returning a partial library", async () => {
  const store = new StateStore(":memory:");
  await assert.rejects(
    createImdbAdapter().read(
      fakeSession({
        1: ratingsPage(2, [{ id: "tt1", rating: 8 }]),
        2: ratingsPage(2, [{ id: "tt1", rating: 8 }]),
      }),
      CONFIG,
      store,
    ),
    (error: unknown) =>
      error instanceof SiteError && /incomplete/i.test(error.message),
  );
  store.close();
});
