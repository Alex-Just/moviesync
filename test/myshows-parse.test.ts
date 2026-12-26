import test from "node:test";
import assert from "node:assert/strict";
import { SiteError } from "../src/errors.ts";
import {
  extractMyshowsLogin,
  normalizeMyshowsImdbId,
  parseMyshowsMovieDetail,
  parseMyshowsMovieSearch,
  parseMyshowsMovieStatuses,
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

test("parseMyshowsShowStatuses validates ids and half-star ratings", () => {
  const rows = parseMyshowsShowStatuses([
    { showId: 42924, watchStatus: "watching", rating: 5 },
    { showId: "64915", rating: 3.5 },
    { showId: 3, rating: 0.5 },
    { showId: 1, watchStatus: "later" },
    { showId: 2, rating: null },
  ]);
  assert.deepEqual(rows, [
    { showId: "42924", rating: 5 },
    { showId: "64915", rating: 3.5 },
    { showId: "3", rating: 0.5 },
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
    () => parseMyshowsShowStatuses([{ showId: 1, rating: 3.25 }]),
    SiteError,
  );
  assert.throws(
    () => parseMyshowsShowStatuses([{ showId: 1, rating: -0.5 }]),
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

test("parseMyshowsMovieStatuses validates movie ids and half-star ratings", () => {
  const rows = parseMyshowsMovieStatuses([
    { id: 196, watchStatus: "finished", rating: 4.5 },
    { movieId: "589", rating: 3 },
    { id: 4, rating: 0.5 },
    { id: 1, watchStatus: "later" },
    { movieId: 2, rating: null },
  ]);
  assert.deepEqual(rows, [
    { movieId: "196", rating: 4.5 },
    { movieId: "589", rating: 3 },
    { movieId: "4", rating: 0.5 },
    { movieId: "1", rating: 0 },
    { movieId: "2", rating: 0 },
  ]);
  assert.throws(() => parseMyshowsMovieStatuses({}), SiteError);
  assert.throws(() => parseMyshowsMovieStatuses([null]), SiteError);
  assert.throws(
    () => parseMyshowsMovieStatuses([{ id: 1, rating: 6 }]),
    (error: unknown) =>
      error instanceof SiteError && /invalid rating/i.test(error.message),
  );
  assert.throws(
    () => parseMyshowsMovieStatuses([{ id: 1, rating: 2.25 }]),
    SiteError,
  );
  assert.throws(
    () => parseMyshowsMovieStatuses([{ id: 1, rating: 5.5 }]),
    SiteError,
  );
  assert.throws(
    () => parseMyshowsMovieStatuses([{ id: 0, rating: 3 }]),
    SiteError,
  );
});

test("parseMyshowsMovieDetail reads movie metadata and canonical IMDb IDs", () => {
  assert.deepEqual(
    parseMyshowsMovieDetail({
      id: 196,
      title: "Deadpool",
      titleOriginal: "Deadpool",
      year: 2016,
      imdbId: "tt1431045",
      imdbUrl: "https://www.imdb.com/title/tt1431045/",
    }),
    {
      movieId: "196",
      imdbId: "tt1431045",
      title: "Deadpool",
      originalTitle: "Deadpool",
      year: 2016,
    },
  );
  assert.deepEqual(
    parseMyshowsMovieDetail({
      id: 12,
      title: " No IMDb Movie ",
      imdbId: "",
      imdbUrl: "https://www.imdb.com/title/tt0133093/",
    }),
    {
      movieId: "12",
      imdbId: "tt0133093",
      title: "No IMDb Movie",
    },
  );
  assert.deepEqual(parseMyshowsMovieDetail({ id: 5, imdbId: null }), {
    movieId: "5",
  });
  assert.throws(() => parseMyshowsMovieDetail(null), SiteError);
  assert.throws(() => parseMyshowsMovieDetail({ title: "No Id" }), SiteError);
});

test("parseMyshowsMovieSearch validates candidate entries and keeps metadata", () => {
  assert.deepEqual(
    parseMyshowsMovieSearch([
      {
        id: 960,
        externalId: 603,
        title: "The Matrix",
        titleOriginal: "The Matrix",
        year: 1999,
        rating: 0,
        watchStatus: "",
      },
      {
        id: "1746",
        title: "  The Matrix Reloaded ",
        titleOriginal: "",
        year: "2003",
      },
      { id: 5 },
    ]),
    [
      {
        movieId: "960",
        title: "The Matrix",
        originalTitle: "The Matrix",
        year: 1999,
      },
      { movieId: "1746", title: "The Matrix Reloaded" },
      { movieId: "5" },
    ],
  );
  assert.deepEqual(
    parseMyshowsMovieSearch([
      { id: 0, externalId: 1462579, title: "Unknown", year: 2024 },
      { id: "0", title: "Also unmapped" },
      { id: 960, title: "The Matrix", year: 1999 },
    ]),
    [{ movieId: "960", title: "The Matrix", year: 1999 }],
  );
  assert.throws(() => parseMyshowsMovieSearch({}), SiteError);
  assert.throws(() => parseMyshowsMovieSearch([null]), SiteError);
  assert.throws(() => parseMyshowsMovieSearch([{ title: "No Id" }]), SiteError);
});
