import {
  isChallengeTitle,
  pageFetch,
  safePageContent,
  waitForChallengeToClear,
} from "../browser.ts";
import type { ChromeSession } from "../browser.ts";
import type { Config } from "../config.ts";
import { SiteError } from "../errors.ts";
import { fetchWithRetry } from "../net.ts";
import { makeSnapshot } from "../snapshot.ts";
import type { StateStore } from "../state.ts";
import type {
  FilmQuery,
  IdentityResult,
  ResolveTargetResult,
  SiteAdapter,
  SiteSnapshot,
  TargetRef,
  UnresolvedItem,
} from "../types.ts";
import { WikidataClient } from "../wikidata.ts";
import {
  KINOPOISK_GRAPHQL_URL,
  KP_MOBILE_OPERATION,
  KP_MOBILE_QUERY,
  KP_VOTE_MUTATION,
  KP_VOTE_OPERATION,
  kpMobileVariables,
} from "./kinopoisk-query.ts";
import {
  kinopoiskKind,
  kinopoiskRows,
  parseKinopoiskPage,
  resolveKinopoiskIdentity,
  validateKinopoiskCandidate,
  type KpMovieReactionItem,
  type KpPage,
} from "./kinopoisk-parse.ts";
import { classifyNonJsonWrite, classifyWriteHttp } from "./write-errors.ts";

const PAGE_SIZE = 20;
const READ_WORKERS = 5;

function isSupportedTitle(typename: string | undefined): boolean {
  const kind = kinopoiskKind(typename);
  return kind === "film" || kind === "tv";
}

function graphqlHeaders(json: boolean): Record<string, string> {
  return {
    ...(json ? { "content-type": "application/json" } : {}),
    "service-id": "25",
    "source-id": "1",
    origin: "https://www.kinopoisk.ru",
    referer: "https://www.kinopoisk.ru/",
    "x-preferred-language": "ru",
  };
}

async function fetchPage(alias: string, offset: number): Promise<KpPage> {
  const response = await fetchWithRetry(
    KINOPOISK_GRAPHQL_URL,
    {
      method: "POST",
      headers: graphqlHeaders(true),
      body: JSON.stringify({
        operationName: KP_MOBILE_OPERATION,
        query: KP_MOBILE_QUERY,
        variables: kpMobileVariables(alias, offset),
      }),
    },
    { timeoutMs: 30000, label: "Kinopoisk" },
  );
  if (response.status === 401 || response.status === 403) {
    throw new SiteError(
      "auth",
      `Kinopoisk profile read rejected (HTTP ${response.status})`,
      { status: response.status },
    );
  }
  if (response.status === 429) {
    throw new SiteError(
      "rate_limit",
      "Kinopoisk rate-limited the profile read (HTTP 429)",
      { status: 429 },
    );
  }
  if (response.status < 200 || response.status >= 300) {
    throw new SiteError(
      "schema",
      `Kinopoisk profile read returned HTTP ${response.status}`,
      {
        status: response.status,
      },
    );
  }
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new SiteError(
      "schema",
      "Kinopoisk profile read returned invalid JSON",
    );
  }
  const errors = (json as { errors?: { message?: string }[] })?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const message = errors.map((e) => e.message ?? "unknown error").join("; ");
    throw new SiteError(
      /auth|login/i.test(message) ? "auth" : "schema",
      `Kinopoisk GraphQL error: ${message}`,
    );
  }
  const page = parseKinopoiskPage(json);
  if (page.limit !== PAGE_SIZE || page.offset !== offset) {
    throw new SiteError(
      "schema",
      `Kinopoisk paging mismatch: requested offset ${offset}, got offset ${page.offset} and limit ${page.limit}`,
    );
  }
  return page;
}

