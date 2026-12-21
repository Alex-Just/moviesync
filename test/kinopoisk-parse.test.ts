import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SiteError } from "../src/errors.ts";
import {
  extractKinopoiskHeaderUserId,
  extractKinopoiskUserId,
  kinopoiskRows,
  parseKinopoiskPage,
  resolveKinopoiskIdentity,
  validateKinopoiskCandidate,
  type KpMovieReactionItem,
} from "../src/sites/kinopoisk-parse.ts";
import { makeSnapshot } from "../src/snapshot.ts";

const fixtures = path.join(import.meta.dirname, "fixtures");
const pageJson = JSON.parse(
  readFileSync(path.join(fixtures, "kinopoisk-page.json"), "utf8"),
) as unknown;
const profileText = readFileSync(
  path.join(fixtures, "kinopoisk-profile.txt"),
  "utf8",
);

test("parseKinopoiskPage validates and returns paging data", () => {
  const page = parseKinopoiskPage(pageJson);
  assert.equal(page.total, 42);
  assert.equal(page.limit, 20);
  assert.equal(page.offset, 0);
  assert.equal(page.items.length, 4);
  assert.equal(page.items[0]?.movie.id, 258687);
});

test("parseKinopoiskPage fails closed on malformed responses", () => {
  assert.throws(() => parseKinopoiskPage(null), SiteError);
  assert.throws(() => parseKinopoiskPage({ data: {} }), SiteError);
  assert.throws(
    () =>
      parseKinopoiskPage({
        data: {
          userProfileBySocialAlias: {
            userData: {
              movieReactions: { total: -1, limit: 20, offset: 0, items: [] },
            },
          },
        },
      }),
    SiteError,
  );
  assert.throws(
    () =>
      parseKinopoiskPage({
        data: {
          userProfileBySocialAlias: {
            userData: {
              movieReactions: { total: 1, limit: 20, offset: 0, items: "x" },
            },
          },
        },
      }),
    SiteError,
  );
  assert.throws(
    () =>
      parseKinopoiskPage({
        data: {
          userProfileBySocialAlias: {
            userData: {
              movieReactions: {
                total: 1,
                limit: 20,
                offset: 0,
                items: [{ movie: {}, reactions: [] }],
              },
            },
          },
        },
      }),
    SiteError,
  );
  assert.throws(
    () =>
      parseKinopoiskPage({
        data: {
          userProfileBySocialAlias: {
            userData: {
              movieReactions: {
                total: 1,
                limit: 20,
                offset: 0,
                items: [{ movie: { id: 1 }, reactions: {} }],
              },
            },
          },
        },
      }),
    SiteError,
  );
});

test("extractKinopoiskUserId recognizes the supported profile patterns", () => {
  assert.equal(extractKinopoiskUserId("...UserProfile:1234567:..."), "1234567");
  assert.equal(extractKinopoiskUserId('{"userId":"1234567"}'), "1234567");
  assert.equal(
    extractKinopoiskUserId(
      '{"user":{"id":1234567,"socialAlias":"sample_alias"}}',
    ),
    "1234567",
  );
  assert.equal(
    extractKinopoiskUserId('<a href="/user/1234567/movies/voted-watched/">'),
    undefined,
  );
  assert.equal(extractKinopoiskUserId(profileText), "1234567");
  assert.equal(extractKinopoiskUserId("<html>logged out</html>"), undefined);
});

test("extractKinopoiskHeaderUserId only trusts the authenticated header user bar", () => {
  const header = `<div class="AXOr9CkHg0q3qQyttDgr header-v4__user-bar"><a href="/user/1234567/movies/planned-to-watch/" aria-label="Буду смотреть"></a><button data-testid="unSubscribeUserHeaderAvatar"><span style="background-image: url(&quot;//avatars.mds.yandex.net/get-kino-vod-users-avatar/33806/1234567-39-454092.jpg/80x80&quot;)"></span></button></div>`;
  assert.equal(extractKinopoiskHeaderUserId(header), "1234567");
  assert.equal(
    extractKinopoiskHeaderUserId(
      '<div class="header-v4__user-bar"><button><span style="background-image: url(//avatars.mds.yandex.net/get-kino-vod-users-avatar/33806/555-39.jpg)"></span></button></div>',
    ),
    "555",
  );
  assert.equal(
    extractKinopoiskHeaderUserId(
      '<main><a href="/user/1234567/movies/planned-to-watch/">profile</a></main>',
    ),
    undefined,
  );
});

