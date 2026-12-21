import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SiteError } from "../src/errors.ts";
import {
  collectLetterboxdListing,
  decodeHtmlEntities,
  parseLetterboxdAutocomplete,
  parseLetterboxdFilmPage,
  parseLetterboxdListingHtml,
  type LetterboxdListingPage,
} from "../src/sites/letterboxd-parse.ts";

const fixtures = path.join(import.meta.dirname, "fixtures");
const listHtml = readFileSync(
  path.join(fixtures, "letterboxd-list.html"),
  "utf8",
);
const filmHtml = readFileSync(
  path.join(fixtures, "letterboxd-film.html"),
  "utf8",
);
const autoJson = JSON.parse(
  readFileSync(path.join(fixtures, "letterboxd-autocomplete.json"), "utf8"),
) as unknown;

test("decodeHtmlEntities decodes named, decimal and hex entities", () => {
  assert.equal(
    decodeHtmlEntities(
      "A &amp; B &#39;x&#39; &quot;y&quot; &lt;z&gt; &#x27;q&#x27;",
    ),
    `A & B 'x' "y" <z> 'q'`,
  );
});

test("parseLetterboxdListingHtml extracts rated/unrated rows, dedupes and finds lastPage", () => {
  const parsed = parseLetterboxdListingHtml(listHtml);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0], {
    filmId: "353117",
    slug: "get-out-2017",
    lid: "eOCm",
    name: "Get Out (2017)",
    normalized: 8,
  });
  assert.deepEqual(parsed.rows[1], {
    filmId: "999",
    slug: "unrated-film",
    lid: "abcd",
    name: "Unrated & Film (2001)",
    normalized: null,
  });
  assert.equal(parsed.lastPage, 10);
  assert.equal(parsed.hasPagination, true);
});

test("parseLetterboxdListingHtml defaults lastPage to 1 and rejects malformed rows", () => {
  const onePage = `<li class="griditem"><div data-item-slug="a" data-item-name="A (2000)" data-postered-identifier="{&quot;uid&quot;:&quot;film:1&quot;}"></div></li>`;
  const parsed = parseLetterboxdListingHtml(onePage);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0]?.normalized, null);
  assert.equal(parsed.rows[0]?.lid, undefined);
  assert.equal(parsed.lastPage, 1);
  assert.equal(parsed.hasPagination, false);

  assert.throws(
    () =>
      parseLetterboxdListingHtml(
        `<li class="griditem"><div data-item-slug="a" data-item-name="A" data-postered-identifier="{&quot;uid&quot;:&quot;film:1&quot;}"></div><span class="rating rated-11"></span></li>`,
      ),
    SiteError,
  );
  assert.throws(
    () =>
      parseLetterboxdListingHtml(
        `<li class="griditem"><div data-item-slug="a" data-item-name="A"></div><span class="rating rated-8"></span></li>`,
      ),
    SiteError,
  );
  assert.throws(
    () =>
      parseLetterboxdListingHtml(
        `<li class="griditem"><div data-item-slug="a" data-item-name="A" data-postered-identifier="{&quot;uid&quot;:&quot;film:1&quot;}"></div><span class="rating rated-0"></span></li>`,
      ),
    SiteError,
  );
});

function itemHtml(
  filmId: string,
  slug: string,
  ratingClass?: string,
  name = "A Film (2000)",
): string {
  const rating =
    ratingClass === undefined
      ? ""
      : `<span class="${ratingClass}">stars</span>`;
  return `<li class="griditem"><div data-item-slug="${slug}" data-item-name="${name}" data-postered-identifier="{&quot;uid&quot;:&quot;film:${filmId}&quot;}"></div>${rating}</li>`;
}

