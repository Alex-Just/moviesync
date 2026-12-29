import test from "node:test";
import assert from "node:assert/strict";
import type { ChromeSession } from "../src/browser.ts";
import { SiteError } from "../src/errors.ts";
import { createRecsFetchers } from "../src/recs/fetch.ts";
import type { LetterboxdSeed } from "../src/recs/types.ts";

type MockInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};
type MockResponse = {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
};
type FetchHandler = (url: string, init: MockInit) => MockResponse;

function mockFetch(handler: FetchHandler): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const headers: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [key, value] of init.headers)
          headers[key.toLowerCase()] = value;
      } else {
        for (const [key, value] of Object.entries(init.headers)) {
          if (value !== undefined) headers[key.toLowerCase()] = String(value);
        }
      }
    }
    const response = handler(url, {
      method: init?.method,
      headers,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    return new Response(response.body ?? "", {
      status: response.status ?? 200,
      headers: response.headers ?? {},
    });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

class FakePage {
  htmlQueue: string[] = [""];
  async waitForLoadState(): Promise<void> {}
  async waitForTimeout(): Promise<void> {}
  async content(): Promise<string> {
    if (this.htmlQueue.length > 1) return this.htmlQueue.shift()!;
    return this.htmlQueue[0] ?? "";
  }
  async evaluate(
    fn: (arg: unknown) => unknown,
    arg?: unknown,
  ): Promise<unknown> {
    return fn(arg);
  }
}

class FakeSession {
  pages = new Map<string, FakePage>();
  calls = {
    ensureTab: [] as [string, string][],
    pageFor: [] as [string, string][],
  };
  private readonly htmlForPage: (url: string) => string | string[];
  constructor(htmlForPage: (url: string) => string | string[]) {
    this.htmlForPage = htmlForPage;
  }
  private pageForSite(site: string): FakePage {
    let page = this.pages.get(site);
    if (!page) {
      page = new FakePage();
      this.pages.set(site, page);
    }
    return page;
  }
  async ensureTab(site: string, url: string): Promise<FakePage> {
    this.calls.ensureTab.push([site, url]);
    return this.pageForSite(site);
  }
  async pageFor(site: string, url: string): Promise<FakePage> {
    this.calls.pageFor.push([site, url]);
    const page = this.pageForSite(site);
    const html = this.htmlForPage(url);
    page.htmlQueue = Array.isArray(html) ? [...html] : [html];
    return page;
  }
  chromeSession(): ChromeSession {
    return this as unknown as ChromeSession;
  }
}

function mlApiItem(
  movieId: number,
  title: string,
  overrides: {
    year?: number;
    imdb?: string;
    prediction?: number;
    fallback?: number;
  } = {},
): unknown {
  return {
    movieId,
    movie: {
      title,
      originalTitle: undefined,
      releaseYear: overrides.year ?? 2000,
      imdbMovieId: overrides.imdb,
      runtime: 100,
      genres: ["Drama"],
      avgRating: 4,
      numRatings: 500,
      posterPath: "/p.jpg",
      plotSummary: "Plot.",
    },
    movieUserData: {
      prediction: overrides.prediction ?? 5,
      predictionDetails: {
        components: [
          { pred: overrides.prediction ?? 5, type: "USER" },
          { pred: overrides.fallback ?? 4.5, type: "FALLBACK" },
        ],
      },
    },
  };
}

test("movieLensFeed reads frontpage and recent explore pages into unique stored items", async () => {
  const seenUrls: string[] = [];
  const restore = mockFetch((url) => {
    seenUrls.push(url);
    if (url === "https://movielens.org/api/users/me/frontpage") {
      return {
        body: JSON.stringify({
          data: {
            listOfSearchResults: [
              {
                title: "top picks",
                searchResults: [
                  mlApiItem(1, "The Shawshank Redemption", {
                    year: 1994,
                    imdb: "0111161",
                  }),
                ],
              },
              { title: "your wishlist", searchResults: [] },
            ],
          },
        }),
      };
    }
    const parsed = new URL(url);
    if (
      parsed.origin + parsed.pathname ===
      "https://movielens.org/api/movies/explore"
    ) {
      const page = Number(parsed.searchParams.get("page"));
      const minYear = parsed.searchParams.get("minYear");
      if (!minYear) {
        if (page === 1) {
          return {
            body: JSON.stringify({
              data: {
                searchResults: [
                  mlApiItem(1, "The Shawshank Redemption", {
                    year: 1994,
                    imdb: "0111161",
                  }),
                  mlApiItem(2, "Goodfellas", { year: 1990, imdb: "0099685" }),
                ],
              },
            }),
          };
        }
        return {
          body: JSON.stringify({
            data: { searchResults: [mlApiItem(page + 10, `Explore ${page}`)] },
          }),
        };
      }
      return {
        body: JSON.stringify({
          data: {
            searchResults: [
              mlApiItem(page + 20, `Recent ${page}`, { year: 2024 }),
            ],
          },
        }),
      };
    }
    throw new Error(`Unexpected URL ${url}`);
  });
  try {
    const session = new FakeSession(() => "<html></html>");
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
      now: () => new Date("2026-06-15T12:00:00.000Z"),
    });
    const items = await fetchers.movieLensFeed();
    // Frontpage (Shawshank) merged with explore page 1; Goodfellas + 8 more explore + 9 recent pages.
    assert.equal(items.length, 19);
    const shaw = items.find((item) => item.itemKey === "1");
    assert.ok(shaw);
    assert.equal(shaw.site, "movielens");
    assert.equal(shaw.title, "The Shawshank Redemption");
    assert.equal(shaw.year, 1994);
    assert.equal(shaw.kind, "film");
    assert.equal(shaw.imdbId, "tt0111161");
    assert.equal(shaw.originalTitle, undefined);
    assert.equal(shaw.fetchedAt, "2026-06-15T12:00:00.000Z");
    const payload = shaw.payload as {
      rank?: number;
      section?: string;
      blend: number;
      imdb?: string;
    };
    assert.equal(payload.section, "top picks");
    assert.equal(typeof payload.rank, "number");
    assert.equal(payload.blend, 9.5);
    assert.equal(payload.imdb, "tt0111161");
    assert.equal(session.calls.ensureTab[0]?.[0], "movielens");
    const exploreUrls = seenUrls.filter((url) =>
      url.includes("/api/movies/explore"),
    );
    assert.equal(exploreUrls.length, 18);
    assert.equal(
      exploreUrls.filter((url) => url.includes("minYear=2021")).length,
      9,
    );
    assert.equal(
      exploreUrls.filter((url) => url.includes("hasRated=no")).length,
      18,
    );
  } finally {
    restore();
  }
});

