import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ChromeSession } from "../src/browser.ts";
import type { Config } from "../src/config.ts";
import { createCritickerAdapter } from "../src/sites/criticker.ts";
import { StateStore } from "../src/state.ts";

const searchHtml = readFileSync(
  path.join(import.meta.dirname, "fixtures", "criticker-search.html"),
  "utf8",
);
const CONFIG: Config = {
  critickerUsername: "sample_criticker",
  imdbUserId: "ur12345678",
  kinopoiskUserId: "1234567",
  letterboxdUsername: "sample_user",
  movielensUsername: "sample_movielens",
  myshowsUsername: "sample_myshows",
};

function fakeSession(pages: Record<string, { status: number; text: string }>): {
  session: ChromeSession;
  calls: string[];
} {
  const calls: string[] = [];
  const page = {
    evaluate: async (
      _fn: unknown,
      payload: { url?: string; method?: string; headers?: unknown },
    ) => {
      const url = payload.url ?? "";
      calls.push(url);
      const matchKey = Object.keys(pages).find((key) => url.includes(key));
      const res = matchKey
        ? pages[matchKey]!
        : { status: 404, text: "not found" };
      return {
        status: res.status,
        url,
        contentType: "text/html",
        text: res.text,
      };
    },
  };
  return {
    session: { ensureTab: async () => page } as unknown as ChromeSession,
    calls,
  };
}

test("Criticker TV target lookup verifies the /tv/ page and caches a TV link", async () => {
  const { session, calls } = fakeSession({
    "type=films": { status: 200, text: searchHtml },
    "criticker.com/tv/Lilyhammer/": {
      status: 200,
      text: '<html><body><a href="https://www.imdb.com/title/tt1958961/">IMDb</a><button data-titleid="110460">Rate</button></body></html>',
    },
  });
  const store = new StateStore(":memory:");
  const result = await createCritickerAdapter().resolveTarget(
    session,
    { imdbId: "tt1958961", title: "Lilyhammer", year: 2012, kind: "tv" },
    store,
    CONFIG,
  );
  assert.deepEqual(result, {
    ok: true,
    ref: {
      site: "criticker",
      imdbId: "tt1958961",
      nativeKey: "/tv/lilyhammer/",
      titleId: "110460",
      url: "https://www.criticker.com/tv/Lilyhammer/",
    },
  });
  assert.deepEqual(
    calls.filter((url) => url.includes("criticker.com/tv/")),
    ["https://www.criticker.com/tv/Lilyhammer/"],
  );
  const link = store.getLink("criticker", "/tv/lilyhammer/");
  assert.equal(link?.kind, "tv");
  assert.equal(link?.imdbId, "tt1958961");
  assert.equal(link?.siteRef?.titleId, "110460");
  store.close();
});

test("Criticker TV target lookup fails closed with a TV-specific reason", async () => {
  const { session } = fakeSession({
    "type=films": { status: 200, text: searchHtml },
    "criticker.com/tv/Lilyhammer/": {
      status: 200,
      text: '<html><body><a href="https://www.imdb.com/title/tt9999999/">IMDb</a><button data-titleid="110460">Rate</button></body></html>',
    },
  });
  const store = new StateStore(":memory:");
  const result = await createCritickerAdapter().resolveTarget(
    session,
    { imdbId: "tt1958961", title: "Lilyhammer", year: 2012, kind: "tv" },
    store,
    CONFIG,
  );
  assert.deepEqual(result, {
    ok: false,
    reason: "no Criticker TV show matched exact IMDb ID",
  });
  assert.equal(store.getLink("criticker", "/tv/lilyhammer/"), undefined);
  store.close();
});