test("resolveKinopoiskIdentity requires a structured identity from a successful profile response", () => {
  assert.deepEqual(
    resolveKinopoiskIdentity(200, "window.UserProfile:1234567:{}"),
    { uid: "1234567" },
  );
  assert.deepEqual(
    resolveKinopoiskIdentity(
      200,
      "not structured",
      '<html>{"user":{"id":1234567}}</html>',
    ),
    {
      uid: "1234567",
    },
  );
  assert.deepEqual(
    resolveKinopoiskIdentity(
      200,
      "",
      '<div class="header-v4__user-bar"><a href="/user/1234567/movies/planned-to-watch/">x</a></div>',
    ),
    { uid: "1234567" },
  );
  assert.deepEqual(
    resolveKinopoiskIdentity(
      200,
      "not structured",
      '<a href="/user/1234567/movies/">profile</a>',
    ),
    { reason: "unreadable" },
  );
  assert.deepEqual(
    resolveKinopoiskIdentity(
      401,
      "",
      '<a href="/user/1234567/movies/">profile</a>',
    ),
    { reason: "not_logged_in" },
  );
  assert.deepEqual(
    resolveKinopoiskIdentity(403, '{"user":{"id":1234567}}', ""),
    { reason: "not_logged_in" },
  );
  assert.deepEqual(
    resolveKinopoiskIdentity(500, '{"user":{"id":1234567}}', ""),
    { reason: "unreadable" },
  );
});

test("kinopoiskRows maps rated entries, kinds, links and unresolved rows", () => {
  const items = parseKinopoiskPage(pageJson).items;
  const links = new Map([
    ["258687", { imdbId: "tt0816692", tmdbId: "157336" }],
    ["723959", { imdbId: "tt0903747", tmdbId: "1396" }],
  ]);
  const out = kinopoiskRows(items, links);
  assert.equal(out.rows.length, 3);
  assert.equal(out.ignoredUnrated, 1);
  assert.equal(out.unresolved.length, 1);
  assert.equal(out.unresolved[0]?.nativeKey, "505851");
  assert.match(out.unresolved[0]?.reason ?? "", /IMDb ID/);

  const first = out.rows[0]!;
  assert.equal(first.nativeKey, "258687");
  assert.equal(first.kind, "film");
  assert.equal(first.normalized, 10);
  assert.equal(first.rawValue, 10);
  assert.equal(first.imdbId, "tt0816692");
  assert.equal(first.title, "Interstellar");
  assert.equal(first.originalTitle, "Interstellar");
  assert.equal(first.year, 2014);

  const tv = out.rows[1]!;
  assert.equal(tv.nativeKey, "723959");
  assert.equal(tv.kind, "tv");
  assert.equal(tv.normalized, 8);
  assert.equal(tv.imdbId, "tt0903747");
  assert.equal(tv.title, "Breaking Bad");
  assert.equal(tv.year, 2008);

  const snap = makeSnapshot("kinopoisk", out.rows, {
    ignoredUnrated: out.ignoredUnrated,
    unresolved: out.unresolved,
  });
  assert.deepEqual([...snap.nativeKeys], ["258687", "723959", "505851"]);
  assert.deepEqual([...snap.filmsByImdb.keys()], ["tt0816692"]);
  assert.deepEqual([...snap.tvByImdb.keys()], ["tt0903747"]);
  assert.equal(snap.excludedTv, 1);
});

test("kinopoiskRows reports a rated TV series without an IMDb mapping as unresolved", () => {
  const items = parseKinopoiskPage(pageJson).items;
  const out = kinopoiskRows(
    items,
    new Map([["258687", { imdbId: "tt0816692" }]]),
  );
  const tvUnresolved = out.unresolved.find(
    (item) => item.nativeKey === "723959",
  );
  assert.ok(tvUnresolved);
  assert.equal(tvUnresolved.title, "Breaking Bad");
  assert.equal(tvUnresolved.year, 2008);
  assert.match(tvUnresolved.reason, /IMDb ID/);
});

