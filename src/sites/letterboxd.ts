import {
  evaluateFixed,
  isChallengeTitle,
  pageFetch,
  safePageContent,
  waitForChallengeToClear,
} from "../browser.ts";
import type { ChromeSession } from "../browser.ts";
import type { Config } from "../config.ts";
import { SiteError } from "../errors.ts";
import { normalizeLetterboxdStars } from "../scales.ts";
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
  collectLetterboxdListing,
  parseLetterboxdAutocomplete,
  parseLetterboxdFilmPage,
  parseLetterboxdListingHtml,
  type LetterboxdAutocompleteRow,
  type LetterboxdListingPage,
} from "./letterboxd-parse.ts";
import { classifyNonJsonWrite, classifyWriteHttp } from "./write-errors.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function titleKey(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function nameAndYear(name: string): { title: string; year?: number } {
  const match = name.match(/^(.*?)\s*\((\d{4})\)\s*$/);
  if (!match) return { title: name };
  return { title: match[1]!.trim(), year: Number(match[2]) };
}

async function mapBounded<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        results[index] = await fn(items[index]!, index);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

function ensureOk(res: { status: number; text: string }, what: string): void {
  if (isChallengeTitle(res.text.slice(0, 600))) {
    throw new SiteError("challenge", `Letterboxd ${what} showed a human check`);
  }
  if (res.status === 401 || res.status === 403) {
    const challenge =
      isChallengeTitle(res.text) ||
      /just a moment|captcha|challenge/i.test(res.text);
    throw new SiteError(
      challenge ? "challenge" : "auth",
      `Letterboxd ${what} rejected (HTTP ${res.status})`,
      {
        status: res.status,
      },
    );
  }
  if (res.status === 429) {
    throw new SiteError(
      "rate_limit",
      `Letterboxd rate-limited ${what} (HTTP 429)`,
      { status: 429 },
    );
  }
  if (res.status < 200 || res.status >= 300) {
    throw new SiteError(
      "schema",
      `Letterboxd ${what} returned HTTP ${res.status}`,
      { status: res.status },
    );
  }
}

