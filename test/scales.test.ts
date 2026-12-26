import test from "node:test";
import assert from "node:assert/strict";
import {
  FILM_SITES,
  SITE_LABELS,
  SITES,
  SOURCE_PRIORITY,
  TV_SITES,
  TV_SOURCE_PRIORITY,
  assertNormalized,
  expectedNormalizedAfterWrite,
  normalizeCritickerScore,
  normalizeLetterboxdStars,
  normalizeMovielensStars,
  normalizeMyshowsStars,
  normalizeTenPoint,
  writeValue,
} from "../src/scales.ts";

test("Criticker scores normalize to the nearest 10-point level, clamped to 1..10", () => {
  assert.deepEqual(
    [0, 5, 14, 15, 55, 73, 100].map(normalizeCritickerScore),
    [1, 1, 1, 2, 6, 7, 10],
  );
});

test("Letterboxd and MovieLens half-stars normalize to 1..10", () => {
  assert.deepEqual(
    [0.5, 1, 3.5, 4.5, 5].map(normalizeLetterboxdStars),
    [1, 2, 7, 9, 10],
  );
  assert.deepEqual([0.5, 2.5, 5].map(normalizeMovielensStars), [1, 5, 10]);
  assert.throws(() => normalizeMovielensStars(0));
  assert.throws(() => normalizeMovielensStars(5.5));
});

test("MyShows half-star ratings normalize to 1..10 and round-trip", () => {
  assert.deepEqual(
    [0.5, 1, 2.5, 3.5, 4.5, 5].map(normalizeMyshowsStars),
    [1, 2, 5, 7, 9, 10],
  );
  assert.throws(() => normalizeMyshowsStars(0));
  assert.throws(() => normalizeMyshowsStars(3.25));
  assert.throws(() => normalizeMyshowsStars(5.5));
  for (let k = 1; k <= 10; k++) {
    const written = writeValue("myshows", k);
    assert.equal(written, k / 2);
    assert.equal(normalizeMyshowsStars(written), k);
    assert.equal(expectedNormalizedAfterWrite("myshows", k), k);
    assert.equal(expectedNormalizedAfterWrite("imdb", k), k);
  }
  assert.deepEqual(
    Array.from({ length: 10 }, (_, i) =>
      expectedNormalizedAfterWrite("myshows", i + 1),
    ),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  );
});

test("ten-point ratings require integers from 1 to 10", () => {
  assert.equal(normalizeTenPoint(1), 1);
  assert.equal(normalizeTenPoint(10), 10);
  assert.throws(() => normalizeTenPoint(0));
  assert.throws(() => normalizeTenPoint(11));
  assert.throws(() => normalizeTenPoint(7.5));
  assert.throws(() => normalizeTenPoint(Number.NaN));
});

test("invalid Letterboxd and Criticker inputs throw", () => {
  assert.throws(() => normalizeLetterboxdStars(3.25));
  assert.throws(() => normalizeLetterboxdStars(0));
  assert.throws(() => normalizeLetterboxdStars(5.5));
  assert.throws(() => normalizeCritickerScore(-1));
  assert.throws(() => normalizeCritickerScore(101));
  assert.throws(() => normalizeCritickerScore(Number.POSITIVE_INFINITY));
});

test("write values map one normalized scale to each site", () => {
  for (let k = 1; k <= 10; k++) {
    assert.equal(writeValue("imdb", k), k);
    assert.equal(writeValue("kinopoisk", k), k);
    assert.equal(writeValue("letterboxd", k), k / 2);
    assert.equal(writeValue("movielens", k), k / 2);
    assert.equal(writeValue("criticker", k), k * 10);
  }
  assert.deepEqual(
    Array.from({ length: 10 }, (_, i) => writeValue("myshows", i + 1)),
    [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5],
  );
  assert.throws(() => writeValue("letterboxd", 0));
  assert.throws(() => writeValue("criticker", 11));
  assert.equal(assertNormalized(7), 7);
  assert.throws(() => assertNormalized(7.2));
});

test("site ordering and priority are fixed as designed", () => {
  assert.deepEqual(FILM_SITES, [
    "letterboxd",
    "kinopoisk",
    "criticker",
    "imdb",
    "movielens",
    "myshows",
  ]);
  assert.deepEqual(SITES, [
    "letterboxd",
    "kinopoisk",
    "criticker",
    "imdb",
    "movielens",
    "myshows",
  ]);
  assert.deepEqual(SOURCE_PRIORITY, FILM_SITES);
  assert.equal(SITE_LABELS.kinopoisk, "Kinopoisk");
  assert.equal(SITE_LABELS.movielens, "MovieLens");
  assert.equal(SITE_LABELS.myshows, "MyShows");
  assert.deepEqual(TV_SITES, ["kinopoisk", "criticker", "imdb", "myshows"]);
  assert.deepEqual(TV_SOURCE_PRIORITY, [
    "kinopoisk",
    "criticker",
    "imdb",
    "myshows",
  ]);
  assert.equal(TV_SITES.includes("letterboxd"), false);
  assert.equal(FILM_SITES.includes("myshows"), true);
  assert.equal(TV_SITES.includes("myshows"), true);
});
