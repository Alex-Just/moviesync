import {
  isChallengeTitle,
  pageFetch,
  waitForChallengeToClear,
} from "../browser.ts";
import type { ChromeSession } from "../browser.ts";
import type { Config } from "../config.ts";
import { SiteError } from "../errors.ts";
import { normalizeMovielensStars } from "../scales.ts";
import type { StateStore } from "../state.ts";
import type {
  FilmQuery,
  IdentityResult,
  ResolveTargetResult,
  SiteAdapter,
  SiteSnapshot,
  TargetRef,
} from "../types.ts";
import {
  extractMovielensPrediction,
  extractMovielensUsername,
  parseMovielensExplore,
  parseMovielensRatingsCsv,
  type MovielensSearchMatch,
} from "./movielens-parse.ts";
import { classifyNonJsonWrite, classifyWriteHttp } from "./write-errors.ts";

// The import/export page is light and reliable; /profile itself has password
// fields that can trigger Chrome extension UI while a tab is being driven.
const PROFILE_URL = "https://movielens.org/profile/settings/import-export";
const ME_URL = "https://movielens.org/api/users/me";
const EXPORT_URL = "https://movielens.org/api/users/me/movielens-ratings.csv";
const RATINGS_URL = "https://movielens.org/api/users/me/ratings";
const MOVIE_URL = "https://movielens.org/api/movies";
const EXPLORE_URL = `${MOVIE_URL}/explore`;
const SEARCH_LIMIT = 50;

function isChallengeText(text: string): boolean {
  return /just a moment|verifying you are human|captcha|challenge|security verification/i.test(
    text.slice(0, 2000),
  );
}

function looksLikeHtml(text: string): boolean {
  return /^\s*(?:<!doctype html|<html)/i.test(text.slice(0, 500));
}

