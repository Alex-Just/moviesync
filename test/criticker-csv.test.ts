import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalCritickerPath,
  critickerKindFromNativeKey,
  parseCritickerCsv,
} from "../src/sites/criticker-parse.ts";
import { makeSnapshot } from "../src/snapshot.ts";
import type { RatedRow } from "../src/types.ts";

const HEADER =
  "Rating, Film Name, Year, Date Rated, Date Watched, Mini Review, URL, IMDB ID";
const FIXTURE = [
  HEADER,
  '100,"12 Monkeys",1995,"28 Mar 2026","","","https://www.criticker.com/film/12-Monkeys/","tt0114746"',
  '0,"Zero Film",2001,"01 Jan 2020","","line one, with comma\nline two","https://www.criticker.com/film/Zero-Film/","tt0000001"',
  '73,"Off Grid",1999,"","","","https://www.criticker.com/film/Off-Grid/","tt0000002"',
  '55,"No Imdb",1998,"","","","https://www.criticker.com/film/No-Imdb/",""',
  '80,"Some Show",2020,"","","","https://www.criticker.com/tv/Some-Show/","tt0000003"',
].join("\n");

test("canonicalCritickerPath returns lowercased path with trailing slash", () => {
  assert.equal(
    canonicalCritickerPath("https://www.criticker.com/film/Gravity/"),
    "/film/gravity/",
  );
  assert.equal(
    canonicalCritickerPath("https://www.criticker.com/tv/Some-Show"),
    "/tv/some-show/",
  );
  assert.equal(critickerKindFromNativeKey("/tv/some-show/"), "tv");
  assert.equal(critickerKindFromNativeKey("/film/gravity/"), "film");
  assert.equal(critickerKindFromNativeKey("/other/thing/"), "unknown");
  assert.throws(() => canonicalCritickerPath("not a url"));
});

test("parseCritickerCsv keeps all rated rows, native keys, kinds and unresolved IDs", () => {
  const snap = parseCritickerCsv(FIXTURE);
  assert.equal(snap.site, "criticker");
  assert.equal(snap.ratedRows.length, 5);
  assert.deepEqual(
    snap.ratedRows.map((r) => r.nativeKey),
    [
      "/film/12-monkeys/",
      "/film/zero-film/",
      "/film/off-grid/",
      "/film/no-imdb/",
      "/tv/some-show/",
    ],
  );
  assert.deepEqual(
    snap.ratedRows.map((r) => r.normalized),
    [10, 1, 7, 6, 8],
  );
  assert.deepEqual(
    snap.ratedRows.map((r) => r.rawValue),
    [100, 0, 73, 55, 80],
  );
  assert.equal(snap.ratedRows[1]?.title, "Zero Film");
  assert.equal(snap.ratedRows[4]?.kind, "tv");
  assert.equal(snap.excludedTv, 1);
  assert.equal(snap.nativeKeys.size, 5);
  assert.deepEqual([...snap.filmsByImdb.keys()].sort(), [
    "tt0000001",
    "tt0000002",
    "tt0114746",
  ]);
  assert.equal(snap.filmsByImdb.has("tt0000003"), false);
  assert.deepEqual([...snap.tvByImdb.keys()], ["tt0000003"]);
  assert.equal(snap.tvByImdb.get("tt0000003")?.[0]?.normalized, 8);
  assert.equal(snap.unresolved.length, 1);
  assert.equal(snap.unresolved[0]?.title, "No Imdb");
  assert.equal(snap.unresolved[0]?.nativeKey, "/film/no-imdb/");
  assert.match(snap.unresolved[0]?.reason ?? "", /IMDb ID/);
});

test("parseCritickerCsv reports a TV row without an IMDb ID as unresolved", () => {
  const snap = parseCritickerCsv(
    [
      HEADER,
      '90,"Breaking Bad - Season 1",2008,"","","","https://www.criticker.com/tv/Breaking-Bad-S1/",""',
    ].join("\n"),
  );
  assert.equal(snap.ratedRows.length, 1);
  assert.equal(snap.ratedRows[0]?.kind, "tv");
  assert.equal(snap.unresolved.length, 1);
  assert.equal(snap.unresolved[0]?.nativeKey, "/tv/breaking-bad-s1/");
  assert.match(snap.unresolved[0]?.reason ?? "", /IMDb ID/);
  assert.equal(snap.tvByImdb.size, 0);
});

test("parseCritickerCsv ignores blank rating rows and counts them as unrated", () => {
  const snap = parseCritickerCsv(
    [
      HEADER,
      ',"Unrated Film",2001,"","","","https://www.criticker.com/film/Unrated-Film/","tt0000009"',
    ].join("\n"),
  );
  assert.equal(snap.ratedRows.length, 0);
  assert.equal(snap.ignoredUnrated, 1);
});

test("parseCritickerCsv fails closed when header or rating is invalid", () => {
  assert.throws(() => parseCritickerCsv("Foo,Bar\n1,2"));
  assert.throws(() =>
    parseCritickerCsv(
      [
        HEADER,
        'abc,"Bad",2000,"","","","https://www.criticker.com/film/Bad/","tt0000001"',
      ].join("\n"),
    ),
  );
  assert.throws(() =>
    parseCritickerCsv(
      [
        HEADER,
        '120,"Too High",2000,"","","","https://www.criticker.com/film/High/","tt1"',
      ].join("\n"),
    ),
  );
});

test("makeSnapshot indexes native keys, film rows and TV rows separately", () => {
  const rows: RatedRow[] = [
    {
      site: "criticker",
      nativeKey: "/film/a/",
      rawValue: 90,
      normalized: 9,
      imdbId: "tt1",
      kind: "film",
      title: "A",
    },
    {
      site: "criticker",
      nativeKey: "/film/b/",
      rawValue: 80,
      normalized: 8,
      kind: "film",
      title: "B",
    },
    {
      site: "criticker",
      nativeKey: "/tv/c/",
      rawValue: 70,
      normalized: 7,
      imdbId: "tt3",
      kind: "tv",
      title: "C",
    },
  ];
  const snap = makeSnapshot("criticker", rows, {
    ignoredUnrated: 2,
    unresolved: [
      {
        site: "criticker",
        title: "B",
        nativeKey: "/film/b/",
        reason: "missing IMDb ID",
      },
    ],
  });
  assert.deepEqual([...snap.nativeKeys].sort(), [
    "/film/a/",
    "/film/b/",
    "/tv/c/",
  ]);
  assert.deepEqual([...snap.filmsByImdb.keys()], ["tt1"]);
  assert.deepEqual([...snap.tvByImdb.keys()], ["tt3"]);
  assert.equal(snap.excludedTv, 1);
  assert.equal(snap.ignoredUnrated, 2);
  assert.equal(snap.unresolved.length, 1);
});