test("movieLensFeed stops explore pagination on an empty later page", async () => {
  const seenUrls: string[] = [];
  const restore = mockFetch((url) => {
    seenUrls.push(url);
    if (url === "https://movielens.org/api/users/me/frontpage") {
      return {
        body: JSON.stringify({
          data: {
            listOfSearchResults: [{ title: "top picks", searchResults: [] }],
          },
        }),
      };
    }
    const parsed = new URL(url);
    const page = Number(parsed.searchParams.get("page"));
    const minYear = parsed.searchParams.get("minYear");
    if (!minYear && page === 2) {
      return {
        body: JSON.stringify({ data: { searchResults: [] } }),
      };
    }
    const movieId = minYear ? 100 + page : 200 + page;
    return {
      body: JSON.stringify({
        data: { searchResults: [mlApiItem(movieId, `Movie ${movieId}`)] },
      }),
    };
  });
  try {
    const session = new FakeSession(() => "<html></html>");
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
      now: () => new Date("2026-06-15T12:00:00.000Z"),
    });
    const items = await fetchers.movieLensFeed();
    assert.equal(items.length, 10);
    const generalPages = seenUrls
      .filter(
        (url) =>
          url.includes("/api/movies/explore") && !url.includes("minYear="),
      )
      .map((url) => Number(new URL(url).searchParams.get("page")));
    assert.deepEqual(generalPages, [1, 2]);
    assert.equal(
      seenUrls.filter((url) => url.includes("minYear=2021")).length,
      9,
    );
  } finally {
    restore();
  }
});

test("movieLensFeed fails closed on HTTP errors and login pages", async () => {
  let mode: "error" | "login" = "error";
  const restore = mockFetch((url) => {
    if (mode === "login") {
      return { body: "<!doctype html><html><body>Sign in</body></html>" };
    }
    if (url.includes("frontpage")) {
      return {
        body: JSON.stringify({
          data: {
            listOfSearchResults: [{ title: "top picks", searchResults: [] }],
          },
        }),
      };
    }
    if (url.includes("page=2")) return { status: 500, body: "oops" };
    return {
      body: JSON.stringify({ data: { searchResults: [mlApiItem(1, "A")] } }),
    };
  });
  try {
    const session = new FakeSession(() => "<html></html>");
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
    });
    await assert.rejects(
      () => fetchers.movieLensFeed(),
      (error: unknown) =>
        error instanceof SiteError && error.kind === "rejected",
    );
    mode = "login";
    await assert.rejects(
      () => fetchers.movieLensFeed(),
      (error: unknown) => error instanceof SiteError && error.kind === "auth",
    );
  } finally {
    restore();
  }
});

const CRITICKER_LISTING = `
<div class='titlegrid_list'>
  <div class='titlecard_container criticker_tooltip' data-bs-title='The Godfather (1972)' data-titlelink='https://www.criticker.com/film/The-Godfather/'>
    <a class='titlecard' href='https://www.criticker.com/film/The-Godfather/' style='background-image: url(https://www.criticker.com/g.webp)'>
      <div class='psilabel'>PSI</div> <div class='psipsi'>100</div>
    </a>
  </div>
  <div class='titlecard_container criticker_tooltip' data-bs-title='Planet Earth (2006)' data-titlelink='https://www.criticker.com/tv/Planet-Earth-2006/'>
    <a class='titlecard' href='https://www.criticker.com/tv/Planet-Earth-2006/' style='background-image: url(https://www.criticker.com/e.webp)'>
      <div class='psilabel'>PSI</div> <div class='psipsi'>95</div>
    </a>
  </div>
  <div class='titlecard_container criticker_tooltip' data-bs-title='No PSI (2000)' data-titlelink='https://www.criticker.com/film/No-PSI/'>
    <a class='titlecard' href='https://www.criticker.com/film/No-PSI/'><div class='psipsi'>?</div></a>
  </div>
</div>`;

