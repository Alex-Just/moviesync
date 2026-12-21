import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  parseImdbExportsOwnUserId,
  parseImdbRatingsPage,
} from "../src/sites/imdb-parse.ts";
import { SiteError } from "../src/errors.ts";
import { collapseIdenticalRows } from "../src/snapshot.ts";

const fixtures = path.join(import.meta.dirname, "fixtures");
const ratingsHtml = readFileSync(
  path.join(fixtures, "imdb-ratings.html"),
  "utf8",
);
const exportsHtml = readFileSync(
  path.join(fixtures, "imdb-exports.html"),
  "utf8",
);

test("parseImdbRatingsPage returns all rated rows with kinds and native keys", () => {
  const parsed = parseImdbRatingsPage(ratingsHtml);
  assert.equal(parsed.site, "imdb");
  assert.equal(parsed.total, 3);
  assert.equal(parsed.ratedRows.length, 3);
  assert.deepEqual(
    parsed.ratedRows.map((r) => r.imdbId),
    ["tt1454468", "tt1234567", "tt7654321"],
  );
  assert.deepEqual(
    parsed.ratedRows.map((r) => r.normalized),
    [10, 7, 8],
  );
  assert.deepEqual(
    parsed.ratedRows.map((r) => r.rawValue),
    [10, 7, 8],
  );
  assert.deepEqual(
    parsed.ratedRows.map((r) => r.kind),
    ["film", "tv", "unknown"],
  );
  assert.deepEqual([...parsed.nativeKeys].sort(), [
    "tt1234567",
    "tt1454468",
    "tt7654321",
  ]);
  assert.deepEqual([...parsed.filmsByImdb.keys()], ["tt1454468"]);
  assert.deepEqual([...parsed.tvByImdb.keys()], ["tt1234567"]);
  assert.equal(parsed.excludedTv, 1);
  assert.equal(parsed.unresolved.length, 1);
  assert.equal(parsed.unresolved[0]?.imdbId, "tt7654321");
  assert.match(parsed.unresolved[0]?.reason ?? "", /type/i);
  assert.equal(parsed.ratedRows[0]?.title, "Gravity");
  assert.equal(parsed.ratedRows[0]?.originalTitle, "Gravity");
  assert.equal(parsed.ratedRows[0]?.year, 2013);
  assert.equal(parsed.ratedRows[1]?.originalTitle, "Show Original");
});

test("parseImdbRatingsPage reports TV episodes as unresolved instead of syncing them as shows", () => {
  const episodeHtml = ratingsHtml.replace('"tvSeries"', '"tvEpisode"');
  const parsed = parseImdbRatingsPage(episodeHtml);
  assert.equal(parsed.ratedRows[1]?.kind, "unknown");
  assert.equal(parsed.tvByImdb.size, 0);
  assert.equal(parsed.excludedTv, 0);
  assert.ok(
    parsed.unresolved.some(
      (item) =>
        item.imdbId === "tt1234567" &&
        /unknown IMDb title type: tvEpisode/i.test(item.reason),
    ),
  );
});

test("parseImdbRatingsPage ignores an unrated row in the DOM", () => {
  const html = `<!doctype html><html><body>
    <li class="ipc-metadata-list-summary-item">
      <a href="/title/tt1454468/"><h4>Gravity</h4></a>
      <button class="ipc-rate-button" aria-label="Tu puntuación: 10"><span class="ipc-rating-star--rating">10</span></button>
    </li>
    <li class="ipc-metadata-list-summary-item">
      <a href="/title/tt9999999/"><h4>Unrated</h4></a>
    </li>
    <script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"totalItems":1,"mainColumnData":{"advancedTitleSearch":{"edges":[{"node":{"title":{"id":"tt1454468","titleText":{"text":"Gravity"},"releaseYear":{"year":2013},"titleType":{"id":"movie"}}}}]}}}}}</script>
  </body></html>`;
  const parsed = parseImdbRatingsPage(html);
  assert.equal(parsed.ratedRows.length, 1);
  assert.equal(parsed.ignoredUnrated, 1);
  assert.equal(parsed.total, 1);
});

