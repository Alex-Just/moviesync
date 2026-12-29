import test from "node:test";
import assert from "node:assert/strict";
import { SiteError } from "../src/errors.ts";
import {
  aggregateLetterboxdSimilar,
  findCritickerPsi,
  parseCritickerListingPsiHtml,
  parseCritickerSearchPsiHtml,
  parseImdbTitleHtml,
  parseImdbTopPicksHtml,
  parseKinopoiskRecommendationsHtml,
  parseLetterboxdSimilarHtml,
  parseMovieLensExploreJson,
  parseMovieLensFrontpageJson,
  parseMovieLensSearchJson,
  parseMyshowsRecommendations,
} from "../src/recs/parse.ts";

function mlRawItem(overrides: Record<string, unknown> = {}): unknown {
  return {
    movieId: 294561,
    movie: {
      title: "Godzilla Minus One",
      originalTitle: "ゴジラ-1.0",
      releaseYear: "2023",
      imdbMovieId: "23289160",
      runtime: 125,
      genres: ["Science Fiction", "Horror", "Action"],
      avgRating: 3.79389,
      numRatings: 1669,
      posterPath: "/2E2WTX0TJEflAged6kzErwqX1kt.jpg",
      plotSummary: "In postwar Japan, Godzilla brings new devastation.",
      ...(overrides.movie as object),
    },
    movieUserData: {
      prediction: 5,
      predictionDetails: {
        components: [
          { pred: 5, type: "USER" },
          { pred: 4.527519990585007, type: "FALLBACK" },
        ],
      },
      ...(overrides.movieUserData as object),
    },
    ...(overrides.top as object),
  };
}

test("parseMovieLensExploreJson reads predictions, fallback blend and metadata", () => {
  const items = parseMovieLensExploreJson({
    data: {
      searchResults: [
        mlRawItem(),
        mlRawItem({
          top: { movieId: 2 },
          movie: {
            title: "Heat",
            originalTitle: undefined,
            releaseYear: 1995,
            imdbMovieId: "tt0113277",
            runtime: undefined,
            posterPath: undefined,
            plotSummary: "Cops &amp; robbers in &apos;90s LA",
            avgRating: undefined,
            numRatings: undefined,
          },
        }),
      ],
    },
  });
  assert.equal(items.length, 2);
  const first = items[0]!;
  assert.equal(first.movieId, "294561");
  assert.equal(first.title, "Godzilla Minus One");
  assert.equal(first.originalTitle, "ゴジラ-1.0");
  assert.equal(first.year, 2023);
  assert.equal(first.imdb, "tt23289160");
  assert.equal(first.runtime, 125);
  assert.equal(first.prediction, 5);
  assert.equal(first.fallback, 4.527519990585007);
  assert.equal(first.blend, (5 * 2 + 4.527519990585007 * 2) / 2);
  assert.equal(first.avg, 3.79389);
  assert.equal(first.numRatings, 1669);
  assert.deepEqual(first.genres, ["Science Fiction", "Horror", "Action"]);
  assert.equal(first.posterPath, "/2E2WTX0TJEflAged6kzErwqX1kt.jpg");
  assert.equal(first.rank, 1);
  const second = items[1]!;
  assert.equal(second.rank, 2);
  assert.equal(second.title, "Heat");
  assert.equal(second.year, 1995);
  assert.equal(second.imdb, "tt0113277");
  assert.equal(second.originalTitle, undefined);
  assert.equal(second.posterPath, undefined);
  assert.equal(second.plot, "Cops & robbers in '90s LA");
});

test("parseMovieLensExploreJson uses prediction as fallback when no FALLBACK component exists", () => {
  const raw = mlRawItem({
    movieUserData: {
      prediction: 4,
      predictionDetails: { components: [{ pred: 4, type: "USER" }] },
    },
  });
  const [item] = parseMovieLensExploreJson({ data: { searchResults: [raw] } });
  assert.ok(item);
  assert.equal(item.fallback, 4);
  assert.equal(item.blend, 8);
});