test("critickerFeed stores PSI cards and fails on empty pages", async () => {
  let body = CRITICKER_LISTING;
  const restore = mockFetch(() => ({ body }));
  try {
    const session = new FakeSession(() => "<html></html>");
    const fetchers = createRecsFetchers(session.chromeSession(), {
      now: () => new Date("2026-06-15T12:00:00.000Z"),
    });
    const items = await fetchers.critickerFeed();
    assert.equal(items.length, 2);
    assert.equal(items[0]!.site, "criticker");
    assert.equal(
      items[0]!.itemKey,
      "https://www.criticker.com/film/The-Godfather/",
    );
    assert.equal(items[0]!.title, "The Godfather");
    assert.equal(items[0]!.year, 1972);
    assert.equal(items[0]!.kind, "film");
    assert.deepEqual(items[0]!.payload, {
      title: "The Godfather",
      year: 1972,
      kind: "film",
      psi: 100,
      url: "https://www.criticker.com/film/The-Godfather/",
      poster: "https://www.criticker.com/g.webp",
    });
    assert.equal(items[1]!.kind, "tv");
    assert.equal((items[1]!.payload as { psi: number }).psi, 95);
    body = "<html><body>Sign in</body></html>";
    await assert.rejects(
      () => fetchers.critickerFeed(),
      (error: unknown) => error instanceof SiteError && error.kind === "schema",
    );
  } finally {
    restore();
  }
});

function critickerListing(entries: { id: string; psi: number }[]): string {
  return `<div class='titlegrid_list'>${entries
    .map(
      (entry) => `
  <div class='titlecard_container criticker_tooltip' data-bs-title='Film ${entry.id} (2020)' data-titlelink='https://www.criticker.com/film/Film-${entry.id}/'>
    <a class='titlecard' href='https://www.criticker.com/film/Film-${entry.id}/' style='background-image: url(https://www.criticker.com/${entry.id}.webp)'>
      <div class='psilabel'>PSI</div> <div class='psipsi'>${entry.psi}</div>
    </a>
  </div>`,
    )
    .join("")}</div>`;
}

test("critickerFeed paginates unrated pages, dedupes, caps at 180 and keeps earlier pages on later failures", async () => {
  const urls: string[] = [];
  let mode: "failure" | "sparse" | "dense" = "failure";
  let currentPage = 1;
  const restore = mockFetch((url) => {
    urls.push(url);
    const page = Number(new URL(url).searchParams.get("p"));
    currentPage = page;
    if (mode === "failure" && page === 2) {
      return { status: 500, body: "boom" };
    }
    if (mode === "dense") {
      return {
        body: critickerListing(
          Array.from({ length: 70 }, (_, index) => ({
            id: `${page}-${index}`,
            psi: 100 - index,
          })),
        ),
      };
    }
    if (page === 1) {
      return {
        body: critickerListing([
          { id: "a", psi: 100 },
          { id: "b", psi: 99 },
        ]),
      };
    }
    if (page === 2) {
      return {
        body: critickerListing([
          { id: "b", psi: 99 },
          { id: "c", psi: 98 },
        ]),
      };
    }
    return { body: critickerListing([{ id: "d", psi: 97 }]) };
  });
  try {
    const session = new FakeSession(() => "<html></html>");
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
      now: () => new Date("2026-06-15T12:00:00.000Z"),
    });
    const partial = await fetchers.critickerFeed();
    assert.deepEqual(
      partial.map((item) => item.itemKey),
      [
        "https://www.criticker.com/film/Film-a/",
        "https://www.criticker.com/film/Film-b/",
      ],
    );
    assert.deepEqual(urls, [
      "https://www.criticker.com/films/?ratings=unrated&p=1",
      "https://www.criticker.com/films/?ratings=unrated&p=2",
    ]);

    urls.length = 0;
    mode = "sparse";
    const sparse = await fetchers.critickerFeed();
    assert.deepEqual(
      sparse.map((item) => item.itemKey),
      [
        "https://www.criticker.com/film/Film-a/",
        "https://www.criticker.com/film/Film-b/",
        "https://www.criticker.com/film/Film-c/",
        "https://www.criticker.com/film/Film-d/",
      ],
    );
    assert.deepEqual(
      urls.map((url) => new URL(url).searchParams.get("p")),
      ["1", "2", "3"],
    );

    urls.length = 0;
    mode = "dense";
    const dense = await fetchers.critickerFeed();
    assert.equal(dense.length, 180);
    assert.equal(dense[0]?.itemKey, "https://www.criticker.com/film/Film-1-0/");
    assert.equal(
      dense[179]?.itemKey,
      "https://www.criticker.com/film/Film-3-39/",
    );
    assert.deepEqual(
      urls.map((url) => new URL(url).searchParams.get("p")),
      ["1", "2", "3"],
    );
    assert.equal(currentPage, 3);
  } finally {
    restore();
  }
});

function kpHtml(title: string, kpId = "42"): string {
  return `<a class="base-movie-main-info_link" data-test-id="next-link" href="/film/${kpId}/"><span>${title}</span><span>The Original</span><span>, 2024, 1 ч 50 мин</span><span>США • драма</span></a><div>Рейтинг Кинопоиска 8.1</div>`;
}

