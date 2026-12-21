import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  extractCritickerExportUsername,
  extractCritickerImdbId,
  extractCritickerOwnUsername,
  extractCritickerTitleId,
  parseCritickerSearchHtml,
} from "../src/sites/criticker-parse.ts";

const fixtures = path.join(import.meta.dirname, "fixtures");
const searchHtml = readFileSync(
  path.join(fixtures, "criticker-search.html"),
  "utf8",
);
const filmHtml = readFileSync(
  path.join(fixtures, "criticker-film.html"),
  "utf8",
);
const ratingsHtml = readFileSync(
  path.join(fixtures, "criticker-ratings.html"),
  "utf8",
);

test("parseCritickerSearchHtml extracts title ids, URLs, native keys, titles and years", () => {
  const rows = parseCritickerSearchHtml(searchHtml);
  assert.deepEqual(rows, [
    {
      titleId: "81368",
      url: "https://www.criticker.com/film/Gravity/",
      nativeKey: "/film/gravity/",
      title: "Gravity",
      year: 2013,
    },
    {
      titleId: "133507",
      url: "https://www.criticker.com/film/Gravity-2006/",
      nativeKey: "/film/gravity-2006/",
      title: "Gravity",
      year: 2006,
    },
    {
      titleId: "110460",
      url: "https://www.criticker.com/tv/Lilyhammer/",
      nativeKey: "/tv/lilyhammer/",
      title: "Lilyhammer",
      year: 2012,
    },
  ]);
});

test("parseCritickerSearchHtml tolerates rows without film data and decodes entities", () => {
  const html = `<div class="titlerow"><div class="titlerow_left">ignore</div></div>
    <div class="titlerow">
      <a href="/film/Three-Amigos/">x</a>
      <a class="titlerow_name" href="/film/Three-Amigos/">¡Three Amigos! &amp; More (1986)</a>
      <a data-titleid="42" href="/film/Three-Amigos/">Rate</a>
    </div>`;
  const rows = parseCritickerSearchHtml(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.title, "¡Three Amigos! & More");
  assert.equal(rows[0]?.year, 1986);
  assert.equal(rows[0]?.nativeKey, "/film/three-amigos/");
  assert.equal(rows[0]?.url, "https://www.criticker.com/film/Three-Amigos/");
});

test("extractCritickerImdbId and extractCritickerTitleId read the film page", () => {
  assert.equal(extractCritickerImdbId(filmHtml), "tt1454468");
  assert.equal(extractCritickerTitleId(filmHtml), "81368");
  assert.equal(extractCritickerImdbId("<html>no link</html>"), undefined);
  assert.equal(extractCritickerTitleId("<html>no title id</html>"), undefined);
});

test("identity helpers read the watchlist link and export filename", () => {
  assert.equal(extractCritickerOwnUsername(ratingsHtml), "sample_criticker");
  assert.equal(
    extractCritickerOwnUsername("<html>logged out</html>"),
    undefined,
  );
  assert.equal(
    extractCritickerExportUsername(
      'attachment; filename="sample_criticker-ratings-261220094914.csv"',
    ),
    "sample_criticker",
  );
  assert.equal(
    extractCritickerExportUsername(
      "attachment; filename*=UTF-8''sample_criticker-ratings-261220094914.csv",
    ),
    "sample_criticker",
  );
  assert.equal(
    extractCritickerExportUsername('attachment; filename="something.csv"'),
    undefined,
  );
  assert.match(ratingsHtml, /\/download\/ratings\//);
});