test("MovieLens parsers fail closed on schema changes and skip incomplete entries where lenient", () => {
  for (const bad of [
    {},
    { data: {} },
    { data: { searchResults: "nope" } },
    { data: { searchResults: [] } },
    {
      data: {
        searchResults: [mlRawItem({ movieUserData: { prediction: null } })],
      },
    },
    { data: { searchResults: [mlRawItem({ top: { movieId: undefined } })] } },
  ]) {
    assert.throws(
      () => parseMovieLensExploreJson(bad),
      SiteError,
      JSON.stringify(bad),
    );
  }
  const lenient = parseMovieLensSearchJson({
    data: {
      searchResults: [
        mlRawItem({ movieUserData: { prediction: undefined } }),
        mlRawItem({ top: { movieId: 5 }, movie: { title: "Heat" } }),
      ],
    },
  });
  assert.equal(lenient.length, 1);
  assert.equal(lenient[0]!.movieId, "5");
  assert.throws(() => parseMovieLensSearchJson({ data: {} }), SiteError);

  const sections = parseMovieLensFrontpageJson({
    data: {
      listOfSearchResults: [
        {
          title: "top picks",
          searchResults: [
            mlRawItem(),
            mlRawItem({ movieUserData: { prediction: undefined } }),
          ],
        },
        { title: "your wishlist", searchResults: [] },
      ],
    },
  });
  assert.equal(sections.length, 2);
  assert.equal(sections[0]!.section, "top picks");
  assert.equal(sections[0]!.items.length, 1);
  assert.equal(sections[0]!.items[0]!.section, "top picks");
  assert.deepEqual(sections[1], { section: "your wishlist", items: [] });
  assert.throws(() => parseMovieLensFrontpageJson({}), SiteError);
});

const KP_HTML = `
<div class="styles_card__x">
  <a href="/series/843389/" class="styles_poster__x"><img src="x.jpg" alt=""></a>
  <a class="base-movie-main-info_link__JS4eV" data-test-id="next-link" href="/series/843389/"><div class="styles_mainTitle">Невский</div><div class="styles_secondary">2015–...</div><div class="styles_info">Россия • детектив Режиссёр: Андрей Коршунов</div></a>
  <div class="styles_rating">Рейтинг Кинопоиска 7.6</div>
</div>
<div class="styles_card__x">
  <a class="base-movie-main-info_link__JS4eV" data-test-id="next-link" href="/film/12345/"><span class="styles_mainTitle">Одиссея</span><span class="styles_secondary">The Odyssey</span><span class="styles_secondary">, 2026, 2 ч 53 мин</span><span class="styles_info">США • фэнтези</span></a>
  <div class="styles_rating">Рейтинг Кинопоиска 8.9</div>
</div>
<div class="styles_card__x">
  <a data-test-id="next-link" href="/film/12345/"><span>Одиссея (дубль)</span><span>, 2026</span></a>
</div>
<a data-test-id="next-link" href="/lists/other/">Not a title</a>
`;

test("parseKinopoiskRecommendationsHtml extracts title, original title, year, kind and rating", () => {
  const items = parseKinopoiskRecommendationsHtml(KP_HTML);
  assert.equal(items.length, 2);
  const tv = items[0]!;
  assert.deepEqual(
    {
      rank: tv.rank,
      kpId: tv.kpId,
      title: tv.title,
      year: tv.year,
      kind: tv.kind,
      rating: tv.rating,
    },
    {
      rank: 1,
      kpId: "843389",
      title: "Невский",
      year: 2015,
      kind: "tv",
      rating: 7.6,
    },
  );
  assert.equal(tv.originalTitle, undefined);
  assert.deepEqual(tv.countries, ["Россия"]);
  assert.equal(tv.url, "https://www.kinopoisk.ru/series/843389/");
  const film = items[1]!;
  assert.deepEqual(
    {
      rank: film.rank,
      kpId: film.kpId,
      title: film.title,
      originalTitle: film.originalTitle,
      year: film.year,
      kind: film.kind,
      rating: film.rating,
    },
    {
      rank: 2,
      kpId: "12345",
      title: "Одиссея",
      originalTitle: "The Odyssey",
      year: 2026,
      kind: "film",
      rating: 8.9,
    },
  );
  assert.equal(film.url, "https://www.kinopoisk.ru/film/12345/");
  assert.deepEqual(film.countries, ["США"]);

  const multi = parseKinopoiskRecommendationsHtml(`
    <a data-test-id="next-link" href="/film/777/"><span>Фильм</span><span>Foreign Film</span><span>, 2025, 1 ч 40 мин</span><span>США, Великобритания • драма</span></a>
    <div>Рейтинг Кинопоиска 7.9</div>
  `);
  assert.equal(multi.length, 1);
  assert.equal(multi[0]!.originalTitle, "Foreign Film");
  assert.equal(multi[0]!.year, 2025);
  assert.deepEqual(multi[0]!.countries, ["США", "Великобритания"]);
  assert.equal(multi[0]!.rating, 7.9);
});