test("parseLetterboxdListingHtml detects rating classes regardless of order or quoting and rejects malformed markup", () => {
  const parseOne = (ratingClass: string) =>
    parseLetterboxdListingHtml(itemHtml("1", "film", ratingClass)).rows[0]
      ?.normalized;
  assert.equal(parseOne("rated-8 rating"), 8);
  assert.equal(parseOne("rating rated-7"), 7);
  assert.equal(parseOne("rating -micro rated-4"), 4);
  assert.equal(parseOne("rated-10"), 10);
  assert.equal(
    parseLetterboxdListingHtml(
      `<li class="griditem"><div data-item-slug="film" data-item-name="A Film (2000)" data-postered-identifier="{&quot;uid&quot;:&quot;film:1&quot;}"></div><span class='rating rated-6'></span></li>`,
    ).rows[0]?.normalized,
    6,
  );
  for (const bad of [
    "rating",
    "rated-nope",
    "rating rated-nope",
    "rating rated-0",
    "rated-11",
    "rating rated-8.5",
  ]) {
    assert.throws(
      () => parseLetterboxdListingHtml(itemHtml("1", "film", bad)),
      SiteError,
      bad,
    );
  }
  assert.throws(
    () =>
      parseLetterboxdListingHtml(
        `<li class="griditem"><div data-item-slug="film" data-item-name="A Film (2000)" data-postered-identifier="{&quot;uid&quot;:&quot;film:1&quot;}"></div><span class="rating rated-8"></span><span class="rated-9"></span></li>`,
      ),
    SiteError,
  );
});

test("parseLetterboxdListingHtml and film pages accept single-quoted attributes used on later listing pages", () => {
  const html = `<li class="griditem"><div data-item-slug='film-a' data-item-name='A Film (2000)' data-postered-identifier='{&quot;lid&quot;:&quot;x&quot;,&quot;uid&quot;:&quot;film:5&quot;}'></div><span class="rating rated-7"></span></li>`;
  const parsed = parseLetterboxdListingHtml(html);
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(parsed.rows[0], {
    filmId: "5",
    slug: "film-a",
    lid: "x",
    name: "A Film (2000)",
    normalized: 7,
  });
  const film = parseLetterboxdFilmPage(
    `<div data-tmdb-id='278'><a href="https://www.imdb.com/title/tt0111161/">IMDb</a></div>`,
  );
  assert.equal(film.tmdbId, "278");
  assert.equal(film.imdbId, "tt0111161");
});

test("parseLetterboxdListingHtml preserves differing duplicate ratings but collapses identical ones", () => {
  const same =
    itemHtml("1", "film", "rating rated-8") +
    itemHtml("1", "film", "rating rated-8");
  const collapsed = parseLetterboxdListingHtml(same);
  assert.equal(collapsed.rows.length, 1);
  assert.equal(collapsed.rows[0]?.normalized, 8);

  const differing =
    itemHtml("1", "film", "rating rated-8") +
    itemHtml("1", "film", "rating rated-9");
  const kept = parseLetterboxdListingHtml(differing);
  assert.equal(kept.rows.length, 2);
  assert.deepEqual(
    kept.rows.map((r) => [r.filmId, r.normalized]),
    [
      ["1", 8],
      ["1", 9],
    ],
  );
});

test("parseLetterboxdListingHtml recognizes pagination links with single quotes", () => {
  const parsed = parseLetterboxdListingHtml(
    `${itemHtml("1", "film", "rated-8")}<a href='/sample_user/films/by/rating/page/5/'>5</a>`,
  );
  assert.equal(parsed.hasPagination, true);
  assert.equal(parsed.lastPage, 5);
});

function page(
  rows: LetterboxdListingPage["rows"],
  hasPagination = false,
  lastPage = 1,
): LetterboxdListingPage {
  return { rows, hasPagination, lastPage };
}

function listing(filmId: string, normalized: number | null) {
  return {
    filmId,
    slug: `film-${filmId}`,
    name: `Film ${filmId} (2000)`,
    normalized,
  };
}

test("collectLetterboxdListing rejects a repeated explicit page instead of returning a partial library", async () => {
  const calls: number[] = [];
  await assert.rejects(
    collectLetterboxdListing(async (pageNo) => {
      calls.push(pageNo);
      if (pageNo === 1) return page([listing("1", 8)], true, 3);
      return page([listing("1", 8)], true, 3);
    }),
    (error: unknown) =>
      error instanceof SiteError &&
      /repeated|no new films|incomplete/i.test(error.message),
  );
  assert.deepEqual(calls, [1, 2]);
});