test("kinopoiskFeed paginates, re-ranks unique cards and keeps earlier pages on later failures", async () => {
  const urls: string[] = [];
  let failPage2 = true;
  const restore = mockFetch((url) => {
    urls.push(url);
    if (url === "https://www.kinopoisk.ru/lists/movies/recommendation/") {
      return { body: kpHtml("First", "101") };
    }
    if (
      url === "https://www.kinopoisk.ru/lists/movies/recommendation/?page=2"
    ) {
      return failPage2
        ? { status: 500, body: "boom" }
        : { body: kpHtml("Second", "102") };
    }
    if (
      url === "https://www.kinopoisk.ru/lists/movies/recommendation/?page=3"
    ) {
      return { status: 404, body: "not found" };
    }
    throw new Error(`Unexpected URL ${url}`);
  });
  try {
    const session = new FakeSession(() => "<html></html>");
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
      now: () => new Date("2026-06-15T12:00:00.000Z"),
    });
    const partial = await fetchers.kinopoiskFeed();
    assert.deepEqual(
      partial.map((item) => [
        item.itemKey,
        (item.payload as { rank: number }).rank,
      ]),
      [["101", 1]],
    );
    assert.deepEqual(urls, [
      "https://www.kinopoisk.ru/lists/movies/recommendation/",
      "https://www.kinopoisk.ru/lists/movies/recommendation/?page=2",
    ]);

    urls.length = 0;
    failPage2 = false;
    const items = await fetchers.kinopoiskFeed();
    assert.deepEqual(
      items.map((item) => [
        item.itemKey,
        (item.payload as { rank: number }).rank,
      ]),
      [
        ["101", 1],
        ["102", 2],
      ],
    );
    assert.deepEqual(urls, [
      "https://www.kinopoisk.ru/lists/movies/recommendation/",
      "https://www.kinopoisk.ru/lists/movies/recommendation/?page=2",
      "https://www.kinopoisk.ru/lists/movies/recommendation/?page=3",
    ]);
  } finally {
    restore();
  }
});

test("kinopoiskFeed parses recommendation cards and rejects empty pages", async () => {
  let body = kpHtml("Оригинал");
  const restore = mockFetch(() => ({ body }));
  try {
    const session = new FakeSession(() => "<html></html>");
    const fetchers = createRecsFetchers(session.chromeSession(), {
      now: () => new Date("2026-06-15T12:00:00.000Z"),
    });
    const items = await fetchers.kinopoiskFeed();
    assert.equal(items.length, 1);
    assert.equal(items[0]!.itemKey, "42");
    assert.equal(items[0]!.title, "Оригинал");
    assert.equal(items[0]!.originalTitle, "The Original");
    assert.equal(items[0]!.year, 2024);
    assert.equal(items[0]!.kind, "film");
    assert.deepEqual(items[0]!.payload, {
      rank: 1,
      kpId: "42",
      title: "Оригинал",
      originalTitle: "The Original",
      year: 2024,
      kind: "film",
      rating: 8.1,
      countries: ["США"],
      url: "https://www.kinopoisk.ru/film/42/",
    });
    body = "<html><body>Nothing here</body></html>";
    await assert.rejects(
      () => fetchers.kinopoiskFeed(),
      (error: unknown) => error instanceof SiteError && error.kind === "schema",
    );
  } finally {
    restore();
  }
});

function imdbTitleHtml(
  name: string,
  type: string,
  date: string,
  rating: number,
): string {
  return `<html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": type,
    name,
    image: "https://imdb.example/poster.jpg",
    description: `${name} description.`,
    datePublished: date,
    genre: ["Drama"],
    aggregateRating: { ratingValue: rating, ratingCount: 1234 },
  })}</script></head><body></body></html>`;
}

const IMDB_PICKS_RENDERED = `
<html><body>
  <a class="title" href="/title/tt0113277/?ref_=watch_tpks_t_1_tp_mxtp"><span data-testid="title">Heat</span></a>
  <a class="poster" href="/title/tt33539520/?ref_=watch_tpks_t_2_tp_mxp"></a>
  <a class="title" href="/title/tt33539520/?ref_=watch_tpks_t_2_tp_mxtp"><span data-testid="title">Neagley</span></a>
</body></html>`;