test("parseKinopoiskRecommendationsHtml returns an empty list on non-listing pages", () => {
  assert.deepEqual(
    parseKinopoiskRecommendationsHtml("<html><body>login</body></html>"),
    [],
  );
});

test("parseImdbTopPicksHtml extracts ordered title anchors and ignores empty/unrelated links", () => {
  const html = `
    <a class="ipc-poster-card__title" href="/title/tt0113277/?ref_=watch_tpks_t_2_tp_mxtp"><span data-testid="title">Heat</span></a>
    <a class="poster" href="/title/tt0113277/?ref_=watch_tpks_t_2_tp_mxp"><img src="x"></a>
    <a class="ipc-poster-card__title" href="/title/tt0111161/?ref_=watch_tpks_t_1_tp_mxtp"><span>Shawshank &amp; Redemption</span></a>
    <a href="/title/tt9999999/?ref_=watch_tpks_t_13_tp_mxtp">Later pick</a>
    <a href="/title/tt0000001/?ref_=watch_tpks_t_3_tp_mxp"></a>
    <a href="/title/tt0000002/?ref_=something_else">Nope</a>
  `;
  assert.deepEqual(parseImdbTopPicksHtml(html), [
    { rank: 1, tt: "tt0111161", title: "Shawshank & Redemption" },
    { rank: 2, tt: "tt0113277", title: "Heat" },
    { rank: 13, tt: "tt9999999", title: "Later pick" },
  ]);
  assert.deepEqual(parseImdbTopPicksHtml("<html></html>"), []);
});

test("parseImdbTitleHtml reads JSON-LD movie/TV metadata", () => {
  const tvHtml = `
    <html><head>
    <meta property="og:title" content="Neagley (TV Series 2026– )">
    <script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@type": "TVSeries",
      name: "Neagley",
      image: "https://m.media-amazon.com/images/M/neagley.jpg",
      description: "A spin-off&apos;s &quot;fixer&quot; story.",
      datePublished: "2026-09-16",
      genre: ["Action", "Crime", "Drama"],
      aggregateRating: {
        "@type": "AggregateRating",
        ratingCount: 1234,
        ratingValue: 7.6,
      },
    })}</script>
    <script type="application/ld+json">{ broken json</script>
    </head></html>
  `;
  const tv = parseImdbTitleHtml(tvHtml, "tt33539520");
  assert.equal(tv.tt, "tt33539520");
  assert.equal(tv.title, "Neagley");
  assert.equal(tv.kind, "tv");
  assert.equal(tv.imdbType, "TVSeries");
  assert.equal(tv.year, 2026);
  assert.equal(tv.rating, 7.6);
  assert.equal(tv.votes, 1234);
  assert.deepEqual(tv.genres, ["Action", "Crime", "Drama"]);
  assert.equal(tv.image, "https://m.media-amazon.com/images/M/neagley.jpg");
  assert.equal(tv.description, 'A spin-off\'s "fixer" story.');
  assert.equal(tv.url, "https://www.imdb.com/title/tt33539520/");

  const movieHtml = `
    <html><head>
    <script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@type": "Movie",
      name: "Heat",
      image: {
        "@type": "ImageObject",
        url: "https://m.media-amazon.com/heat.jpg",
      },
      datePublished: "1995-12-15",
      genre: "Crime, Drama, Thriller",
      duration: "PT2H50M",
      aggregateRating: { ratingValue: "8.3", ratingCount: "750000" },
    })}</script>
    </head></html>
  `;
  const movie = parseImdbTitleHtml(movieHtml, "tt0113277");
  assert.equal(movie.kind, "film");
  assert.equal(movie.year, 1995);
  assert.equal(movie.rating, 8.3);
  assert.equal(movie.votes, 750000);
  assert.equal(movie.image, "https://m.media-amazon.com/heat.jpg");
  assert.deepEqual(movie.genres, ["Crime", "Drama", "Thriller"]);

  assert.throws(
    () =>
      parseImdbTitleHtml(
        "<html><head></head><body>challenge</body></html>",
        "tt1",
      ),
    SiteError,
  );
});