export function createLetterboxdAdapter(): SiteAdapter {
  return {
    site: "letterboxd",

    loginUrl(): string {
      return "https://letterboxd.com/";
    },

    async checkIdentity(
      session: ChromeSession,
      config: Config,
    ): Promise<IdentityResult> {
      // After an idle period the Letterboxd home page can briefly render before
      // its `person` global reflects the restored session. A few bounded
      // re-navigations distinguish that from a real logout (still fail-closed).
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (attempt > 0) {
          await new Promise((resolve) => setTimeout(resolve, 600));
        }
        const page = await session.pageFor(
          "letterboxd",
          "https://letterboxd.com/",
        );
        const cleared = await waitForChallengeToClear(page, 6000);
        const title = await page.title().catch(() => "");
        const currentUrl = page.url();
        if (
          !cleared ||
          isChallengeTitle(title) ||
          /captcha|challenge/i.test(currentUrl)
        ) {
          return {
            ok: false,
            reason: "challenge",
            detail: title || currentUrl,
          };
        }
        const info = (await evaluateFixed(page, "letterboxdIdentity")) as {
          loggedIn?: unknown;
          username?: unknown;
        } | null;
        if (
          info?.loggedIn !== true ||
          typeof info.username !== "string" ||
          info.username === ""
        ) {
          continue;
        }
        const username = info.username;
        if (
          username.toLowerCase() !== config.letterboxdUsername.toLowerCase()
        ) {
          return { ok: false, reason: "wrong_account", observed: username };
        }
        return { ok: true, observed: username };
      }
      return { ok: false, reason: "not_logged_in" };
    },

    async read(
      session: ChromeSession,
      config: Config,
      store: StateStore,
    ): Promise<SiteSnapshot> {
      const base = `https://letterboxd.com/${encodeURIComponent(config.letterboxdUsername)}/films/by/rating/`;
      const page = await session.pageFor("letterboxd", base);
      const cleared = await waitForChallengeToClear(page, 6000);
      const pageTitle = await page.title().catch(() => "");
      if (
        !cleared ||
        isChallengeTitle(pageTitle) ||
        /captcha|challenge/i.test(page.url())
      ) {
        throw new SiteError(
          "challenge",
          "Letterboxd is showing a human check; finish it via moviesync login",
        );
      }

      const parseListing = (html: string): LetterboxdListingPage => {
        const parsed = parseLetterboxdListingHtml(html);
        return {
          rows: parsed.rows,
          hasPagination: parsed.hasPagination,
          lastPage: parsed.lastPage,
        };
      };

      const fetchListingHtml = async (
        pageNo: number,
      ): Promise<string | null> => {
        const url = `${base}page/${pageNo}/`;
        let last: { status: number; text: string } | undefined;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (attempt > 0) await sleep(1000 + Math.floor(Math.random() * 400));
          const res = await pageFetch(page, url);
          if (res.status === 404) return null;
          const head = res.text.slice(0, 600);
          const blocked =
            isChallengeTitle(head) ||
            res.status === 429 ||
            (res.status === 403 &&
              /just a moment|captcha|challenge/i.test(res.text.slice(0, 2000)));
          if (!blocked) {
            ensureOk(res, `listing page ${pageNo}`);
            return res.text;
          }
          last = res;
          // fetch() cannot execute a JS human check. Let the real tab visit the
          // page so the browser can finish it, then use the settled document.
          await sleep(800 + Math.floor(Math.random() * 400));
          const navPage = await session.pageFor("letterboxd", url);
          const cleared = await waitForChallengeToClear(navPage, 15000);
          const title = await navPage.title().catch(() => "");
          if (
            !cleared ||
            isChallengeTitle(title) ||
            /captcha|challenge/i.test(navPage.url())
          )
            continue;
          const html = await safePageContent(navPage);
          if (isChallengeTitle(html.slice(0, 600))) continue;
          if (parseLetterboxdListingHtml(html).rows.length > 0) return html;
        }
        if (last) ensureOk(last, `listing page ${pageNo}`);
        throw new SiteError(
          "challenge",
          `Letterboxd listing page ${pageNo} showed a human check`,
        );
      };

      const loadPage = async (
        pageNo: number,
      ): Promise<LetterboxdListingPage | null> => {
        if (pageNo === 1) return parseListing(await safePageContent(page));
        // Listing pages are fetched in quick succession; pace them so
        // Letterboxd does not treat a full read as abusive traffic.
        await sleep(650 + Math.floor(Math.random() * 250));
        const html = await fetchListingHtml(pageNo);
        return html === null ? null : parseListing(html);
      };

      const listingRows = await collectLetterboxdListing(loadPage);
      const rowsRaw: RatedRow[] = [];
      const unratedFilmIds = new Set<string>();
      for (const listing of listingRows) {
        if (listing.normalized === null) {
          unratedFilmIds.add(listing.filmId);
          continue;
        }
        const { title, year } = nameAndYear(listing.name);
        const siteRef: Record<string, string> = {
          filmId: listing.filmId,
          slug: listing.slug,
        };
        if (listing.lid) siteRef.lid = listing.lid;
        rowsRaw.push({
          site: "letterboxd",
          nativeKey: `film:${listing.filmId}`,
          rawValue: listing.normalized / 2,
          normalized: listing.normalized,
          kind: "film",
          title,
          year,
          siteRef,
        });
      }
      const rows = collapseIdenticalRows(rowsRaw);

      type Group = {
        rows: RatedRow[];
        slug: string;
        title: string;
        year?: number;
        siteRef: Record<string, string>;
      };
      const groups = new Map<string, Group>();
      for (const row of rows) {
        let group = groups.get(row.nativeKey);
        if (!group) {
          group = {
            rows: [],
            slug: row.siteRef?.slug ?? "",
            title: row.title,
            year: row.year,
            siteRef: row.siteRef ?? {},
          };
          groups.set(row.nativeKey, group);
        }
        group.rows.push(row);
        if (group.year === undefined && row.year !== undefined)
          group.year = row.year;
      }

      const unresolved: UnresolvedItem[] = [];
      const misses: { nativeKey: string; group: Group }[] = [];
      let cachedCount = 0;
      for (const [nativeKey, group] of groups) {
        const cached = store.getLink("letterboxd", nativeKey);
        if (cached?.imdbId) {
          for (const row of group.rows) row.imdbId = cached.imdbId;
          cachedCount += 1;
        } else {
          misses.push({ nativeKey, group });
        }
      }

      if (misses.length > 0) {
        process.stderr.write(
          `Letterboxd: resolving ${misses.length} film IDs (${cachedCount} cached)…\n`,
        );
        let completed = 0;
        await mapBounded(misses, 4, async (miss) => {
          const res = await pageFetch(
            page,
            `https://letterboxd.com/film/${miss.group.slug}/`,
          );
          // A listed film whose page cannot be read makes the whole snapshot
          // incomplete; never plan from it (no IMDb link on a valid page is
          // handled as unresolved below).
          ensureOk(res, `film page ${miss.group.slug}`);
          const ids = parseLetterboxdFilmPage(res.text);
          completed += 1;
          if (ids.imdbId) {
            for (const row of miss.group.rows) row.imdbId = ids.imdbId;
            store.putLink({
              site: "letterboxd",
              siteKey: miss.nativeKey,
              imdbId: ids.imdbId,
              tmdbId: ids.tmdbId,
              title: miss.group.title,
              originalTitle: miss.group.title,
              year: miss.group.year,
              kind: "film",
              siteRef: miss.group.siteRef,
            });
          } else {
            unresolved.push({
              site: "letterboxd",
              title: miss.group.title,
              year: miss.group.year,
              nativeKey: miss.nativeKey,
              reason: "no IMDb link on Letterboxd film page",
            });
          }
          if (completed % 200 === 0 || completed === misses.length) {
            process.stderr.write(
              `Letterboxd: resolved ${completed}/${misses.length} film IDs…\n`,
            );
          }
        });
      } else if (groups.size > 0) {
        process.stderr.write(
          `Letterboxd: resolved ${groups.size} film IDs from cache\n`,
        );
      }

      const ignoredUnrated = [...unratedFilmIds].filter(
        (filmId) => !groups.has(`film:${filmId}`),
      ).length;
      return makeSnapshot("letterboxd", rows, { ignoredUnrated, unresolved });
    },

    async resolveTarget(
      session: ChromeSession,
      film: FilmQuery,
      store: StateStore,
      _config: Config,
    ): Promise<ResolveTargetResult> {
      const cached = store.findLinksByImdb("letterboxd", film.imdbId);
      const distinctKeys = new Set(cached.map((link) => link.siteKey));
      if (distinctKeys.size > 1)
        return { ok: false, reason: "multiple Letterboxd films matched" };
      if (cached.length === 1) {
        const link = cached[0]!;
        const filmId = link.siteRef?.filmId;
        if (filmId) {
          const ref: TargetRef = {
            site: "letterboxd",
            imdbId: film.imdbId,
            nativeKey: link.siteKey,
            filmId,
          };
          if (link.siteRef?.slug) ref.slug = link.siteRef.slug;
          return { ok: true, ref };
        }
      }

      const page = await session.ensureTab(
        "letterboxd",
        "https://letterboxd.com/",
      );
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
        return { ok: false, reason: "no title available to search Letterboxd" };

      const candidates: {
        row: LetterboxdAutocompleteRow;
        exact: boolean;
        yearDiff: number;
        order: number;
      }[] = [];
      const seen = new Set<string>();
      let order = 0;
      for (const query of queries) {
        const res = await pageFetch(
          page,
          `https://letterboxd.com/s/autocompletefilm?q=${encodeURIComponent(query)}&limit=20`,
        );
        ensureOk(res, "autocomplete");
        let json: unknown;
        try {
          json = JSON.parse(res.text);
        } catch {
          throw new SiteError(
            "schema",
            "Letterboxd autocomplete returned invalid JSON",
          );
        }
        const rows = parseLetterboxdAutocomplete(json);
        const queryKey = titleKey(query);
        for (const row of rows) {
          if (seen.has(row.filmId)) continue;
          if (
            film.year !== undefined &&
            row.year !== undefined &&
            Math.abs(film.year - row.year) > 1
          )
            continue;
          seen.add(row.filmId);
          const exact = titleKey(row.name) === queryKey;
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

      const verified: { row: LetterboxdAutocompleteRow; tmdbId?: string }[] =
        [];
      for (const candidate of candidates.slice(0, 8)) {
        const res = await pageFetch(
          page,
          `https://letterboxd.com/film/${candidate.row.slug}/`,
        );
        if (res.status === 404) continue;
        ensureOk(res, `film page ${candidate.row.slug}`);
        const ids = parseLetterboxdFilmPage(res.text);
        if (ids.imdbId === film.imdbId.toLowerCase()) {
          verified.push({ row: candidate.row, tmdbId: ids.tmdbId });
        }
      }
      if (verified.length > 1)
        return { ok: false, reason: "multiple Letterboxd films matched" };
      if (verified.length === 0)
        return {
          ok: false,
          reason: "no Letterboxd film matched exact IMDb ID",
        };

      const match = verified[0]!;
      const nativeKey = `film:${match.row.filmId}`;
      const siteRef: Record<string, string> = {
        filmId: match.row.filmId,
        slug: match.row.slug,
      };
      if (match.row.lid) siteRef.lid = match.row.lid;
      store.putLink({
        site: "letterboxd",
        siteKey: nativeKey,
        imdbId: film.imdbId,
        tmdbId: match.tmdbId,
        title: match.row.name,
        year: match.row.year,
        kind: "film",
        siteRef,
      });
      const ref: TargetRef = {
        site: "letterboxd",
        imdbId: film.imdbId,
        nativeKey,
        filmId: match.row.filmId,
        slug: match.row.slug,
      };
      return { ok: true, ref };
    },

    async write(
      session: ChromeSession,
      ref: TargetRef,
      value: number,
      _config: Config,
    ): Promise<void> {
      if (!ref.filmId)
        throw new SiteError(
          "rejected",
          `Letterboxd target ${ref.nativeKey} has no numeric film id`,
        );
      const page = await session.ensureTab(
        "letterboxd",
        "https://letterboxd.com/",
      );
      const csrfRaw = await evaluateFixed(page, "letterboxdCsrf");
      const csrf = typeof csrfRaw === "string" ? csrfRaw : "";
      if (!csrf)
        throw new SiteError(
          "auth",
          "Letterboxd CSRF token not found; finish login via moviesync login",
        );

      // The form endpoint takes Letterboxd's internal integer half-star scale
      // (1 = one star, 10 = five stars), not the 0.5–5 star value shown in the UI.
      const encoded = normalizeLetterboxdStars(value);
      const response = await pageFetch(
        page,
        `https://letterboxd.com/s/film:${ref.filmId}/rate/`,
        {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
            accept: "text/json, application/json",
            "x-requested-with": "XMLHttpRequest",
            "x-csrf-token": csrf,
            referer: page.url(),
          },
          body: `rating=${encoded}&__csrf=${encodeURIComponent(csrf)}`,
        },
      );
      const httpFailure = classifyWriteHttp(response, "Letterboxd");
      if (httpFailure) throw httpFailure;
      let json: unknown;
      try {
        json = JSON.parse(response.text);
      } catch {
        throw classifyNonJsonWrite(response, "Letterboxd");
      }
      const payload = json as { result?: unknown; rating?: unknown };
      if (payload.result === true) {
        if (typeof payload.rating === "number" && payload.rating !== encoded) {
          throw new SiteError(
            "rejected",
            `Letterboxd stored rating ${payload.rating} instead of ${encoded} for ${ref.nativeKey}`,
          );
        }
        return;
      }
      throw new SiteError(
        "rejected",
        `Letterboxd rejected rating ${value} for ${ref.nativeKey} (result=${String(payload.result)})`,
      );
    },
  };
}