test("imdbFeed waits for rendered top picks and enriches picks from title JSON-LD", async () => {
  const fetched: string[] = [];
  const restore = mockFetch((url) => {
    fetched.push(url);
    if (url === "https://www.imdb.com/title/tt0113277/") {
      return { body: imdbTitleHtml("Heat", "Movie", "1995-12-15", 8.3) };
    }
    if (url === "https://www.imdb.com/title/tt33539520/") {
      return { body: imdbTitleHtml("Neagley", "TVSeries", "2026-09-16", 7.6) };
    }
    throw new Error(`Unexpected URL ${url}`);
  });
  try {
    const session = new FakeSession((url) =>
      url === "https://www.imdb.com/what-to-watch/top-picks/"
        ? ["<html><body>skeleton</body></html>", IMDB_PICKS_RENDERED]
        : "<html></html>",
    );
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
      now: () => new Date("2026-06-15T12:00:00.000Z"),
      imdbPollAttempts: 5,
    });
    const items = await fetchers.imdbFeed();
    assert.equal(items.length, 2);
    assert.deepEqual(
      items.map((item) => item.itemKey),
      ["tt0113277", "tt33539520"],
    );
    assert.equal(items[0]!.imdbId, "tt0113277");
    assert.equal(items[0]!.title, "Heat");
    assert.equal(items[0]!.year, 1995);
    assert.equal(items[0]!.kind, "film");
    assert.equal(items[0]!.fetchedAt, "2026-06-15T12:00:00.000Z");
    const heat = items[0]!.payload as {
      rank: number;
      tt: string;
      kind: string;
      year: number;
      rating: number;
      votes: number;
      genres: string[];
      imdbType: string;
    };
    assert.equal(heat.rank, 1);
    assert.equal(heat.kind, "film");
    assert.equal(heat.year, 1995);
    assert.equal(heat.rating, 8.3);
    assert.equal(heat.votes, 1234);
    assert.deepEqual(heat.genres, ["Drama"]);
    const neagley = items[1]!.payload as {
      rank: number;
      kind: string;
      imdbType: string;
      year: number;
    };
    assert.equal(neagley.rank, 2);
    assert.equal(neagley.kind, "tv");
    assert.equal(neagley.imdbType, "TVSeries");
    assert.equal(neagley.year, 2026);
    assert.deepEqual(fetched, [
      "https://www.imdb.com/title/tt0113277/",
      "https://www.imdb.com/title/tt33539520/",
    ]);
    assert.deepEqual(session.calls.pageFor[0], [
      "imdb",
      "https://www.imdb.com/what-to-watch/top-picks/",
    ]);
  } finally {
    restore();
  }
});

test("imdbFeed caps top picks at 36 and enriches them in rank order", async () => {
  const picksHtml = `<html><body>${Array.from({ length: 40 }, (_, index) => {
    const n = index + 1;
    const tt = `tt${String(n).padStart(7, "0")}`;
    return `<a class="title" href="/title/${tt}/?ref_=watch_tpks_t_${n}_tp_mxtp"><span data-testid="title">Title ${n}</span></a>`;
  }).join("")}</body></html>`;
  const titleFetches: string[] = [];
  const restore = mockFetch((url) => {
    const match = /\/title\/(tt\d+)\//.exec(url);
    if (!match) throw new Error(`Unexpected URL ${url}`);
    const tt = match[1]!;
    titleFetches.push(tt);
    const n = Number(tt.slice(2));
    return {
      body: imdbTitleHtml(`Title ${n}`, "Movie", "2000-01-01", 8),
    };
  });
  try {
    const session = new FakeSession((url) =>
      url.includes("top-picks") ? picksHtml : "<html></html>",
    );
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
      now: () => new Date("2026-06-15T12:00:00.000Z"),
      imdbPollAttempts: 2,
    });
    const items = await fetchers.imdbFeed();
    assert.equal(items.length, 36);
    assert.equal(titleFetches.length, 36);
    assert.equal(items[0]?.itemKey, "tt0000001");
    const last = items[35];
    assert.ok(last);
    assert.equal(last.itemKey, "tt0000036");
    assert.equal((last.payload as { rank: number }).rank, 36);
  } finally {
    restore();
  }
});

test("imdbFeed fails when top picks never render or a title request fails", async () => {
  const restore = mockFetch((url) => {
    if (url.includes("/title/tt0113277/")) return { status: 500, body: "boom" };
    return { body: imdbTitleHtml("Heat", "Movie", "1995-12-15", 8.3) };
  });
  try {
    const skel = new FakeSession(() => "<html><body>skeleton</body></html>");
    const fetchersSkel = createRecsFetchers(skel.chromeSession(), {
      sleep: async () => {},
      imdbPollAttempts: 3,
    });
    await assert.rejects(
      () => fetchersSkel.imdbFeed(),
      (error: unknown) => error instanceof SiteError && error.kind === "schema",
    );
    const session = new FakeSession((url) =>
      url.includes("top-picks")
        ? `<a href="/title/tt0113277/?ref_=watch_tpks_t_1_tp_mxtp">Heat</a>`
        : "<html></html>",
    );
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
    });
    await assert.rejects(
      () => fetchers.imdbFeed(),
      (error: unknown) =>
        error instanceof SiteError && error.kind === "rejected",
    );
  } finally {
    restore();
  }
});