function ensureApiOk(
  res: { status: number; text: string },
  what: string,
): void {
  if (res.status === 401 || res.status === 403) {
    throw new SiteError(
      "auth",
      `MovieLens ${what} rejected (HTTP ${res.status})`,
      { status: res.status },
    );
  }
  if (res.status === 429) {
    throw new SiteError(
      "rate_limit",
      `MovieLens rate-limited ${what} (HTTP 429)`,
      { status: 429 },
    );
  }
  if (res.status < 200 || res.status >= 300) {
    throw new SiteError(
      "schema",
      `MovieLens ${what} returned HTTP ${res.status}`,
      { status: res.status },
    );
  }
  if (looksLikeHtml(res.text)) {
    const challenge = isChallengeText(res.text);
    throw new SiteError(
      challenge ? "challenge" : "auth",
      challenge
        ? `MovieLens ${what} hit a human check`
        : `MovieLens ${what} returned a login page (session expired)`,
    );
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createMovielensAdapter(): SiteAdapter {
  return {
    site: "movielens",

    loginUrl(): string {
      return PROFILE_URL;
    },

    async checkIdentity(
      session: ChromeSession,
      config: Config,
    ): Promise<IdentityResult> {
      const page = await session.pageFor("movielens", PROFILE_URL);
      const cleared = await waitForChallengeToClear(page, 6000);
      const title = await page.title().catch(() => "");
      if (
        !cleared ||
        isChallengeTitle(title) ||
        /captcha|challenge/i.test(page.url())
      ) {
        return { ok: false, reason: "challenge", detail: title || page.url() };
      }
      let res: Awaited<ReturnType<typeof pageFetch>>;
      try {
        res = await pageFetch(page, ME_URL);
      } catch (error) {
        return {
          ok: false,
          reason: "unreachable",
          detail: errorMessage(error),
        };
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, reason: "not_logged_in" };
      }
      if (res.status !== 200) {
        return {
          ok: false,
          reason: "unreachable",
          detail: `MovieLens identity check returned HTTP ${res.status}`,
        };
      }
      if (looksLikeHtml(res.text)) {
        return {
          ok: false,
          reason: isChallengeText(res.text) ? "challenge" : "not_logged_in",
          detail: isChallengeText(res.text)
            ? "MovieLens showed a human check"
            : undefined,
        };
      }
      let json: unknown;
      try {
        json = JSON.parse(res.text);
      } catch {
        return {
          ok: false,
          reason: "unreadable",
          detail: "MovieLens identity response was not JSON",
        };
      }
      const username = extractMovielensUsername(json);
      if (!username) return { ok: false, reason: "not_logged_in" };
      if (username.toLowerCase() !== config.movielensUsername.toLowerCase()) {
        return { ok: false, reason: "wrong_account", observed: username };
      }
      return { ok: true, observed: username };
    },

    async read(
      session: ChromeSession,
      _config: Config,
      _store: StateStore,
    ): Promise<SiteSnapshot> {
      const page = await session.ensureTab("movielens", PROFILE_URL);
      const res = await pageFetch(page, EXPORT_URL);
      ensureApiOk(res, "ratings export");
      return parseMovielensRatingsCsv(res.text);
    },

    async resolveTarget(
      session: ChromeSession,
      film: FilmQuery,
      store: StateStore,
      _config: Config,
    ): Promise<ResolveTargetResult> {
      if (film.kind === "tv") {
        return { ok: false, reason: "MovieLens does not support TV" };
      }
      const cached = store.findLinksByImdb("movielens", film.imdbId);
      const distinct = new Map(cached.map((link) => [link.siteKey, link]));
      if (distinct.size > 1) {
        return { ok: false, reason: "multiple MovieLens films matched" };
      }
      if (cached.length === 1) {
        const movieId = cached[0]!.siteRef?.movieId ?? cached[0]!.siteKey;
        if (/^\d+$/.test(movieId)) {
          return {
            ok: true,
            ref: {
              site: "movielens",
              imdbId: film.imdbId,
              nativeKey: movieId,
              filmId: movieId,
            },
          };
        }
      }

      const queries: string[] = [];
      for (const q of [film.originalTitle, film.title]) {
        const trimmed = q?.trim();
        if (
          trimmed &&
          !queries.some(
            (existing) => existing.toLowerCase() === trimmed.toLowerCase(),
          )
        ) {
          queries.push(trimmed);
        }
      }
      if (queries.length === 0) {
        return { ok: false, reason: "no title available to search MovieLens" };
      }

      const page = await session.ensureTab("movielens", PROFILE_URL);
      const matches = new Map<string, MovielensSearchMatch>();
      for (const query of queries) {
        const params = new URLSearchParams({
          q: query,
          num: String(SEARCH_LIMIT),
        });
        const res = await pageFetch(
          page,
          `${EXPLORE_URL}?${params.toString()}`,
        );
        ensureApiOk(res, "search");
        let json: unknown;
        try {
          json = JSON.parse(res.text);
        } catch {
          throw new SiteError(
            "schema",
            "MovieLens search returned invalid JSON",
          );
        }
        const results = parseMovielensExplore(json);
        for (const match of results) {
          if (match.imdbId === film.imdbId.toLowerCase()) {
            matches.set(match.movieId, match);
          }
        }
        if (matches.size > 0) break;
      }
      if (matches.size > 1) {
        return { ok: false, reason: "multiple MovieLens films matched" };
      }
      const match = [...matches.values()][0];
      if (!match) {
        return {
          ok: false,
          reason: "no MovieLens film matched exact IMDb ID",
        };
      }

      const title = match.title ?? film.title;
      const year = match.year ?? film.year;
      store.putLink({
        site: "movielens",
        siteKey: match.movieId,
        imdbId: film.imdbId,
        tmdbId: match.tmdbId,
        title,
        originalTitle: match.originalTitle ?? film.originalTitle,
        year,
        kind: "film",
        siteRef: {
          movieId: match.movieId,
          url: `https://movielens.org/movies/${encodeURIComponent(match.movieId)}`,
        },
      });
      const ref: TargetRef = {
        site: "movielens",
        imdbId: film.imdbId,
        nativeKey: match.movieId,
        filmId: match.movieId,
      };
      return { ok: true, ref };
    },

    async write(
      session: ChromeSession,
      ref: TargetRef,
      value: number,
      _config: Config,
    ): Promise<void> {
      if (!ref.filmId || !/^\d+$/.test(ref.filmId)) {
        throw new SiteError(
          "rejected",
          `MovieLens target ${ref.nativeKey} has no numeric movie id`,
        );
      }
      try {
        normalizeMovielensStars(value);
      } catch {
        throw new SiteError(
          "rejected",
          `MovieLens target ${ref.nativeKey} has invalid rating ${value}`,
        );
      }
      const page = await session.ensureTab("movielens", PROFILE_URL);
      // The ratings endpoint requires a numeric pre-rating prediction. Read
      // the movie's current prediction (falling back to the submitted rating
      // only if the field is absent) instead of sending null.
      const detailRes = await pageFetch(
        page,
        `${MOVIE_URL}/${encodeURIComponent(ref.filmId)}`,
      );
      ensureApiOk(detailRes, "movie details");
      let predictedRating = value;
      try {
        const prediction = extractMovielensPrediction(
          JSON.parse(detailRes.text),
        );
        if (prediction !== undefined) predictedRating = prediction;
      } catch {
        // Fall back to the submitted rating when the optional prediction is absent.
      }
      const response = await pageFetch(page, RATINGS_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/plain, */*",
        },
        body: JSON.stringify({
          movieId: Number(ref.filmId),
          rating: value,
          predictedRating,
          previousRating: null,
        }),
      });
      const httpFailure = classifyWriteHttp(response, "MovieLens");
      if (httpFailure) throw httpFailure;
      let json: unknown;
      try {
        json = JSON.parse(response.text);
      } catch {
        throw classifyNonJsonWrite(response, "MovieLens");
      }
      const payload = json as {
        status?: unknown;
        message?: unknown;
        error?: unknown;
        data?: unknown;
      };
      if (payload.status === "success") return;
      const detail =
        typeof payload.message === "string"
          ? payload.message
          : typeof payload.error === "string"
            ? payload.error
            : undefined;
      throw new SiteError(
        "rejected",
        `MovieLens did not confirm rating ${value} for ${ref.nativeKey}${detail ? `: ${detail.slice(0, 120)}` : ""}`,
      );
    },
  };
}
