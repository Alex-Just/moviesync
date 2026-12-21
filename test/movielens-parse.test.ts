import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SiteError } from "../src/errors.ts";
import {
  extractMovielensPrediction,
  extractMovielensUsername,
  normalizeMovielensImdbId,
  parseMovielensExplore,
  parseMovielensRatingsCsv,
} from "../src/sites/movielens-parse.ts";

const ratingsCsv = readFileSync(
  path.join(import.meta.dirname, "fixtures", "movielens-ratings.csv"),
  "utf8",
);

test("parseMovielensRatingsCsv maps ratings, IMDb/TMDB metadata, titles and unresolved rows", () => {
  const snap = parseMovielensRatingsCsv(ratingsCsv);
  assert.equal(snap.site, "movielens");
  assert.equal(snap.ratedRows.length, 3);
  assert.deepEqual(
    snap.ratedRows.map((row) => row.nativeKey),
    ["318", "2288", "99"],
  );
  assert.deepEqual(
    snap.ratedRows.map((row) => row.imdbId),
    ["tt0111161", "tt0084787", undefined],
  );
  assert.deepEqual(
    snap.ratedRows.map((row) => row.normalized),
    [10, 9, 5],
  );
  assert.deepEqual(
    snap.ratedRows.map((row) => row.rawValue),
    [5, 4.5, 2.5],
  );
  assert.equal(snap.ratedRows[0]?.title, "The Shawshank Redemption");
  assert.equal(snap.ratedRows[0]?.year, 1994);
  assert.equal(snap.ratedRows[0]?.kind, "film");
  assert.equal(snap.ratedRows[0]?.siteRef?.movieId, "318");
  assert.deepEqual([...snap.filmsByImdb.keys()].sort(), [
    "tt0084787",
    "tt0111161",
  ]);
  assert.equal(snap.unresolved.length, 1);
  assert.equal(snap.unresolved[0]?.nativeKey, "99");
  assert.equal(snap.unresolved[0]?.title, "No IMDb Movie");
  assert.match(snap.unresolved[0]?.reason ?? "", /IMDb ID/);
});

test("parseMovielensRatingsCsv fails closed on changed headers or invalid ratings", () => {
  assert.throws(
    () => parseMovielensRatingsCsv("movie_id,rating,title\n1,5.0,Movie (2000)"),
    (error: unknown) =>
      error instanceof SiteError && /missing columns/i.test(error.message),
  );
  assert.throws(
    () =>
      parseMovielensRatingsCsv(
        "movie_id,imdb_id,tmdb_id,rating,average_rating,title\n1,0111161,1,9.5,4.0,Bad (2000)",
      ),
    (error: unknown) =>
      error instanceof SiteError && /invalid rating/i.test(error.message),
  );
  assert.throws(
    () =>
      parseMovielensRatingsCsv(
        "movie_id,imdb_id,tmdb_id,rating,average_rating,title\nabc,0111161,1,5.0,4.0,Bad (2000)",
      ),
    (error: unknown) =>
      error instanceof SiteError && /invalid movie_id/i.test(error.message),
  );
});

test("normalizeMovielensImdbId accepts export and search formats", () => {
  assert.equal(normalizeMovielensImdbId("0111161"), "tt0111161");
  assert.equal(normalizeMovielensImdbId("tt0111161"), "tt0111161");
  assert.equal(normalizeMovielensImdbId(12345678), "tt12345678");
  assert.equal(normalizeMovielensImdbId(""), undefined);
  assert.equal(normalizeMovielensImdbId("abc"), undefined);
});

test("parseMovielensExplore reads movie details and drops malformed IMDb ids safely", () => {
  const json = {
    status: "success",
    data: {
      searchResults: [
        {
          movieId: 318,
          movie: {
            movieId: 318,
            imdbMovieId: "0111161",
            tmdbMovieId: 278,
            title: "The Shawshank Redemption",
            originalTitle: "The Shawshank Redemption",
            releaseYear: "1994",
          },
        },
        {
          movieId: 999,
          movie: {
            movieId: 999,
            imdbMovieId: "",
            tmdbMovieId: 0,
            title: "Unmapped",
            releaseYear: null,
          },
        },
      ],
    },
  };
  const matches = parseMovielensExplore(json);
  assert.equal(matches.length, 2);
  assert.deepEqual(matches[0], {
    movieId: "318",
    imdbId: "tt0111161",
    tmdbId: "278",
    title: "The Shawshank Redemption",
    originalTitle: "The Shawshank Redemption",
    year: 1994,
  });
  assert.equal(matches[1]?.imdbId, undefined);
  assert.equal(matches[1]?.title, "Unmapped");
  assert.throws(
    () => parseMovielensExplore({ status: "success", data: {} }),
    (error: unknown) =>
      error instanceof SiteError && /searchResults/.test(error.message),
  );
});

test("extractMovielensUsername reads the account userName", () => {
  assert.equal(
    extractMovielensUsername({ data: { account: { userName: "cinephile" } } }),
    "cinephile",
  );
  assert.equal(extractMovielensUsername({ data: {} }), undefined);
  assert.equal(extractMovielensUsername(null), undefined);
});

test("extractMovielensPrediction reads the numeric movie prediction safely", () => {
  assert.equal(
    extractMovielensPrediction({
      data: { movieDetails: { movieUserData: { prediction: 4.5 } } },
    }),
    4.5,
  );
  assert.equal(
    extractMovielensPrediction({
      data: { movieDetails: { movieUserData: { prediction: null } } },
    }),
    undefined,
  );
  assert.equal(extractMovielensPrediction(null), undefined);
});