test("myshowsFeed obtains a session token, calls recommendation.Get and rejects RPC/auth errors", async () => {
  const requests: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }[] = [];
  let rpcResponse: MockResponse = {
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: [
        {
          percent: 96,
          show: {
            id: 50,
            title: "Some Show",
            titleOriginal: "Original Show",
            year: 2020,
            rating: 4.4,
            voted: 123,
            image: "https://myshows.example/s.jpg",
            genres: [{ title: "Drama" }, { title: "Comedy" }],
          },
        },
      ],
    }),
  };
  let sessionResponse: MockResponse = {
    body: JSON.stringify({ token: "session-token" }),
  };
  let rpcByCount: Record<number, MockResponse> | undefined;
  const restore = mockFetch((url, init) => {
    requests.push({
      url,
      method: init.method,
      headers: init.headers,
      body: init.body,
    });
    if (url === "https://en.myshows.me/api/session") return sessionResponse;
    if (url === "https://en.myshows.me/v3/rpc/") {
      if (rpcByCount) {
        const body = JSON.parse(init.body ?? "{}") as {
          params?: { count?: number };
        };
        const byCount = rpcByCount[body.params?.count ?? -1];
        if (byCount) return byCount;
      }
      return rpcResponse;
    }
    throw new Error(`Unexpected URL ${url}`);
  });
  try {
    const session = new FakeSession(() => "<html></html>");
    const fetchers = createRecsFetchers(session.chromeSession(), {
      now: () => new Date("2026-06-15T12:00:00.000Z"),
    });
    const items = await fetchers.myshowsFeed();
    assert.equal(items.length, 1);
    assert.equal(items[0]!.itemKey, "50");
    assert.equal(items[0]!.kind, "tv");
    assert.equal(items[0]!.title, "Some Show");
    assert.equal(items[0]!.originalTitle, "Original Show");
    assert.deepEqual(items[0]!.payload, {
      rank: 1,
      percent: 96,
      showId: "50",
      title: "Some Show",
      titleOriginal: "Original Show",
      year: 2020,
      rating: 4.4,
      voted: 123,
      image: "https://myshows.example/s.jpg",
      genres: ["Drama", "Comedy"],
      url: "https://en.myshows.me/shows/50/",
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[0]!.method, "PUT");
    assert.equal(requests[0]!.body, JSON.stringify({ locale: "en" }));
    assert.equal(requests[1]!.method, "POST");
    assert.equal(requests[1]!.headers?.authorization2, "Bearer session-token");
    assert.equal(requests[1]!.headers?.["x-apisrv-sql"], "true");
    assert.deepEqual(JSON.parse(requests[1]!.body ?? "{}"), {
      jsonrpc: "2.0",
      id: 1,
      method: "recommendation.Get",
      params: { count: 300 },
    });

    requests.length = 0;
    rpcByCount = {
      300: {
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          error: { code: 400, message: "count too large" },
        }),
      },
      100: {
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: [
            {
              percent: 90,
              show: { id: 51, title: "Fallback Show", year: 2021 },
            },
          ],
        }),
      },
    };
    const fallbackItems = await fetchers.myshowsFeed();
    assert.equal(fallbackItems.length, 1);
    assert.equal(fallbackItems[0]?.itemKey, "51");
    assert.deepEqual(
      requests
        .filter((request) => request.url === "https://en.myshows.me/v3/rpc/")
        .map((request) => JSON.parse(request.body ?? "{}").params),
      [{ count: 300 }, { count: 100 }],
    );
    rpcByCount = undefined;

    requests.length = 0;
    rpcResponse = {
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        error: { code: 401, message: "bad session" },
      }),
    };
    await assert.rejects(
      () => fetchers.myshowsFeed(),
      (error: unknown) =>
        error instanceof SiteError &&
        error.kind === "auth" &&
        error.message.includes("bad session"),
    );
    assert.equal(
      requests.filter(
        (request) => request.url === "https://en.myshows.me/v3/rpc/",
      ).length,
      1,
    );

    rpcResponse = {
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: "nope" }),
    };
    await assert.rejects(
      () => fetchers.myshowsFeed(),
      (error: unknown) => error instanceof SiteError && error.kind === "schema",
    );

    sessionResponse = { status: 401, body: "nope" };
    await assert.rejects(
      () => fetchers.myshowsFeed(),
      (error: unknown) => error instanceof SiteError && error.kind === "auth",
    );
  } finally {
    restore();
  }
});

function lbHtml(rows: { slug: string; title: string; year: number }[]): string {
  return `<html><body>${rows
    .map(
      (row) =>
        `<a href="/film/${row.slug}/"><span class="film-title">${row.title}</span> <span class="film-year">(${row.year})</span></a>`,
    )
    .join("")}</body></html>`;
}