const CRITICKER_SEARCH_HTML = `
<div class="sr_results_div">
<div class='titlerow'>
  <a href='https://www.criticker.com/film/Godzilla-Minus-One/'><img src="x"></a>
  <div class='titlerow_name'><a href='https://www.criticker.com/film/Godzilla-Minus-One/'>Godzilla Minus One (2023)</a></div>
  <div class='ratingcard_wrap'><button name='psi' class='psi large darkgreen cr_modal label'><div class='psilabel'>PSI</div> <div class='psipsi'>100</div></button></div>
</div>
<div class='titlerow'>
  <div class='titlerow_name'><a href='https://www.criticker.com/tv/Planet-Earth-2006/'>Planet Earth (2006–2011)</a></div>
  <div class='psipsi'> 95 </div>
</div>
<div class='titlerow'>
  <div class='titlerow_name'><a href='/film/Some-Film/'>Some Film (1999)</a></div>
  <div class='psipsi'>?</div>
</div>
<div class='titlerow'><div class='titlerow_name'><a href='/film/No-Year/'>No Year</a></div></div>
</div>
`;

test("parseCritickerSearchPsiHtml and findCritickerPsi match titles and years fail-closed", () => {
  const rows = parseCritickerSearchPsiHtml(CRITICKER_SEARCH_HTML);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], {
    title: "Godzilla Minus One",
    year: 2023,
    psi: 100,
    link: "https://www.criticker.com/film/Godzilla-Minus-One/",
    kind: "film",
  });
  assert.equal(rows[1]!.psi, 95);
  assert.equal(rows[1]!.year, 2006);
  assert.equal(rows[1]!.kind, "tv");
  assert.equal(rows[2]!.psi, undefined);
  assert.equal(rows[2]!.link, "https://www.criticker.com/film/Some-Film/");
  assert.equal(
    rows.some((row) => row.title === "No Year"),
    false,
  );

  assert.equal(findCritickerPsi(rows, "Godzilla Minus One", 2023)?.psi, 100);
  assert.equal(findCritickerPsi(rows, "godzilla minus one", 2022)?.psi, 100);
  assert.equal(findCritickerPsi(rows, "Godzilla Minus One", 2020), undefined);
  assert.equal(
    findCritickerPsi(rows, "Godzilla Minus One", undefined)?.link,
    rows[0]!.link,
  );
  assert.equal(findCritickerPsi(rows, "Unknown", 2023), undefined);
  assert.equal(findCritickerPsi(rows, "   ", 2023), undefined);
});

test("findCritickerPsi matches candidate aliases when Criticker uses another title", () => {
  const rows = [
    {
      title: "Demon Slayer: Kimetsu no Yaiba",
      year: 2019,
      psi: 92,
      link: "https://www.criticker.com/tv/Demon-Slayer/",
      kind: "tv" as const,
    },
    {
      title: "Demon Slayer: Kimetsu no Yaiba",
      year: 2024,
      psi: 50,
      link: "https://www.criticker.com/tv/Demon-Slayer-2024/",
      kind: "tv" as const,
    },
  ];
  assert.equal(findCritickerPsi(rows, "Demon Slayer", 2019), undefined);
  assert.equal(
    findCritickerPsi(rows, "Demon Slayer", 2019, [
      "Demon Slayer",
      "Demon Slayer: Kimetsu no Yaiba",
    ])?.link,
    rows[0]!.link,
  );
});

test("parseCritickerListingPsiHtml extracts title cards with PSI, kind and poster", () => {
  const html = `
  <div class='titlegrid_list titlelist_items'>
    <div class='titlecard_container criticker_tooltip' data-bs-title='The Godfather: A Novel for Television (1977)' data-titlelink='https://www.criticker.com/tv/The-Godfather-A-Novel-for/'>
      <a class='titlecard' id='titlecard_45041' data-titleid='45041' href='https://www.criticker.com/tv/The-Godfather-A-Novel-for/' style='background-image: url(https://www.criticker.com/img/films/posters/360/godfather.webp?v=1)'>
        <div class='titlecard_toprow'><button name='psi' class='psi small darkgreen cr_modal label'><div class='psilabel'>PSI</div> <div class='psipsi'>95</div></button></div>
      </a>
    </div>
    <div class='titlecard_container criticker_tooltip' data-bs-title='Amélie (2001)' data-titlelink='https://www.criticker.com/film/Amelie/'>
      <a class='titlecard' href='/film/Amelie/' style='background-image: url("//www.criticker.com/img/a.webp")'>
        <div class='psilabel'>PSI</div> <div class='psipsi'>?</div>
      </a>
    </div>
  </div>`;
  const rows = parseCritickerListingPsiHtml(html);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    title: "The Godfather: A Novel for Television",
    year: 1977,
    psi: 95,
    link: "https://www.criticker.com/tv/The-Godfather-A-Novel-for/",
    kind: "tv",
    poster:
      "https://www.criticker.com/img/films/posters/360/godfather.webp?v=1",
  });
  assert.equal(rows[1]!.title, "Amélie");
  assert.equal(rows[1]!.year, 2001);
  assert.equal(rows[1]!.kind, "film");
  assert.equal(rows[1]!.psi, undefined);
  assert.equal(rows[1]!.poster, "https://www.criticker.com/img/a.webp");
});

