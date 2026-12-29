import { isChallengeTitle, pageFetch, safePageContent } from "../browser.ts";
import type { ChromeSession } from "../browser.ts";
import { SiteError } from "../errors.ts";
import { normalizeImdbId, normalizeTitle } from "./score.ts";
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
} from "./parse.ts";
import type {
  CrFeedItem,
  CrLookupResult,
  ImdbFeedItem,
  KpFeedItem,
  LbFeedItem,
  LetterboxdSeed,
  MlFeedItem,
  MlLookupResult,
  MsFeedItem,
  RecKind,
  StoredSourceItem,
} from "./types.ts";

export interface RecsFetchers {
  movieLensFeed(): Promise<StoredSourceItem[]>;
  critickerFeed(): Promise<StoredSourceItem[]>;
  kinopoiskFeed(): Promise<StoredSourceItem[]>;
  imdbFeed(): Promise<StoredSourceItem[]>;
  myshowsFeed(): Promise<StoredSourceItem[]>;
  letterboxdFeed(seeds: LetterboxdSeed[]): Promise<StoredSourceItem[]>;
  critickerLookup(
    query: string,
    year: number | undefined,
    kind?: RecKind,
    aliases?: string[],
  ): Promise<CrLookupResult>;
  movielensLookup(
    query: string,
    year: number | undefined,
    imdbId?: string,
  ): Promise<MlLookupResult>;
}

export interface FetcherOptions {
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  imdbPollAttempts?: number;
  imdbPollMs?: number;
  letterboxdPollAttempts?: number;
  letterboxdPollMs?: number;
}

const MOVIELENS_TAB_URL =
  "https://movielens.org/profile/settings/import-export";
const MOVIELENS_FRONTPAGE_URL = "https://movielens.org/api/users/me/frontpage";
const MOVIELENS_EXPLORE_URL = "https://movielens.org/api/movies/explore";
const MOVIELENS_EXPLORE_PAGES = 9;
const MOVIELENS_SEARCH_LIMIT = 8;

const CRITICKER_TAB_URL = "https://www.criticker.com/ratings/";
const CRITICKER_UNRATED_URL =
  "https://www.criticker.com/films/?ratings=unrated";
const CRITICKER_FEED_PAGES = 3;
const CRITICKER_FEED_LIMIT = 180;

const KINOPOISK_TAB_URL = "https://www.kinopoisk.ru/";
const KINOPOISK_RECS_URL =
  "https://www.kinopoisk.ru/lists/movies/recommendation/";
const KINOPOISK_RECS_PAGES = 3;

const IMDB_TOP_PICKS_URL = "https://www.imdb.com/what-to-watch/top-picks/";
const IMDB_TOP_PICK_LIMIT = 36;

const MYSHOWS_HOME_URL = "https://en.myshows.me/";
const MYSHOWS_SESSION_URL = "https://en.myshows.me/api/session";
const MYSHOWS_RPC_URL = "https://en.myshows.me/v3/rpc/";
const MYSHOWS_RECOMMENDATION_LIMIT = 300;
const MYSHOWS_FALLBACK_RECOMMENDATION_LIMIT = 100;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function looksLikeHtml(text: string): boolean {
  return /^\s*(?:<!doctype html|<html)/i.test(text.slice(0, 500));
}

function isChallengeText(text: string): boolean {
  return /just a moment|verifying you are human|attention required|let'?s confirm you are human|security verification|checking your browser|ddos-guard|captcha/i.test(
    text.slice(0, 2000),
  );
}

function ensureHttpOk(
  res: { status: number; text: string },
  what: string,
): void {
  if (res.status === 401 || res.status === 403) {
    throw new SiteError(
      isChallengeText(res.text) ? "challenge" : "auth",
      `${what} rejected the session (HTTP ${res.status})`,
      { status: res.status },
    );
  }
  if (res.status === 429) {
    throw new SiteError("rate_limit", `${what} rate-limited (HTTP 429)`, {
      status: 429,
    });
  }
  if (res.status < 200 || res.status >= 300) {
    throw new SiteError("rejected", `${what} returned HTTP ${res.status}`, {
      status: res.status,
    });
  }
}

function ensureHtmlOk(
  res: { status: number; text: string },
  what: string,
): void {
  ensureHttpOk(res, what);
  if (isChallengeText(res.text) || isChallengeTitle(res.text.slice(0, 400))) {
    throw new SiteError("challenge", `${what} hit a human check`);
  }
}