export function createKinopoiskAdapter(): SiteAdapter {
  return {
    site: "kinopoisk",

    loginUrl(): string {
      return "https://www.kinopoisk.ru/";
    },

    async checkIdentity(
      session: ChromeSession,
      config: Config,
    ): Promise<IdentityResult> {
      let last: IdentityResult = { ok: false, reason: "unreadable" };
      // Kinopoisk's profile page redirects client-side and hydrates its header
      // after load, so an immediate read can miss the account bar. Retry a few
      // times before declaring the identity unreadable (still fail-closed).
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (attempt > 0)
          await new Promise((resolve) => setTimeout(resolve, 800));
        const page = await session.pageFor(
          "kinopoisk",
          "https://www.kinopoisk.ru/mykp/movies/",
        );
        const cleared = await waitForChallengeToClear(
          page,
          attempt === 0 ? 4000 : 8000,
        );
        const title = await page.title().catch(() => "");
        const currentUrl = page.url();
        if (
          !cleared ||
          isChallengeTitle(title) ||
          /captcha|showcaptcha|challenge/i.test(currentUrl)
        ) {
          last = {
            ok: false,
            reason: "challenge",
            detail: title || currentUrl,
          };
          continue;
        }
        const identity = resolveKinopoiskIdentity(
          200,
          "",
          await safePageContent(page),
        );
        if ("reason" in identity) {
          if (/passport|login|signin/i.test(currentUrl))
            return { ok: false, reason: "not_logged_in" };
          if (identity.reason === "not_logged_in")
            return { ok: false, reason: "not_logged_in" };
          last = { ok: false, reason: identity.reason };
          continue;
        }
        if (identity.uid !== config.kinopoiskUserId) {
          return { ok: false, reason: "wrong_account", observed: identity.uid };
        }
        return { ok: true, observed: identity.uid };
      }
      return last;
    },

    async read(
      _session: ChromeSession,
      config: Config,
      store: StateStore,
    ): Promise<SiteSnapshot> {
      const alias = config.kinopoiskUserId;
      const first = await fetchPage(alias, 0);
      const total = first.total;
      if (total <= 0)
        throw new SiteError(
          "schema",
          "Kinopoisk profile has no entries to read",
        );

      const items: KpMovieReactionItem[] = [...first.items];
      const offsets: number[] = [];
      for (let offset = PAGE_SIZE; offset < total; offset += PAGE_SIZE)
        offsets.push(offset);

      let next = 0;
      const workers = Array.from(
        { length: Math.min(READ_WORKERS, offsets.length) },
        async () => {
          for (;;) {
            const index = next;
            next += 1;
            if (index >= offsets.length) return;
            const offset = offsets[index]!;
            const page = await fetchPage(alias, offset);
            if (page.total !== total) {
              throw new SiteError(
                "schema",
                `Kinopoisk total changed during read (${total} to ${page.total})`,
              );
            }
            items.push(...page.items);
          }
        },
      );
      await Promise.all(workers);

      const uniqueIds = new Set(items.map((item) => String(item.movie.id)));
      if (items.length !== total || uniqueIds.size !== total) {
        throw new SiteError(
          "schema",
          `Kinopoisk read incomplete: expected ${total} entries, got ${items.length} items with ${uniqueIds.size} unique IDs`,
        );
      }

      const links = new Map<
        string,
        { imdbId?: string; tmdbId?: string; reason?: string }
      >();
      const missing: string[] = [];
      const infoById = new Map<
        string,
        {
          title: string;
          originalTitle?: string;
          year?: number;
          kind: "film" | "tv";
        }
      >();
      for (const item of items) {
        const movie = item.movie;
        if (!isSupportedTitle(movie.__typename)) continue;
        if (
          !item.reactions.some(
            (reaction) =>
              reaction.__typename === "Vote" && reaction.value !== undefined,
          )
        )
          continue;
        const id = String(movie.id);
        const titleObj = movie.title ?? {};
        const title =
          titleObj.original ||
          titleObj.localized ||
          titleObj.russian ||
          `Kinopoisk ${id}`;
        const yearRaw = movie.productionYear ?? movie.fallbackYear;
        infoById.set(id, {
          title,
          originalTitle: titleObj.original,
          year:
            typeof yearRaw === "number" && Number.isInteger(yearRaw)
              ? yearRaw
              : undefined,
          kind: kinopoiskKind(movie.__typename) === "tv" ? "tv" : "film",
        });
        const cached = store.getLink("kinopoisk", id);
        if (cached?.imdbId) {
          links.set(id, { imdbId: cached.imdbId, tmdbId: cached.tmdbId });
        } else {
          missing.push(id);
        }
      }

      if (missing.length > 0) {
        const wikidata = new WikidataClient();
        const mapped = await wikidata.mapKinopoiskToImdb(missing);
        for (const id of missing) {
          const entry = mapped.get(id);
          if (entry?.imdbId) {
            links.set(id, { imdbId: entry.imdbId, tmdbId: entry.tmdbId });
            const info = infoById.get(id);
            store.putLink({
              site: "kinopoisk",
              siteKey: id,
              imdbId: entry.imdbId,
              tmdbId: entry.tmdbId,
              title: info?.title,
              originalTitle: info?.originalTitle,
              year: info?.year,
              kind: info?.kind ?? "film",
              siteRef: { movieId: id },
            });
          } else {
            const link: { tmdbId?: string; reason?: string } = {};
            if (entry?.tmdbId) link.tmdbId = entry.tmdbId;
            if (entry && entry.imdbIds.length > 1) {
              link.reason = `ambiguous Wikidata IMDb IDs: ${entry.imdbIds.join(", ")}`;
            }
            links.set(id, link);
          }
        }
      }

      const out = kinopoiskRows(items, links);
      return makeSnapshot("kinopoisk", out.rows, {
        ignoredUnrated: out.ignoredUnrated,
        unresolved: out.unresolved as UnresolvedItem[],
      });
    },

    async resolveTarget(
      _session: ChromeSession,
      film: FilmQuery,
      store: StateStore,
      _config: Config,
    ): Promise<ResolveTargetResult> {
      const cached = store.findLinksByImdb("kinopoisk", film.imdbId);
      const distinct = new Map(cached.map((link) => [link.siteKey, link]));
      if (distinct.size > 1)
        return { ok: false, reason: "multiple Kinopoisk IDs matched" };
      if (cached.length === 1) {
        const kpId = cached[0]!.siteKey;
        return {
          ok: true,
          ref: {
            site: "kinopoisk",
            imdbId: film.imdbId,
            nativeKey: kpId,
            filmId: kpId,
          },
        };
      }

      const wikidata = new WikidataClient();
      const mapped = await wikidata.resolveImdbToKinopoisk([film.imdbId]);
      const candidates =
        mapped.get(film.imdbId.toLowerCase()) ?? mapped.get(film.imdbId) ?? [];
      if (candidates.length > 1)
        return { ok: false, reason: "multiple Kinopoisk IDs matched" };
      if (candidates.length === 0)
        return { ok: false, reason: "no Kinopoisk ID found via Wikidata" };
      const candidate = candidates[0]!;
      const check = validateKinopoiskCandidate(film, candidate);
      if (!check.ok) {
        return {
          ok: false,
          reason: `Kinopoisk candidate failed sanity check: ${check.reason}`,
        };
      }
      const kpId = candidate.kpId;
      store.putLink({
        site: "kinopoisk",
        siteKey: kpId,
        imdbId: film.imdbId,
        title: film.title,
        originalTitle: film.originalTitle,
        year: film.year,
        kind: film.kind ?? "film",
        siteRef: { movieId: kpId },
      });
      return {
        ok: true,
        ref: {
          site: "kinopoisk",
          imdbId: film.imdbId,
          nativeKey: kpId,
          filmId: kpId,
        },
      };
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
          `Kinopoisk target ${ref.nativeKey} has no numeric movie id`,
        );
      }
      const page = await session.ensureTab(
        "kinopoisk",
        "https://www.kinopoisk.ru/",
      );
      const hex = (): string => Math.random().toString(16).slice(2, 18);
      const requestId = `${Date.now()}-${Math.random().toString().slice(2)}:${Math.floor(Math.random() * 100)}`;
      const searchId = `${Date.now()}${Math.floor(Math.random() * 1_000_000_000)}`;
      const response = await pageFetch(
        page,
        `${KINOPOISK_GRAPHQL_URL}?operationName=${encodeURIComponent(KP_VOTE_OPERATION)}`,
        {
          method: "POST",
          headers: {
            ...graphqlHeaders(true),
            accept: "*/*",
            "accept-language": "ru,en;q=0.9",
            "x-kp-testids": "414549,436857,436979,1615440",
            "x-search-request-id": searchId,
            "x-request-id": requestId,
            traceparent: `00-${hex()}${hex()}-${hex()}-01`,
          },
          body: JSON.stringify({
            operationName: KP_VOTE_OPERATION,
            query: KP_VOTE_MUTATION,
            variables: { movieId: Number(ref.filmId), rate: value },
          }),
        },
      );
      const httpFailure = classifyWriteHttp(response, "Kinopoisk");
      if (httpFailure) throw httpFailure;
      let json: unknown;
      try {
        json = JSON.parse(response.text);
      } catch {
        throw classifyNonJsonWrite(response, "Kinopoisk");
      }
      const payload = json as {
        errors?: { message?: string }[];
        data?: {
          movie?: {
            vote?: {
              set?: { error?: { message?: string } | null; status?: unknown };
            };
          };
        };
      };
      if (Array.isArray(payload.errors) && payload.errors.length > 0) {
        const message = payload.errors
          .map((e) => e.message ?? "unknown error")
          .join("; ");
        const kind = /auth|login/i.test(message)
          ? "auth"
          : /rate.?limit|too many requests|throttl/i.test(message)
            ? "rate_limit"
            : "rejected";
        throw new SiteError(kind, `Kinopoisk GraphQL error: ${message}`);
      }
      const set = payload.data?.movie?.vote?.set;
      if (!set)
        throw new SiteError(
          "schema",
          "Kinopoisk rating response was missing data.movie.vote.set",
        );
      if (set.error?.message)
        throw new SiteError(
          "rejected",
          `Kinopoisk rate rejected: ${set.error.message}`,
        );
      if (!set.status)
        throw new SiteError(
          "rejected",
          `Kinopoisk did not confirm rating ${value} for ${ref.nativeKey}`,
        );
    },
  };
}