test("letterboxdFeed polls hydrated similar pages, aggregates seeds and validates rows", async () => {
  const seedA: LetterboxdSeed = {
    titleId: "tt1",
    title: "Seed A",
    normalized: 10,
    slug: "seed-a",
  };
  const seedB: LetterboxdSeed = {
    titleId: "tt2",
    title: "Seed B",
    year: 2001,
    normalized: 8,
    slug: "seed-b",
  };
  const rows = [
    { slug: "sing-sing-2023", title: "Sing Sing", year: 2023 },
    { slug: "heat-1995", title: "Heat", year: 1995 },
    { slug: "cool-hand-luke", title: "Cool Hand Luke", year: 1967 },
  ];
  const restore = mockFetch(() => ({ body: "unused" }));
  try {
    const session = new FakeSession((url) => {
      if (url.includes("/film/seed-a/similar/")) {
        return [
          "<html><body>skeleton</body></html>",
          lbHtml([...rows, { slug: "seed-a", title: "Seed A", year: 2000 }]),
        ];
      }
      if (url.includes("/film/seed-b/similar/")) return lbHtml(rows);
      throw new Error(`Unexpected page URL ${url}`);
    });
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
      now: () => new Date("2026-06-15T12:00:00.000Z"),
      letterboxdPollAttempts: 3,
      letterboxdPollMs: 0,
    });
    assert.deepEqual(await fetchers.letterboxdFeed([]), []);
    assert.equal(session.calls.pageFor.length, 0);

    const items = await fetchers.letterboxdFeed([seedA, seedB]);
    assert.equal(items.length, 3);
    assert.deepEqual(
      items.map((item) => item.itemKey),
      ["sing-sing-2023", "heat-1995", "cool-hand-luke"],
    );
    const sing = items[0]!;
    assert.equal(sing.site, "letterboxd");
    assert.equal(sing.kind, "film");
    assert.equal(sing.title, "Sing Sing");
    assert.equal(sing.year, 2023);
    assert.equal(sing.fetchedAt, "2026-06-15T12:00:00.000Z");
    const payload = sing.payload as {
      score: number;
      hits: { seed: string; rank: number }[];
    };
    assert.equal(payload.score, 1.8); // seed A weight 1 + seed B weight 0.8
    assert.equal(payload.hits.length, 2);
    assert.deepEqual(
      payload.hits.map((hit) => hit.seed),
      ["Seed A", "Seed B"],
    );
    assert.equal((items[1]!.payload as { score: number }).score, 1.35);
    assert.equal((items[2]!.payload as { score: number }).score, 0.9);
    assert.deepEqual(
      session.calls.pageFor.map((call) => call[1]),
      [
        "https://letterboxd.com/film/seed-a/similar/",
        "https://letterboxd.com/film/seed-b/similar/",
      ],
    );

    const stuck = new FakeSession(() => "<html><body>skeleton</body></html>");
    const stuckFetchers = createRecsFetchers(stuck.chromeSession(), {
      sleep: async () => {},
      letterboxdPollAttempts: 2,
      letterboxdPollMs: 0,
    });
    await assert.rejects(
      () => stuckFetchers.letterboxdFeed([seedA]),
      (error: unknown) => error instanceof SiteError && error.kind === "schema",
    );

    // A rendered Similar Films shell with no results is a legitimate empty seed.
    const emptyShell =
      "<html><body>Browse all similar films — Powered by Nanocrowd</body></html>";
    const mixed = new FakeSession((url) =>
      url.includes("/film/seed-a/similar/") ? emptyShell : lbHtml(rows),
    );
    const mixedFetchers = createRecsFetchers(mixed.chromeSession(), {
      sleep: async () => {},
      letterboxdPollAttempts: 2,
      letterboxdPollMs: 0,
    });
    const mixedItems = await mixedFetchers.letterboxdFeed([seedA, seedB]);
    assert.equal(mixedItems.length, 3);
    // Seed A had no similar films, so only Seed B's 0.8 weight contributes.
    assert.equal((mixedItems[0]!.payload as { score: number }).score, 0.8);
    assert.deepEqual(
      (mixedItems[0]!.payload as { hits: { seed: string }[] }).hits.map(
        (hit) => hit.seed,
      ),
      ["Seed B"],
    );

    const allEmpty = new FakeSession(() => emptyShell);
    const allEmptyFetchers = createRecsFetchers(allEmpty.chromeSession(), {
      sleep: async () => {},
      letterboxdPollAttempts: 2,
      letterboxdPollMs: 0,
    });
    await assert.rejects(
      () => allEmptyFetchers.letterboxdFeed([seedA]),
      (error: unknown) =>
        error instanceof SiteError &&
        error.kind === "schema" &&
        error.message.includes("no rows for any favorite"),
    );
  } finally {
    restore();
  }
});

const CRITICKER_SEARCH_HTML = `<div class="sr_results_div">
  <div class='titlerow'>
    <div class='titlerow_name'><a href='https://www.criticker.com/film/Godzilla-Minus-One/'>Godzilla Minus One (2023)</a></div>
    <div class='psipsi'>100</div>
  </div>
  <div class='titlerow'>
    <div class='titlerow_name'><a href='https://www.criticker.com/tv/Planet-Earth-2006/'>Planet Earth (2006)</a></div>
    <div class='psipsi'>95</div>
  </div>
</div>`;

