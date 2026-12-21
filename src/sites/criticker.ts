import {
  isChallengeTitle,
  pageFetch,
  safePageContent,
  waitForChallengeToClear,
} from "../browser.ts";
import type { ChromeSession } from "../browser.ts";
import type { Config } from "../config.ts";
import { SiteError } from "../errors.ts";
import type { StateStore } from "../state.ts";
import type {
  FilmQuery,
  IdentityResult,
  ResolveTargetResult,
  SiteAdapter,
  SiteSnapshot,
  TargetRef,
} from "../types.ts";
import { classifyNonJsonWrite, classifyWriteHttp } from "./write-errors.ts";
import {
  critickerKindFromNativeKey,
  extractCritickerExportUsername,
  extractCritickerImdbId,
  extractCritickerOwnUsername,
  extractCritickerTitleId,
  parseCritickerCsv,
  parseCritickerSearchHtml,
  type CritickerSearchRow,
} from "./criticker-parse.ts";

const RATINGS_URL = "https://www.criticker.com/ratings/";
const EXPORT_URL = "https://www.criticker.com/download/ratings/?format=csv";

function titleKey(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isChallengeText(text: string): boolean {
  return /just a moment|verifying you are human|captcha|challenge/i.test(text);
}

function ensureOk(res: { status: number; text: string }, what: string): void {
  if (res.status === 401 || res.status === 403) {
    throw new SiteError(
      isChallengeText(res.text) ? "challenge" : "auth",
      `Criticker ${what} rejected (HTTP ${res.status})`,
      {
        status: res.status,
      },
    );
  }
  if (res.status === 429) {
    throw new SiteError(
      "rate_limit",
      `Criticker rate-limited ${what} (HTTP 429)`,
      { status: 429 },
    );
  }
  if (res.status < 200 || res.status >= 300) {
    throw new SiteError(
      "schema",
      `Criticker ${what} returned HTTP ${res.status}`,
      { status: res.status },
    );
  }
  if (
    isChallengeTitle(res.text.slice(0, 400)) ||
    /performing security verification/i.test(res.text.slice(0, 2000))
  ) {
    throw new SiteError("challenge", `Criticker ${what} hit a human check`);
  }
}

export function createCritickerAdapter(): SiteAdapter {
  return {
    site: "criticker",

    loginUrl(): string {
      return RATINGS_URL;
    },

    async checkIdentity(
      session: ChromeSession,
      config: Config,
    ): Promise<IdentityResult> {
      const page = await session.pageFor("criticker", RATINGS_URL);
      const cleared = await waitForChallengeToClear(page, 12000);
      const title = await page.title().catch(() => "");
      if (
        !cleared ||
        isChallengeTitle(title) ||
        /captcha|challenge/i.test(page.url())
      ) {
        return { ok: false, reason: "challenge", detail: title || page.url() };
      }
      const html = await safePageContent(page);
      if (!html.includes("/download/ratings/"))
        return { ok: false, reason: "not_logged_in" };
      let username = extractCritickerOwnUsername(html);
      if (!username) {
        const res = await pageFetch(page, EXPORT_URL);
        if (res.status === 200) {
          username = extractCritickerExportUsername(
            res.contentDisposition ?? res.url,
          );
        }
      }
      if (!username)
        return {
          ok: false,
          reason: "unreadable",
          detail: "Could not determine the logged-in Criticker username",
        };
      if (username.toLowerCase() !== config.critickerUsername.toLowerCase()) {
        return { ok: false, reason: "wrong_account", observed: username };
      }
      return { ok: true, observed: username };
    },

    async read(
      session: ChromeSession,
      _config: Config,
      _store: StateStore,
    ): Promise<SiteSnapshot> {
      const page = await session.pageFor("criticker", RATINGS_URL);
      const cleared = await waitForChallengeToClear(page, 12000);
      const title = await page.title().catch(() => "");
      if (
        !cleared ||
        isChallengeTitle(title) ||
        /captcha|challenge/i.test(page.url())
      ) {
        throw new SiteError(
          "challenge",
          "Criticker is showing a human check; finish it via moviesync login",
        );
      }
      const res = await pageFetch(page, EXPORT_URL);
      if (res.status === 401 || res.status === 403) {
        throw new SiteError(
          isChallengeText(res.text) ? "challenge" : "auth",
          `Criticker export rejected (HTTP ${res.status})`,
          {
            status: res.status,
          },
        );
      }
      if (res.status === 429) {
        throw new SiteError(
          "rate_limit",
          "Criticker rate-limited the ratings export (HTTP 429)",
          { status: 429 },
        );
      }
      if (res.status !== 200) {
        throw new SiteError(
          "schema",
          `Criticker export returned HTTP ${res.status}`,
          { status: res.status },
        );
      }
      const text =
        res.text.charCodeAt(0) === 0xfeff ? res.text.slice(1) : res.text;
      if (!/^Rating\s*,/.test(text)) {
        throw new SiteError(
          isChallengeText(text.slice(0, 2000)) ? "challenge" : "schema",
          "Criticker export was not a ratings CSV (session expired or export format changed)",
        );
      }
      return parseCritickerCsv(res.text);
    },

    async resolveTarget(
      session: ChromeSession,
      film: FilmQuery,
      store: StateStore,
      _config: Config,
    ): Promise<ResolveTargetResult> {
      const isTv = film.kind === "tv";
      const noun = isTv ? "TV show" : "film";
      const pluralNoun = isTv ? "TV shows" : "films";
      const cached = store.findLinksByImdb("criticker", film.imdbId);
      const distinct = new Map(cached.map((link) => [link.siteKey, link]));
      if (distinct.size > 1)
        return {
          ok: false,
          reason: `multiple Criticker ${pluralNoun} matched`,
        };
      if (cached.length === 1) {
        const link = cached[0]!;
        const titleId = link.siteRef?.titleId;
        if (titleId) {
          const ref: TargetRef = {
            site: "criticker",
            imdbId: film.imdbId,
            nativeKey: link.siteKey,
            titleId,
          };
          if (link.siteRef?.url) ref.url = link.siteRef.url;
          return { ok: true, ref };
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
      if (queries.length === 0)
        return { ok: false, reason: "no title available to search Criticker" };

      const page = await session.ensureTab("criticker", RATINGS_URL);
      const candidates: {
        row: CritickerSearchRow;
        exact: boolean;
        yearDiff: number;
        order: number;
      }[] = [];
      const seen = new Set<string>();
      let order = 0;
      for (const query of queries) {
        const res = await pageFetch(
          page,
          `https://www.criticker.com/?search=${encodeURIComponent(query)}&type=films`,
        );
        ensureOk(res, "search");
        const rows = parseCritickerSearchHtml(res.text);
        const queryKey = titleKey(query);
        for (const row of rows) {
          if (seen.has(row.nativeKey)) continue;
          if (
            film.year !== undefined &&
            row.year !== undefined &&
            Math.abs(film.year - row.year) > 1
          )
            continue;
          seen.add(row.nativeKey);
          const exact = titleKey(row.title) === queryKey;
          const yearDiff =
            film.year !== undefined && row.year !== undefined
              ? Math.abs(film.year - row.year)
              : 99;
          candidates.push({ row, exact, yearDiff, order });
          order += 1;
        }
      }

      candidates.sort((a, b) => {
        if (a.exact !== b.exact) return a.exact ? -1 : 1;
        if (a.yearDiff !== b.yearDiff) return a.yearDiff - b.yearDiff;
        return a.order - b.order;
      });

      const verified: { row: CritickerSearchRow; titleId: string }[] = [];
      for (const candidate of candidates.slice(0, 5)) {
        const res = await pageFetch(page, candidate.row.url);
        if (res.status === 404) continue;
        ensureOk(res, `film page ${candidate.row.nativeKey}`);
        const imdbId = extractCritickerImdbId(res.text);
        const titleId =
          extractCritickerTitleId(res.text) ?? candidate.row.titleId;
        if (imdbId === film.imdbId.toLowerCase() && titleId)
          verified.push({ row: candidate.row, titleId });
      }
      if (verified.length > 1)
        return {
          ok: false,
          reason: `multiple Criticker ${pluralNoun} matched`,
        };
      if (verified.length === 0)
        return {
          ok: false,
          reason: `no Criticker ${noun} matched exact IMDb ID`,
        };

      const match = verified[0]!;
      store.putLink({
        site: "criticker",
        siteKey: match.row.nativeKey,
        imdbId: film.imdbId,
        title: match.row.title,
        year: match.row.year,
        kind:
          critickerKindFromNativeKey(match.row.nativeKey) === "tv"
            ? "tv"
            : "film",
        siteRef: { titleId: match.titleId, url: match.row.url },
      });
      return {
        ok: true,
        ref: {
          site: "criticker",
          imdbId: film.imdbId,
          nativeKey: match.row.nativeKey,
          titleId: match.titleId,
          url: match.row.url,
        },
      };
    },

    async write(
      session: ChromeSession,
      ref: TargetRef,
      value: number,
      _config: Config,
    ): Promise<void> {
      if (!ref.titleId)
        throw new SiteError(
          "rejected",
          `Criticker target ${ref.nativeKey} has no title id`,
        );
      const page = await session.ensureTab("criticker", RATINGS_URL);
      const response = await pageFetch(
        page,
        "https://www.criticker.com/ajax/submitRating.php",
        {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
            "x-requested-with": "XMLHttpRequest",
            accept: "application/json",
          },
          body: `t=${encodeURIComponent(ref.titleId)}&r=${value}&q=&pin=0`,
        },
      );
      const httpFailure = classifyWriteHttp(response, "Criticker");
      if (httpFailure) throw httpFailure;
      let json: unknown;
      try {
        json = JSON.parse(response.text);
      } catch {
        throw classifyNonJsonWrite(response, "Criticker");
      }
      const payload = json as {
        error?: unknown;
        result?: unknown;
        success?: unknown;
      };
      if (
        !payload ||
        typeof payload !== "object" ||
        payload.error ||
        payload.result === false ||
        payload.success === false
      ) {
        throw new SiteError(
          "rejected",
          `Criticker did not accept rating ${value} for ${ref.nativeKey}${payload?.error ? `: ${String(payload.error).slice(0, 120)}` : ""}`,
        );
      }
    },
  };
}