test("parseLetterboxdSimilarHtml extracts hydrated similar-film anchors in rank order", () => {
  const html = `
  <section>
    <a href="/film/sing-sing-2023/"><span class="film-title">Sing Sing</span> <span class="film-year">(2023)</span></a>
    <a href="/film/the-shawshank-redemption/similar/"><span>Shawshank Redemption (1994)</span></a>
    <a href="/film/cool-hand-luke/"><span>Cool Hand Luke</span><span>(1967)</span></a>
    <a href="/film/sing-sing-2023/">Sing Sing (2023)</a>
    <a href="/actor/someone/">Someone (2000)</a>
    <a href="/film/no-year/">No Year</a>
  </section>`;
  assert.deepEqual(
    parseLetterboxdSimilarHtml(html, "the-shawshank-redemption"),
    [
      { slug: "sing-sing-2023", title: "Sing Sing", year: 2023, rank: 1 },
      { slug: "cool-hand-luke", title: "Cool Hand Luke", year: 1967, rank: 2 },
    ],
  );
});

test("aggregateLetterboxdSimilar weights seed rating and list rank", () => {
  const rows = [
    { slug: "sing-sing-2023", title: "Sing Sing", year: 2023, rank: 1 },
    { slug: "cool-hand-luke", title: "Cool Hand Luke", year: 1967, rank: 2 },
    { slug: "heat-1995", title: "Heat", year: 1995, rank: 3 },
  ];
  const first = aggregateLetterboxdSimilar(
    {
      title: "The Shawshank Redemption",
      slug: "the-shawshank-redemption",
      normalized: 10,
    },
    rows,
  );
  assert.deepEqual(
    first.map((item) => [item.slug, item.score, item.hits.length]),
    [
      ["sing-sing-2023", 1, 1],
      ["cool-hand-luke", 0.75, 1],
      ["heat-1995", 0.5, 1],
    ],
  );
  assert.equal(first[0]!.year, 2023);
  assert.equal(first[0]!.hits[0]!.seed, "The Shawshank Redemption");
  assert.equal(first[0]!.hits[0]!.rank, 1);

  const second = aggregateLetterboxdSimilar(
    { title: "Another Favorite", slug: "another", normalized: 8 },
    rows,
  );
  // normalized 8 -> seed weight 0.8; rank 3 of 3 -> 0.5 factor
  assert.equal(second[2]!.score, 0.4);
  assert.deepEqual(
    aggregateLetterboxdSimilar({ title: "x", slug: "x", normalized: 10 }, []),
    [],
  );
});

test("parseMyshowsRecommendations maps show fields and rejects malformed payloads", () => {
  const items = parseMyshowsRecommendations([
    {
      percent: 100,
      show: {
        id: 58549,
        title: "That Time I Got Reincarnated as a Slime",
        titleOriginal: "Tensei Shitara Slime Datta Ken",
        year: 2018,
        rating: 4.39,
        voted: 5909,
        image: "https://media.myshows.me/shows/small/a.jpg",
        genres: [{ title: "Action" }, { title: "Anime" }],
      },
    },
    {
      percent: "87",
      show: {
        id: "42",
        title: "Show",
        year: "2020",
        genres: ["Drama", { title: "Mystery" }, { nope: true }],
      },
    },
  ]);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    rank: 1,
    percent: 100,
    showId: "58549",
    title: "That Time I Got Reincarnated as a Slime",
    titleOriginal: "Tensei Shitara Slime Datta Ken",
    year: 2018,
    rating: 4.39,
    voted: 5909,
    image: "https://media.myshows.me/shows/small/a.jpg",
    genres: ["Action", "Anime"],
    url: "https://en.myshows.me/shows/58549/",
  });
  assert.equal(items[1]!.rank, 2);
  assert.equal(items[1]!.percent, 87);
  assert.equal(items[1]!.showId, "42");
  assert.equal(items[1]!.year, 2020);
  assert.deepEqual(items[1]!.genres, ["Drama", "Mystery"]);

  for (const bad of [
    null,
    {},
    [null],
    [{ percent: 50 }],
    [{ percent: 50, show: { id: 1 } }],
    [{ show: { id: 1, title: "x" } }],
  ]) {
    assert.throws(
      () => parseMyshowsRecommendations(bad),
      SiteError,
      JSON.stringify(bad),
    );
  }
});