test("critickerLookup parses PSI search results and distinguishes misses from broken pages", async () => {
  const urls: string[] = [];
  let body = CRITICKER_SEARCH_HTML;
  const restore = mockFetch((url) => {
    urls.push(url);
    return { body };
  });
  try {
    const session = new FakeSession(() => "<html></html>");
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
    });
    assert.deepEqual(
      await fetchers.critickerLookup("Godzilla Minus One", 2023, "film"),
      {
        found: true,
        psi: 100,
        url: "https://www.criticker.com/film/Godzilla-Minus-One/",
        matchedTitle: "Godzilla Minus One",
        kind: "film",
        matchedYear: 2023,
      },
    );
    assert.match(
      urls[0]!,
      /^https:\/\/www\.criticker\.com\/\?type=films&search=Godzilla%20Minus%20One$/,
    );
    assert.deepEqual(
      await fetchers.critickerLookup("Godzilla Minus One", 2020, "film"),
      { found: false },
    );
    assert.deepEqual(
      await fetchers.critickerLookup("Planet Earth", 2006, "tv"),
      {
        found: true,
        psi: 95,
        url: "https://www.criticker.com/tv/Planet-Earth-2006/",
        matchedTitle: "Planet Earth",
        kind: "tv",
        matchedYear: 2006,
      },
    );
    assert.match(urls[2]!, /type=tv&search=Planet%20Earth$/);

    body = `<div class="sr_results_div"><div class='titlerow'>
      <div class='titlerow_name'><a href='https://www.criticker.com/tv/Demon-Slayer/'>Demon Slayer: Kimetsu no Yaiba (2019)</a></div>
      <div class='psipsi'>92</div>
    </div></div>`;
    assert.deepEqual(
      await fetchers.critickerLookup("Demon Slayer", 2019, "tv"),
      { found: false },
    );
    assert.deepEqual(
      await fetchers.critickerLookup("Demon Slayer", 2019, "tv", [
        "Demon Slayer",
        "Demon Slayer: Kimetsu no Yaiba",
      ]),
      {
        found: true,
        psi: 92,
        url: "https://www.criticker.com/tv/Demon-Slayer/",
        matchedTitle: "Demon Slayer: Kimetsu no Yaiba",
        kind: "tv",
        matchedYear: 2019,
      },
    );

    body = "<html><body>No results found for that search.</body></html>";
    assert.deepEqual(await fetchers.critickerLookup("Missing", 2000), {
      found: false,
    });

    body = "<html><body>0 films match Missing</body></html>";
    assert.deepEqual(await fetchers.critickerLookup("Missing", 2000), {
      found: false,
    });

    body = "<html><body>Please sign in to continue</body></html>";
    await assert.rejects(
      () => fetchers.critickerLookup("Missing", 2000),
      (error: unknown) => error instanceof SiteError && error.kind === "schema",
    );

    // A transient unexpected page is retried once before failing closed.
    body = "<html><body></body></html>";
    await assert.rejects(
      () => fetchers.critickerLookup("Transient", 2000),
      (error: unknown) => error instanceof SiteError && error.kind === "schema",
    );
    let crCalls = 0;
    const flakyRestore = mockFetch(() => {
      crCalls += 1;
      return {
        body:
          crCalls === 1
            ? "<html><body>temporary hiccup</body></html>"
            : CRITICKER_SEARCH_HTML,
      };
    });
    try {
      const flakySession = new FakeSession(() => "<html></html>");
      const flakyFetchers = createRecsFetchers(flakySession.chromeSession(), {
        sleep: async () => {},
      });
      const retried = await flakyFetchers.critickerLookup(
        "Godzilla Minus One",
        2023,
        "film",
      );
      assert.equal(retried.found, true);
      assert.equal(retried.psi, 100);
      assert.equal(crCalls, 2);
    } finally {
      flakyRestore();
    }
  } finally {
    restore();
  }
});

test("movielensLookup matches by IMDb ID or title/year and fails closed on schema/auth errors", async () => {
  const urls: string[] = [];
  let response: MockResponse = {
    body: JSON.stringify({
      data: {
        searchResults: [
          mlApiItem(1, "Other Film", { year: 1990, imdb: "tt0000001" }),
          mlApiItem(2, "Cool Hand Luke", { year: 1967, imdb: "0061512" }),
          { movieId: 3, movie: { title: "Unrated Entry" }, movieUserData: {} },
        ],
      },
    }),
  };
  const restore = mockFetch((url) => {
    urls.push(url);
    return response;
  });
  try {
    const session = new FakeSession(() => "<html></html>");
    const fetchers = createRecsFetchers(session.chromeSession(), {
      sleep: async () => {},
    });
    const byImdb = await fetchers.movielensLookup(
      "Whatever",
      undefined,
      "tt0000001",
    );
    assert.equal(byImdb.found, true);
    assert.equal(byImdb.item?.movieId, "1");
    const parsed = new URL(urls[0]!);
    assert.equal(
      parsed.origin + parsed.pathname,
      "https://movielens.org/api/movies/explore",
    );
    assert.equal(parsed.searchParams.get("q"), "Whatever");
    assert.equal(parsed.searchParams.get("hasRated"), "no");
    assert.equal(parsed.searchParams.get("num"), "8");

    const byTitle = await fetchers.movielensLookup("Cool Hand Luke", 1967);
    assert.equal(byTitle.found, true);
    assert.equal(byTitle.item?.movieId, "2");
    assert.equal(byTitle.item?.blend, 9.5);
    assert.deepEqual(await fetchers.movielensLookup("Cool Hand Luke", 2020), {
      found: false,
    });
    assert.deepEqual(
      await fetchers.movielensLookup("Unrated Entry", undefined),
      { found: false },
    );

    response = { body: JSON.stringify({ data: {} }) };
    await assert.rejects(
      () => fetchers.movielensLookup("Cool Hand Luke", 1967),
      (error: unknown) => error instanceof SiteError && error.kind === "schema",
    );
    response = { body: "<!doctype html><html><body>Login</body></html>" };
    await assert.rejects(
      () => fetchers.movielensLookup("Cool Hand Luke", 1967),
      (error: unknown) => error instanceof SiteError && error.kind === "auth",
    );
    response = { status: 401, body: "nope" };
    await assert.rejects(
      () => fetchers.movielensLookup("Cool Hand Luke", 1967),
      (error: unknown) => error instanceof SiteError && error.kind === "auth",
    );
  } finally {
    restore();
  }
});