test("parseImdbRatingsPage fails closed on malformed data", () => {
  const cases = [
    "<html><body>no next data</body></html>",
    '<script id="__NEXT_DATA__" type="application/json">{bad json</script>',
    ratingsHtml
      .replace('"totalItems":3', '"totalItems":0')
      .replace('"total":3', '"total":0'),
  ];
  assert.throws(() => parseImdbRatingsPage(cases[0]!), SiteError);
  assert.throws(() => parseImdbRatingsPage(cases[1]!), SiteError);
  assert.throws(() => parseImdbRatingsPage(cases[2]!), SiteError);
  const tooMany = ratingsHtml
    .replace('"totalItems":3', '"totalItems":2')
    .replace('"total":3', '"total":2');
  assert.throws(() => parseImdbRatingsPage(tooMany), SiteError);
  const badRating = ratingsHtml.replace(
    '<span class="ipc-rating-star--rating">10</span>',
    '<span class="ipc-rating-star--rating">99</span>',
  );
  assert.throws(() => parseImdbRatingsPage(badRating), SiteError);
  const noMeta = ratingsHtml.replace(
    '"releaseYear":{"year":2013},"titleType":{"id":"movie"}',
    '"releaseYear":{"year":2013}',
  );
  const parsed = parseImdbRatingsPage(noMeta);
  assert.equal(parsed.ratedRows[0]?.kind, "unknown");
});

test("parseImdbRatingsPage allows a partial page when its edges match, but rejects edge titles missing from the DOM", () => {
  const withoutDom = ratingsHtml.replace(
    /<li class="ipc-metadata-list-summary-item">\s*<a href="\/es-es\/title\/tt7654321\/[\s\S]*?<\/li>/,
    "",
  );
  const scriptMatch = withoutDom.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
  )!;
  const data = JSON.parse(scriptMatch[1]!) as {
    props: {
      pageProps: {
        mainColumnData: {
          advancedTitleSearch: { edges: { node: { title: { id: string } } }[] };
        };
      };
    };
  };
  data.props.pageProps.mainColumnData.advancedTitleSearch.edges =
    data.props.pageProps.mainColumnData.advancedTitleSearch.edges.filter(
      (edge) => edge.node.title.id !== "tt7654321",
    );
  const partial = withoutDom.replace(
    scriptMatch[0],
    `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`,
  );
  const parsed = parseImdbRatingsPage(partial);
  assert.equal(parsed.total, 3);
  assert.equal(parsed.ratedRows.length, 2);

  const swappedDom = ratingsHtml.replace(
    "/es-es/title/tt7654321/?ref_=rt_t_3",
    "/es-es/title/tt9999999/?ref_=rt_t_3",
  );
  assert.throws(
    () => parseImdbRatingsPage(swappedDom),
    (error: unknown) =>
      error instanceof SiteError &&
      /missing rated titles|DOM/i.test(error.message),
  );
});

test("parseImdbRatingsPage rejects a malformed ratings edge instead of skipping it", () => {
  const match = ratingsHtml.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
  )!;
  const data = JSON.parse(match[1]!) as {
    props: {
      pageProps: {
        mainColumnData: {
          advancedTitleSearch: { edges: { node: { title: { id: string } } }[] };
        };
      };
    };
  };
  data.props.pageProps.mainColumnData.advancedTitleSearch
    .edges[0]!.node.title.id = "not-a-title-id";
  const html = ratingsHtml.replace(
    match[0],
    `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`,
  );
  assert.throws(() => parseImdbRatingsPage(html), SiteError);
});

test("parseImdbRatingsPage preserves same-id duplicate rows and snapshot collapse only removes identical values", () => {
  const html = `<!doctype html><html><body>
    <li class="ipc-metadata-list-summary-item"><a href="/title/tt1454468/"></a><button class="ipc-rate-button"><span class="ipc-rating-star--rating">8</span></button></li>
    <li class="ipc-metadata-list-summary-item"><a href="/title/tt1454468/"></a><button class="ipc-rate-button"><span class="ipc-rating-star--rating">9</span></button></li>
    <script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"totalItems":1,"mainColumnData":{"advancedTitleSearch":{"edges":[{"node":{"title":{"id":"tt1454468","titleText":{"text":"Gravity"},"titleType":{"id":"movie"}}}}]}}}}}</script>
  </body></html>`;
  const parsed = parseImdbRatingsPage(html);
  assert.deepEqual(
    parsed.ratedRows.map((r) => r.normalized),
    [8, 9],
  );
  assert.equal(parsed.nativeKeys.size, 1);

  const identical = { ...parsed.ratedRows[0]!, normalized: 9, rawValue: 9 };
  const collapsed = collapseIdenticalRows([...parsed.ratedRows, identical]);
  assert.deepEqual(
    collapsed.map((r) => r.normalized),
    [8, 9],
  );
});

test("parseImdbExportsOwnUserId reads the self ratings link", () => {
  assert.equal(parseImdbExportsOwnUserId(exportsHtml), "ur12345678");
  assert.equal(
    parseImdbExportsOwnUserId('<a href="/registration/signin">Sign in</a>'),
    undefined,
  );
});
