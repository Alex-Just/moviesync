import test from "node:test";
import assert from "node:assert/strict";
import { SiteError } from "../src/errors.ts";
import {
  extractMyshowsLogin,
  normalizeMyshowsImdbId,
  parseMyshowsShowDetail,
  parseMyshowsShowStatuses,
} from "../src/sites/myshows-parse.ts";

test("normalizeMyshowsImdbId pads numeric MyShows IDs to canonical tt IDs", () => {
  assert.equal(normalizeMyshowsImdbId(108778), "tt0108778");
  assert.equal(normalizeMyshowsImdbId(3743822), "tt3743822");
  assert.equal(normalizeMyshowsImdbId(11198330), "tt11198330");
  assert.equal(normalizeMyshowsImdbId("tt0108778"), "tt0108778");
  assert.equal(normalizeMyshowsImdbId(0), undefined);
  assert.equal(normalizeMyshowsImdbId(null), undefined);
  assert.equal(normalizeMyshowsImdbId("not-an-id"), undefined);
});

test("parseMyshowsShowStatuses validates ids and whole-star ratings", () => {
  const rows = parseMyshowsShowStatuses([
    { showId: 42924, watchStatus: "watching", rating: 5 },
    { showId: "64915", rating: 3 },
    { showId: 1, watchStatus: "later" },
    { showId: 2, rating: null },
  ]);
  assert.deepEqual(rows, [
    { showId: "42924", rating: 5 },
    { showId: "64915", rating: 3 },
    { showId: "1", rating: 0 },
    { showId: "2", rating: 0 },
  ]);
  assert.throws(() => parseMyshowsShowStatuses({}), SiteError);
  assert.throws(() => parseMyshowsShowStatuses([null]), SiteError);
  assert.throws(
    () => parseMyshowsShowStatuses([{ showId: 1, rating: 6 }]),
    (error: unknown) =>
      error instanceof SiteError && /invalid rating/i.test(error.message),
  );
  assert.throws(
    () => parseMyshowsShowStatuses([{ showId: 1, rating: 3.5 }]),
    SiteError,
  );
  assert.throws(
    () => parseMyshowsShowStatuses([{ showId: 0, rating: 3 }]),
    SiteError,
  );
});

test("parseMyshowsShowDetail extracts show metadata and IMDb ID fallback", () => {
  assert.deepEqual(
    parseMyshowsShowDetail({
      id: 42924,
      title: "Fear the Walking Dead",
      titleOriginal: "Fear the Walking Dead",
      year: 2015,
      imdbId: 3743822,
      imdbUrl: "https://www.imdb.com/title/tt3743822/",
    }),
    {
      showId: "42924",
      imdbId: "tt3743822",
      title: "Fear the Walking Dead",
      originalTitle: "Fear the Walking Dead",
      year: 2015,
    },
  );
  assert.deepEqual(
    parseMyshowsShowDetail({
      id: 12,
      title: "Older Show",
      imdbId: 0,
      imdbUrl: "https://www.imdb.com/title/tt0108778/",
    }),
    {
      showId: "12",
      imdbId: "tt0108778",
      title: "Older Show",
    },
  );
  assert.deepEqual(parseMyshowsShowDetail({ id: 5, imdbId: 0 }), {
    showId: "5",
  });
  assert.throws(() => parseMyshowsShowDetail(null), SiteError);
  assert.throws(() => parseMyshowsShowDetail({ title: "No Id" }), SiteError);
});

test("extractMyshowsLogin reads the current profile login", () => {
  assert.equal(
    extractMyshowsLogin({ id: 123, user: { login: "Cinephile" } }),
    "Cinephile",
  );
  assert.equal(extractMyshowsLogin({ user: {} }), undefined);
  assert.equal(extractMyshowsLogin(null), undefined);
});