test("collectLetterboxdListing probes forward when pagination metadata is missing", async () => {
  const calls: number[] = [];
  const rows = await collectLetterboxdListing(async (pageNo) => {
    calls.push(pageNo);
    if (pageNo === 1) return page([listing("1", 8)]);
    if (pageNo === 2) return null;
    return page([listing("99", 5)]);
  });
  assert.deepEqual(
    rows.map((r) => r.filmId),
    ["1"],
  );
  assert.deepEqual(calls, [1, 2]);

  const calls2: number[] = [];
  const rows2 = await collectLetterboxdListing(async (pageNo) => {
    calls2.push(pageNo);
    if (pageNo === 1) return page([listing("1", 8)]);
    if (pageNo === 2) return page([listing("2", 7)], true, 3);
    if (pageNo === 3) return page([listing("3", 6)], true, 3);
    return null;
  });
  assert.deepEqual(
    rows2.map((r) => r.filmId),
    ["1", "2", "3"],
  );
  assert.deepEqual(calls2, [1, 2, 3]);
});

test("collectLetterboxdListing rejects repeated probe pages, missing explicit pages and changed pagination", async () => {
  await assert.rejects(
    collectLetterboxdListing(async (pageNo) =>
      pageNo === 1 ? page([listing("1", 8)]) : page([listing("1", 8)]),
    ),
    SiteError,
  );
  await assert.rejects(
    collectLetterboxdListing(async (pageNo) =>
      pageNo === 1 ? page([listing("1", 8)], true, 3) : null,
    ),
    SiteError,
  );
  await assert.rejects(
    collectLetterboxdListing(async (pageNo) => {
      if (pageNo === 1) return page([listing("1", 8)], true, 3);
      if (pageNo === 2) return page([listing("2", 7)], true, 4);
      return page([listing("3", 6)], true, 4);
    }),
    (error: unknown) =>
      error instanceof SiteError && /pagination changed/i.test(error.message),
  );
});

test("collectLetterboxdListing accepts a last page whose pagination links omit the current page", async () => {
  const rows = await collectLetterboxdListing(async (pageNo) => {
    if (pageNo === 1) return page([listing("1", 8)], true, 3);
    if (pageNo === 2) return page([listing("2", 7)], true, 3);
    return page([listing("3", 6)], true, 2);
  });
  assert.deepEqual(
    rows.map((r) => r.filmId),
    ["1", "2", "3"],
  );
});

test("collectLetterboxdListing keeps conflicting overlaps when a page also adds new films", async () => {
  const rows = await collectLetterboxdListing(async (pageNo) => {
    if (pageNo === 1) return page([listing("1", 8)], true, 2);
    return page([listing("1", 9), listing("2", 7)], true, 2);
  });
  assert.deepEqual(
    rows.map((r) => [r.filmId, r.normalized]),
    [
      ["1", 8],
      ["1", 9],
      ["2", 7],
    ],
  );
});

test("parseLetterboxdFilmPage extracts exact IMDb and TMDB IDs", () => {
  const parsed = parseLetterboxdFilmPage(filmHtml);
  assert.equal(parsed.imdbId, "tt0111161");
  assert.equal(parsed.tmdbId, "278");
  assert.deepEqual(
    parseLetterboxdFilmPage("<html><body>No links here</body></html>"),
    {},
  );
});

test("parseLetterboxdAutocomplete maps valid candidates, skips malformed entries and rejects other shapes", () => {
  const rows = parseLetterboxdAutocomplete(autoJson);
  assert.deepEqual(rows, [
    {
      filmId: "51778",
      slug: "the-shawshank-redemption",
      lid: "2aHi",
      name: "The Shawshank Redemption",
      year: 1994,
    },
    {
      filmId: "807783",
      slug: "hope-springs-eternal-a-look-back-at-the-shawshank-redemption",
      lid: "jWw",
      name: "Hope Springs Eternal: A Look Back at The Shawshank Redemption",
      year: 2004,
    },
  ]);
  assert.deepEqual(parseLetterboxdAutocomplete({ data: [] }), []);
  assert.deepEqual(
    parseLetterboxdAutocomplete({
      data: [
        { id: 631410, name: "No Slug Entry", slug: null },
        { id: "not-number", slug: "x", name: "Bad Id" },
        null,
        { id: 42, slug: "valid-film", name: "Valid Film", releaseYear: 2001 },
      ],
    }),
    [{ filmId: "42", slug: "valid-film", name: "Valid Film", year: 2001 }],
  );
  assert.throws(() => parseLetterboxdAutocomplete({ results: [] }), SiteError);
});
