import {
  isChallengeTitle,
  pageFetch,
  safePageContent,
  waitForChallengeToClear,
} from "../browser.ts";
import type { ChromeSession } from "../browser.ts";
import type { Config } from "../config.ts";
import { SiteError } from "../errors.ts";
import { collapseIdenticalRows, makeSnapshot } from "../snapshot.ts";
import type { StateStore } from "../state.ts";
import type {
  FilmQuery,
  IdentityResult,
  RatedRow,
  ResolveTargetResult,
  SiteAdapter,
  SiteSnapshot,
  TargetRef,
  UnresolvedItem,
} from "../types.ts";
import {
  parseImdbExportsOwnUserId,
  parseImdbRatingsPage,
} from "./imdb-parse.ts";
import { classifyNonJsonWrite, classifyWriteHttp } from "./write-errors.ts";

const RATE_TITLE_MUTATION =
  "mutation RateTitle($titleId: ID!, $rating: Int!) { rateTitle(input: {titleId: $titleId, rating: $rating}) { rating { value } } }";

export function createImdbAdapter(): SiteAdapter {
  return {
    site: "imdb",

    loginUrl(): string {
      return "https://www.imdb.com/";
    },

    async checkIdentity(
      session: ChromeSession,
      config: Config,
    ): Promise<IdentityResult> {
      const page = await session.pageFor(
        "imdb",
        "https://www.imdb.com/exports/",
      );
      const cleared = await waitForChallengeToClear(page, 15000);
      const title = await page.title().catch(() => "");
      if (
        !cleared ||
        isChallengeTitle(title) ||
        /captcha|challenge/i.test(page.url())
      ) {
        return { ok: false, reason: "challenge", detail: title || page.url() };
      }
      let ownId: string | undefined;
      for (let attempt = 0; attempt < 3 && !ownId; attempt += 1) {
        const html = await safePageContent(page);
        ownId = parseImdbExportsOwnUserId(html);
        if (!ownId && attempt < 2) await page.waitForTimeout(500);
      }
      if (!ownId) return { ok: false, reason: "not_logged_in" };
      if (ownId.toLowerCase() !== config.imdbUserId.toLowerCase()) {
        return { ok: false, reason: "wrong_account", observed: ownId };
      }
      return { ok: true, observed: ownId };
    },

    async read(
      session: ChromeSession,
      config: Config,
      _store: StateStore,
    ): Promise<SiteSnapshot> {
      const allRows: RatedRow[] = [];
      const seenTts = new Set<string>();
      const unresolvedByKey = new Map<string, UnresolvedItem>();
      let ignoredUnrated = 0;
      let total: number | undefined;
      const maxPages = 100;

      for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
        const url = `https://www.imdb.com/user/${encodeURIComponent(config.imdbUserId)}/ratings/?page=${pageNo}`;
        const page = await session.pageFor("imdb", url);
        const cleared = await waitForChallengeToClear(page, 15000);
        const title = await page.title().catch(() => "");
        if (
          !cleared ||
          isChallengeTitle(title) ||
          /captcha|challenge/i.test(page.url())
        ) {
          throw new SiteError(
            "challenge",
            "IMDb is showing a human check; finish it via moviesync login",
          );
        }
        const parsed = parseImdbRatingsPage(await safePageContent(page));
        if (total === undefined) total = parsed.total;
        else if (parsed.total !== total) {
          throw new SiteError(
            "schema",
            `IMDb ratings total changed between pages (${total} to ${parsed.total})`,
          );
        }
        let added = 0;
        for (const row of parsed.ratedRows) {
          allRows.push(row);
          if (!seenTts.has(row.nativeKey)) {
            seenTts.add(row.nativeKey);
            added += 1;
          }
        }
        for (const item of parsed.unresolved) {
          unresolvedByKey.set(
            `${item.nativeKey ?? item.title}|${item.reason}`,
            item,
          );
        }
        ignoredUnrated = Math.max(ignoredUnrated, parsed.ignoredUnrated);

        if (seenTts.size >= total) break;
        if (added === 0) {
          throw new SiteError(
            "schema",
            `IMDb read incomplete: ${seenTts.size} of ${total} ratings after page ${pageNo}`,
          );
        }
        if (pageNo === maxPages) {
          throw new SiteError(
            "schema",
            `IMDb read exceeded ${maxPages} pages with ${seenTts.size} of ${total} ratings`,
          );
        }
      }

      if (total === undefined || seenTts.size !== total) {
        throw new SiteError(
          "schema",
          `IMDb read incomplete: got ${seenTts.size} of ${total ?? "unknown"} ratings`,
        );
      }
      const rows = collapseIdenticalRows(allRows);
      const unresolved = [...unresolvedByKey.values()].filter(
        (item) => item.nativeKey && seenTts.has(item.nativeKey),
      );
      return makeSnapshot("imdb", rows, { ignoredUnrated, unresolved });
    },

    async resolveTarget(
      _session: ChromeSession,
      film: FilmQuery,
      _store: StateStore,
      _config: Config,
    ): Promise<ResolveTargetResult> {
      const tt = film.imdbId.toLowerCase();
      if (!/^tt\d+$/.test(tt)) return { ok: false, reason: "invalid IMDb ID" };
      return { ok: true, ref: { site: "imdb", imdbId: tt, nativeKey: tt } };
    },

    async write(
      session: ChromeSession,
      ref: TargetRef,
      value: number,
      _config: Config,
    ): Promise<void> {
      const page = await session.ensureTab("imdb", "https://www.imdb.com/");
      const response = await pageFetch(page, "https://api.graphql.imdb.com/", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-imdb-client-name": "imdb-web-next",
          referer: page.url(),
        },
        body: JSON.stringify({
          query: RATE_TITLE_MUTATION,
          variables: { titleId: ref.nativeKey, rating: value },
        }),
      });
      const httpFailure = classifyWriteHttp(response, "IMDb");
      if (httpFailure) throw httpFailure;
      let json: unknown;
      try {
        json = JSON.parse(response.text);
      } catch {
        throw classifyNonJsonWrite(response, "IMDb");
      }
      const payload = json as {
        errors?: { message?: string }[];
        data?: { rateTitle?: { rating?: { value?: unknown } } };
      };
      if (Array.isArray(payload.errors) && payload.errors.length > 0) {
        const message = payload.errors
          .map((e) => e.message ?? "unknown error")
          .join("; ");
        const kind = /auth|login|sign in/i.test(message)
          ? "auth"
          : /rate.?limit|too many requests|throttl/i.test(message)
            ? "rate_limit"
            : "rejected";
        throw new SiteError(kind, `IMDb GraphQL error: ${message}`);
      }
      const got = payload.data?.rateTitle?.rating?.value;
      if (got === value) return;
      throw new SiteError(
        "rejected",
        `IMDb did not confirm rating ${value} for ${ref.nativeKey} (got ${String(got)})`,
      );
    },
  };
}