test("kinopoiskRows rejects malformed or conflicting Vote reactions instead of treating them as unrated", () => {
  const baseMovie = {
    __typename: "Film",
    id: 1,
    title: { original: "Film" },
    productionYear: 2020,
  };
  assert.throws(
    () =>
      kinopoiskRows(
        [{ movie: baseMovie, reactions: [{ __typename: "Vote" }] }],
        new Map(),
      ),
    SiteError,
  );
  assert.throws(
    () =>
      kinopoiskRows(
        [{ movie: baseMovie, reactions: [{ __typename: "Vote", value: 11 }] }],
        new Map(),
      ),
    SiteError,
  );
  assert.throws(
    () =>
      kinopoiskRows(
        [
          {
            movie: baseMovie,
            reactions: [
              { __typename: "Vote", value: 8 },
              { __typename: "Vote", value: 9 },
            ],
          },
        ],
        new Map(),
      ),
    SiteError,
  );
  const same = kinopoiskRows(
    [
      {
        movie: baseMovie,
        reactions: [
          { __typename: "Vote", value: 8 },
          { __typename: "Vote", value: 8 },
        ],
      },
    ],
    new Map(),
  );
  assert.equal(same.rows.length, 1);
  assert.equal(same.rows[0]?.normalized, 8);
  assert.equal(same.ignoredUnrated, 0);

  const watchedOnly = kinopoiskRows(
    [
      {
        movie: baseMovie,
        reactions: [{ __typename: "Watched", watched: true }],
      },
    ],
    new Map(),
  );
  assert.equal(watchedOnly.rows.length, 0);
  assert.equal(watchedOnly.ignoredUnrated, 1);
});

test("kinopoiskRows carries an ambiguity reason into unresolved", () => {
  const items = parseKinopoiskPage(pageJson).items;
  const links = new Map([
    ["258687", { reason: "ambiguous Wikidata IMDb IDs: tt0000001, tt0000002" }],
    ["505851", { imdbId: "tt5058510" }],
  ]);
  const out = kinopoiskRows(items, links);
  const ambiguous = out.unresolved.find((item) => item.nativeKey === "258687");
  assert.match(ambiguous?.reason ?? "", /ambiguous Wikidata IMDb IDs/);
});

test("validateKinopoiskCandidate performs available title and year checks and withholds when none exist", () => {
  const film = {
    imdbId: "tt0816692",
    title: "Interstellar",
    originalTitle: "Interstellar",
    year: 2014,
  };
  assert.deepEqual(
    validateKinopoiskCandidate(film, {
      kpId: "258687",
      titles: ["Interstellar", "Интерстеллар"],
      years: [2014],
    }),
    { ok: true },
  );
  assert.deepEqual(
    validateKinopoiskCandidate(
      {
        ...film,
        title: "¡Three Amigos!",
        originalTitle: undefined,
        year: 1986,
      },
      { kpId: "1", titles: ["Three Amigos"], years: [1986] },
    ),
    { ok: true },
  );
  assert.match(
    (
      validateKinopoiskCandidate(film, {
        kpId: "1",
        titles: ["Other Film"],
        years: [2014],
      }) as { reason: string }
    ).reason,
    /title mismatch/,
  );
  assert.match(
    (
      validateKinopoiskCandidate(film, {
        kpId: "1",
        titles: ["Interstellar"],
        years: [1999],
      }) as { reason: string }
    ).reason,
    /year mismatch/,
  );
  assert.match(
    (
      validateKinopoiskCandidate(film, {
        kpId: "1",
        titles: [],
        years: [],
      }) as { reason: string }
    ).reason,
    /no Kinopoisk title\/year metadata/,
  );
  assert.deepEqual(
    validateKinopoiskCandidate(
      { ...film, year: undefined },
      { kpId: "1", titles: ["Interstellar"], years: [] },
    ),
    { ok: true },
  );
  assert.match(
    (
      validateKinopoiskCandidate(
        { ...film, year: undefined },
        { kpId: "1", titles: [], years: [2014] },
      ) as { reason: string }
    ).reason,
    /no Kinopoisk title\/year metadata/,
  );
});

test("kinopoiskRows keeps unknown types guarded but out of sync sources", () => {
  const items: KpMovieReactionItem[] = [
    {
      movie: {
        __typename: "Trailer",
        id: 999,
        title: { original: "Some Trailer" },
        productionYear: 2022,
      },
      reactions: [{ __typename: "Vote", value: 7 }],
    },
    {
      movie: {
        __typename: "Video",
        id: 1000,
        title: { localized: "Концерт", original: "Concert" },
      },
      reactions: [{ __typename: "Vote", value: 6 }],
    },
  ];
  const out = kinopoiskRows(
    items,
    new Map([
      ["999", { imdbId: "tt9999999" }],
      ["1000", { imdbId: "tt1000000" }],
    ]),
  );
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0]?.kind, "unknown");
  assert.equal(out.rows[0]?.imdbId, "tt9999999");
  assert.equal(out.rows[1]?.kind, "film");
  assert.equal(out.rows[1]?.normalized, 6);
  assert.equal(out.unresolved.length, 1);
  assert.equal(out.unresolved[0]?.nativeKey, "999");
  assert.match(out.unresolved[0]?.reason ?? "", /unknown/i);
});