function parseJson(text: string, what: string): unknown {
  if (looksLikeHtml(text)) {
    throw new SiteError(
      isChallengeText(text) ? "challenge" : "auth",
      `${what} returned a login or challenge page (session expired)`,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new SiteError("schema", `${what} returned invalid JSON`);
  }
}

function ensureJsonOk(
  res: { status: number; text: string },
  what: string,
): unknown {
  ensureHttpOk(res, what);
  return parseJson(res.text, what);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stored(
  site: StoredSourceItem["site"],
  itemKey: string,
  payload: object,
  fetchedAt: string,
): StoredSourceItem {
  const fields = payload as Record<string, unknown>;
  const item: StoredSourceItem = {
    site,
    itemKey,
    title:
      typeof fields.title === "string" && fields.title !== ""
        ? fields.title
        : itemKey,
    payload,
    fetchedAt,
  };
  if (typeof fields.originalTitle === "string" && fields.originalTitle)
    item.originalTitle = fields.originalTitle;
  else if (typeof fields.titleOriginal === "string" && fields.titleOriginal)
    item.originalTitle = fields.titleOriginal;
  if (typeof fields.year === "number" && Number.isFinite(fields.year))
    item.year = fields.year;
  if (fields.kind === "film" || fields.kind === "tv") {
    item.kind = fields.kind;
  } else if (site === "movielens" || site === "letterboxd") {
    item.kind = "film";
  } else if (site === "myshows") {
    item.kind = "tv";
  }
  if (typeof fields.imdb === "string") {
    const imdb = normalizeImdbId(fields.imdb);
    if (imdb) item.imdbId = imdb;
  }
  if (typeof fields.tt === "string") {
    const imdb = normalizeImdbId(fields.tt);
    if (imdb) item.imdbId = imdb;
  }
  return item;
}

type LbSimilarRow = Parameters<typeof aggregateLetterboxdSimilar>[1][number];

export function createRecsFetchers(
  session: ChromeSession,
  options: FetcherOptions = {},
): RecsFetchers {
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => new Date());

  async function movieLensFeed(): Promise<StoredSourceItem[]> {
    const page = await session.ensureTab("movielens", MOVIELENS_TAB_URL);
    const getJson = async (url: string, what: string): Promise<unknown> => {
      const res = await pageFetch(page, url);
      return ensureJsonOk(res, what);
    };
    const frontpage = parseMovieLensFrontpageJson(
      await getJson(MOVIELENS_FRONTPAGE_URL, "MovieLens frontpage"),
    );
    const items = new Map<string, MlFeedItem>();
    const add = (item: MlFeedItem): void => {
      const existing = items.get(item.movieId);
      if (!existing) {
        items.set(item.movieId, { ...item });
        return;
      }
      if (existing.rank === undefined && item.rank !== undefined)
        existing.rank = item.rank;
      if (!existing.section && item.section) existing.section = item.section;
      if (!existing.posterPath && item.posterPath)
        existing.posterPath = item.posterPath;
      if (!existing.originalTitle && item.originalTitle)
        existing.originalTitle = item.originalTitle;
    };
    for (const section of frontpage) {
      for (const item of section.items) add(item);
    }
    let mlRank = 0;
    const fetchExplore = async (minYear: number | undefined): Promise<void> => {
      for (let pageNo = 1; pageNo <= MOVIELENS_EXPLORE_PAGES; pageNo += 1) {
        const params = new URLSearchParams({
          hasRated: "no",
          sortBy: "prediction",
          page: String(pageNo),
        });
        if (minYear !== undefined) params.set("minYear", String(minYear));
        const label = `MovieLens explore page ${pageNo}${minYear !== undefined ? ` (from ${minYear})` : ""}`;
        let parsed: ReturnType<typeof parseMovieLensExploreJson>;
        try {
          parsed = parseMovieLensExploreJson(
            await getJson(
              `${MOVIELENS_EXPLORE_URL}?${params.toString()}`,
              label,
            ),
          );
        } catch (error) {
          if (
            pageNo > 1 &&
            error instanceof SiteError &&
            error.kind === "schema" &&
            error.message.includes("is empty")
          ) {
            break;
          }
          throw error;
        }
        for (const item of parsed) {
          mlRank += 1;
          add({ ...item, rank: mlRank });
        }
        await sleep(200);
      }
    };
    await fetchExplore(undefined);
    await fetchExplore(now().getUTCFullYear() - 5);
    const fetchedAt = now().toISOString();
    return [...items.values()].map((item) =>
      stored("movielens", item.movieId, item, fetchedAt),
    );
  }

  async function critickerFeed(): Promise<StoredSourceItem[]> {
    const page = await session.ensureTab("criticker", CRITICKER_TAB_URL);
    const rowsByLink = new Map<
      string,
      ReturnType<typeof parseCritickerListingPsiHtml>[number]
    >();
    for (
      let pageNo = 1;
      pageNo <= CRITICKER_FEED_PAGES && rowsByLink.size < CRITICKER_FEED_LIMIT;
      pageNo += 1
    ) {
      let res: { status: number; text: string };
      try {
        res = await pageFetch(page, `${CRITICKER_UNRATED_URL}&p=${pageNo}`);
        ensureHtmlOk(res, `Criticker unrated films page ${pageNo}`);
      } catch (error) {
        if (pageNo === 1) throw error;
        break;
      }
      const rows = parseCritickerListingPsiHtml(res.text).filter(
        (row) => row.psi !== undefined,
      );
      if (rows.length === 0) {
        if (pageNo === 1) {
          throw new SiteError(
            "schema",
            "Criticker unrated films page had no PSI cards (session expired or layout changed)",
          );
        }
        break;
      }
      let added = 0;
      for (const row of rows) {
        if (
          rowsByLink.has(row.link) ||
          rowsByLink.size >= CRITICKER_FEED_LIMIT
        ) {
          continue;
        }
        rowsByLink.set(row.link, row);
        added += 1;
      }
      if (added === 0) break;
      if (
        pageNo < CRITICKER_FEED_PAGES &&
        rowsByLink.size < CRITICKER_FEED_LIMIT
      ) {
        await sleep(300);
      }
    }
    const fetchedAt = now().toISOString();
    return [...rowsByLink.values()].map((row) => {
      const payload: CrFeedItem = {
        title: row.title,
        kind: row.kind,
        psi: row.psi!,
        url: row.link,
      };
      if (row.year !== undefined) payload.year = row.year;
      if (row.poster) payload.poster = row.poster;
      return stored("criticker", row.link, payload, fetchedAt);
    });
  }

  async function kinopoiskFeed(): Promise<StoredSourceItem[]> {
    const page = await session.ensureTab("kinopoisk", KINOPOISK_TAB_URL);
    const byId = new Map<string, KpFeedItem>();
    for (let pageNo = 1; pageNo <= KINOPOISK_RECS_PAGES; pageNo += 1) {
      const url =
        pageNo === 1
          ? KINOPOISK_RECS_URL
          : `${KINOPOISK_RECS_URL}?page=${pageNo}`;
      let res: { status: number; text: string };
      try {
        res = await pageFetch(page, url);
        ensureHtmlOk(res, `Kinopoisk recommendations page ${pageNo}`);
      } catch (error) {
        if (pageNo === 1) throw error;
        break;
      }
      const items = parseKinopoiskRecommendationsHtml(res.text);
      if (items.length === 0) {
        if (pageNo === 1) {
          throw new SiteError(
            "schema",
            "Kinopoisk recommendations page had no title cards (session expired or layout changed)",
          );
        }
        break;
      }
      let added = 0;
      for (const item of items) {
        if (byId.has(item.kpId)) continue;
        byId.set(item.kpId, { ...item, rank: byId.size + 1 });
        added += 1;
      }
      if (added === 0) break;
      if (pageNo < KINOPOISK_RECS_PAGES) await sleep(300);
    }
    const fetchedAt = now().toISOString();
    return [...byId.values()].map((item: KpFeedItem) =>
      stored("kinopoisk", item.kpId, item, fetchedAt),
    );
  }

  async function imdbFeed(): Promise<StoredSourceItem[]> {
    const page = await session.pageFor("imdb", IMDB_TOP_PICKS_URL);
    const attempts = options.imdbPollAttempts ?? 12;
    const pollMs = options.imdbPollMs ?? 500;
    let picks: { rank: number; tt: string; title: string }[] = [];
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        picks = parseImdbTopPicksHtml(await safePageContent(page));
      } catch {
        picks = [];
      }
      if (picks.length > 0) break;
      await sleep(pollMs);
    }
    if (picks.length === 0) {
      throw new SiteError(
        "schema",
        "IMDb Top Picks had no rendered title links (challenge or layout changed)",
      );
    }
    const fetchedAt = now().toISOString();
    const items: StoredSourceItem[] = [];
    const selected = picks.slice(0, IMDB_TOP_PICK_LIMIT);
    for (const [index, pick] of selected.entries()) {
      const res = await pageFetch(
        page,
        `https://www.imdb.com/title/${pick.tt}/`,
      );
      ensureHtmlOk(res, `IMDb title ${pick.tt}`);
      const detail = parseImdbTitleHtml(res.text, pick.tt);
      const tt = normalizeImdbId(pick.tt) ?? pick.tt;
      const item: ImdbFeedItem = {
        ...detail,
        rank: pick.rank,
        tt,
        title: detail.title || pick.title,
      };
      items.push(stored("imdb", tt, item, fetchedAt));
      if (index < selected.length - 1) await sleep(250);
    }
    return items;
  }

  async function myshowsFeed(): Promise<StoredSourceItem[]> {
    const page = await session.ensureTab("myshows", MYSHOWS_HOME_URL);
    const sessionRes = await pageFetch(page, MYSHOWS_SESSION_URL, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ locale: "en" }),
    });
    const sessionJson = asRecord(
      ensureJsonOk(sessionRes, "MyShows session refresh"),
    );
    const token =
      typeof sessionJson?.token === "string" ? sessionJson.token : "";
    if (!token) {
      throw new SiteError("auth", "MyShows session refresh returned no token");
    }
    const requestRecommendations = async (
      count: number,
    ): Promise<MsFeedItem[]> => {
      const rpcRes = await pageFetch(page, MYSHOWS_RPC_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-apisrv-sql": "true",
          Authorization2: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "recommendation.Get",
          params: { count },
        }),
      });
      const envelope = asRecord(
        ensureJsonOk(rpcRes, "MyShows recommendations"),
      );
      const error = asRecord(envelope?.error);
      if (error) {
        const code = typeof error.code === "number" ? error.code : undefined;
        const message =
          typeof error.message === "string" && error.message.trim() !== ""
            ? error.message.trim()
            : "unknown error";
        if (code === 401 || code === 403) {
          throw new SiteError(
            "auth",
            `MyShows API rejected the session: ${message}`,
          );
        }
        if (code === 429) {
          throw new SiteError("rate_limit", `MyShows rate-limited: ${message}`);
        }
        throw new SiteError("rejected", `MyShows API error: ${message}`);
      }
      if (!envelope || !("result" in envelope)) {
        throw new SiteError(
          "schema",
          "MyShows recommendation response is missing result",
        );
      }
      return parseMyshowsRecommendations(envelope.result);
    };
    let items: MsFeedItem[];
    try {
      items = await requestRecommendations(MYSHOWS_RECOMMENDATION_LIMIT);
    } catch (error) {
      if (
        error instanceof SiteError &&
        error.kind === "rejected" &&
        error.message.startsWith("MyShows API error:")
      ) {
        items = await requestRecommendations(
          MYSHOWS_FALLBACK_RECOMMENDATION_LIMIT,
        );
      } else {
        throw error;
      }
    }
    const fetchedAt = now().toISOString();
    return items.map((item: MsFeedItem) =>
      stored("myshows", item.showId, item, fetchedAt),
    );
  }

  async function letterboxdFeed(
    seeds: LetterboxdSeed[],
  ): Promise<StoredSourceItem[]> {
    if (seeds.length === 0) return [];
    const pollAttempts = options.letterboxdPollAttempts ?? 10;
    const pollMs = options.letterboxdPollMs ?? 400;
    const bySlug = new Map<string, LbFeedItem>();
    for (const seed of seeds) {
      const url = `https://letterboxd.com/film/${encodeURIComponent(seed.slug)}/similar/`;
      let rows: LbSimilarRow[] = [];
      let lastError: unknown;
      let lastHtml = "";
      for (let attempt = 0; attempt < 2 && rows.length === 0; attempt += 1) {
        try {
          const page = await session.pageFor("letterboxd", url);
          for (let poll = 0; poll < pollAttempts; poll += 1) {
            try {
              const html = await safePageContent(page);
              lastHtml = html;
              rows = parseLetterboxdSimilarHtml(html, seed.slug);
            } catch (error) {
              lastError = error;
              rows = [];
            }
            if (rows.length > 0) break;
            await sleep(pollMs);
          }
        } catch (error) {
          lastError = error;
        }
      }
      if (rows.length === 0) {
        // Nanocrowd has no similar-film data for some titles; its rendered
        // shell is still present. Skip that favorite instead of failing.
        if (
          lastHtml !== "" &&
          /browse all similar films|nanocrowd/i.test(lastHtml)
        ) {
          await sleep(300);
          continue;
        }
        throw new SiteError(
          "schema",
          `Letterboxd Similar Films returned no rows for "${seed.title}"${lastError ? `: ${errorMessage(lastError)}` : ""}`,
        );
      }
      const items = aggregateLetterboxdSimilar(
        { title: seed.title, slug: seed.slug, normalized: seed.normalized },
        rows,
      );
      for (const item of items) {
        const existing = bySlug.get(item.slug);
        if (!existing) {
          bySlug.set(item.slug, item);
          continue;
        }
        existing.score =
          Math.round((existing.score + item.score) * 10000) / 10000;
        existing.hits.push(...item.hits);
      }
      await sleep(300);
    }
    if (bySlug.size === 0) {
      throw new SiteError(
        "schema",
        "Letterboxd Similar Films returned no rows for any favorite (session expired or layout changed)",
      );
    }
    const fetchedAt = now().toISOString();
    return [...bySlug.values()].map((item) =>
      stored("letterboxd", item.slug, item, fetchedAt),
    );
  }

  async function critickerLookup(
    query: string,
    year: number | undefined,
    kind?: RecKind,
    aliases: string[] = [],
  ): Promise<CrLookupResult> {
    const page = await session.ensureTab("criticker", CRITICKER_TAB_URL);
    const type = kind === "tv" ? "tv" : "films";
    const url = `https://www.criticker.com/?type=${type}&search=${encodeURIComponent(query)}`;
    let rows: ReturnType<typeof parseCritickerSearchPsiHtml> = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await pageFetch(page, url);
        ensureHtmlOk(res, "Criticker search");
        rows = parseCritickerSearchPsiHtml(res.text);
        if (
          rows.length > 0 ||
          /sr_results|no results|no titles|did not match|0 results|\b0\s+(?:films?|titles?|shows?|episodes?|tv)\s+match/i.test(
            res.text,
          )
        ) {
          break;
        }
        if (attempt === 1) {
          throw new SiteError(
            "schema",
            "Criticker search returned an unexpected page (session expired, rate-limited or layout changed)",
          );
        }
      } catch (error) {
        if (attempt === 1) throw error;
        if (
          error instanceof SiteError &&
          error.kind !== "rate_limit" &&
          error.kind !== "network" &&
          error.kind !== "schema"
        ) {
          throw error;
        }
      }
      await sleep(1500);
    }
    const match = findCritickerPsi(rows, query, year, aliases);
    if (!match || match.psi === undefined) return { found: false };
    const result: CrLookupResult = {
      found: true,
      psi: match.psi,
      url: match.link,
      matchedTitle: match.title,
      kind: match.kind,
    };
    if (match.year !== undefined) result.matchedYear = match.year;
    return result;
  }

  async function movielensLookup(
    query: string,
    year: number | undefined,
    imdbId?: string,
  ): Promise<MlLookupResult> {
    const page = await session.ensureTab("movielens", MOVIELENS_TAB_URL);
    const params = new URLSearchParams({
      hasRated: "no",
      sortBy: "prediction",
      q: query,
      num: String(MOVIELENS_SEARCH_LIMIT),
    });
    const res = await pageFetch(
      page,
      `${MOVIELENS_EXPLORE_URL}?${params.toString()}`,
    );
    const json = ensureJsonOk(res, "MovieLens search");
    const items = parseMovieLensSearchJson(json);
    const imdb = normalizeImdbId(imdbId);
    let hit = imdb
      ? items.find((item) => normalizeImdbId(item.imdb) === imdb)
      : undefined;
    if (!hit) {
      const wanted = normalizeTitle(query);
      const sameTitle = items.filter(
        (item) =>
          normalizeTitle(item.title) === wanted ||
          normalizeTitle(item.originalTitle) === wanted,
      );
      if (year !== undefined) {
        hit =
          sameTitle.find((item) => item.year === year) ??
          sameTitle.find(
            (item) =>
              item.year !== undefined && Math.abs(item.year - year) <= 1,
          );
      } else {
        hit = sameTitle[0];
      }
    }
    return hit ? { found: true, item: hit } : { found: false };
  }

  return {
    movieLensFeed,
    critickerFeed,
    kinopoiskFeed,
    imdbFeed,
    myshowsFeed,
    letterboxdFeed,
    critickerLookup,
    movielensLookup,
  };
}
