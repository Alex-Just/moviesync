import {
  isChallengeTitle,
  pageFetch,
  waitForChallengeToClear,
} from "../browser.ts";
import type { ChromeSession } from "../browser.ts";
import type { Config } from "../config.ts";
import { SiteError } from "../errors.ts";
import { normalizeMyshowsStars } from "../scales.ts";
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
  extractMyshowsLogin,
  parseMyshowsMovieDetail,
  parseMyshowsMovieSearch,
  parseMyshowsMovieStatuses,
  parseMyshowsShowDetail,
  parseMyshowsShowStatuses,
  type MyshowsMovieSearchResult,
} from "./myshows-parse.ts";

const HOME_URL = "https://en.myshows.me/";
const SESSION_URL = "https://en.myshows.me/api/session";
const RPC_URL = "https://en.myshows.me/v3/rpc/";
/** Maximum TMDB search candidates checked by title before failing closed. */
const MOVIE_CANDIDATE_LIMIT = 12;
/** Detail lookups per JSON-RPC batch, matching the MyShows site client. */
const RPC_BATCH_SIZE = 12;

function looksLikeHtml(text: string): boolean {
  return /^\s*(?:<!doctype html|<html)/i.test(text.slice(0, 500));
}

function isChallengeText(text: string): boolean {
  return /just a moment|verifying you are human|captcha|challenge|checking your browser|ddos-guard/i.test(
    text.slice(0, 2000),
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type RpcError = { code?: unknown; message?: unknown };

function rpcEnvelopeError(error: RpcError): SiteError {
  const code = typeof error.code === "number" ? error.code : undefined;
  const message =
    typeof error.message === "string" && error.message.trim() !== ""
      ? error.message.trim()
      : "unknown error";
  if (code === 401 || code === 403) {
    return new SiteError(
      "auth",
      `MyShows API rejected the session: ${message}`,
    );
  }
  if (code === 429) {
    return new SiteError(
      "rate_limit",
      `MyShows rate-limited the API: ${message}`,
    );
  }
  if (code === 404) {
    return new SiteError("not_found", `MyShows not found: ${message}`, {
      status: 404,
    });
  }
  if (code === 400 || code === -32602) {
    return new SiteError(
      "rejected",
      `MyShows rejected the request: ${message}`,
      {
        status: 400,
      },
    );
  }
  return new SiteError("schema", `MyShows API error: ${message}`);
}

/** Order TMDB search candidates by exact title and year before detail lookups. */
function rankMovieCandidates(
  candidates: MyshowsMovieSearchResult[],
  film: FilmQuery,
): MyshowsMovieSearchResult[] {
  const titles = new Set(
    [film.title, film.originalTitle]
      .map((title) => title?.trim().toLowerCase())
      .filter((title): title is string => title !== undefined && title !== ""),
  );
  const score = (candidate: MyshowsMovieSearchResult): number => {
    const titleMatch =
      (candidate.title !== undefined &&
        titles.has(candidate.title.toLowerCase())) ||
      (candidate.originalTitle !== undefined &&
        titles.has(candidate.originalTitle.toLowerCase()));
    const yearMatch = film.year !== undefined && candidate.year === film.year;
    return (titleMatch ? 0 : 2) + (yearMatch ? 0 : 1);
  };
  return candidates
    .map((candidate, index) => ({ candidate, index, score: score(candidate) }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map(({ candidate }) => candidate);
}

interface MyshowsRatedStatus {
  id: string;
  rating: number;
}

interface MyshowsTitleDetail {
  imdbId?: string;
  title?: string;
  originalTitle?: string;
  year?: number;
}

/** Map rated MyShows shows or movies to snapshot rows, caching IMDb links. */
async function readRatedRows(opts: {
  store: StateStore;
  statuses: MyshowsRatedStatus[];
  kind: "tv" | "film";
  prefix: "show" | "film";
  refField: "showId" | "movieId";
  label: "show" | "movie";
  fetchDetails: (ids: string[]) => Promise<MyshowsTitleDetail[]>;
}): Promise<{
  rows: RatedRow[];
  unresolved: UnresolvedItem[];
  ignoredUnrated: number;
}> {
  const rows: RatedRow[] = [];
  const unresolved: UnresolvedItem[] = [];
  let ignoredUnrated = 0;
  const fetched = new Map<string, MyshowsTitleDetail>();
  const pending: string[] = [];
  const seen = new Set<string>();
  for (const status of opts.statuses) {
    if (status.rating === 0) {
      ignoredUnrated += 1;
      continue;
    }
    const key = `${opts.prefix}:${status.id}`;
    const cached = opts.store.getLink("myshows", key);
    const hasCachedImdb =
      cached?.imdbId !== undefined && /^tt\d+$/.test(cached.imdbId);
    if (!hasCachedImdb && !seen.has(status.id)) {
      seen.add(status.id);
      pending.push(status.id);
    }
  }
  for (let start = 0; start < pending.length; start += RPC_BATCH_SIZE) {
    const chunk = pending.slice(start, start + RPC_BATCH_SIZE);
    const details = await opts.fetchDetails(chunk);
    if (details.length !== chunk.length) {
      throw new SiteError(
        "schema",
        `MyShows ${opts.label} details count did not match request`,
      );
    }
    chunk.forEach((id, index) => {
      const detail = details[index];
      if (!detail) {
        throw new SiteError(
          "schema",
          `MyShows ${opts.label} detail is missing`,
        );
      }
      fetched.set(id, detail);
    });
  }

  for (const status of opts.statuses) {
    if (status.rating === 0) continue;
    const key = `${opts.prefix}:${status.id}`;
    let detail: MyshowsTitleDetail | undefined;
    const cached = opts.store.getLink("myshows", key);
    if (cached?.imdbId && /^tt\d+$/.test(cached.imdbId)) {
      detail = { imdbId: cached.imdbId };
      if (cached.title) detail.title = cached.title;
      if (cached.originalTitle) detail.originalTitle = cached.originalTitle;
      if (cached.year !== undefined) detail.year = cached.year;
    } else {
      detail = fetched.get(status.id);
      if (!detail) {
        throw new SiteError(
          "schema",
          `MyShows ${opts.label} ${status.id} detail is missing`,
        );
      }
      const title = detail.title ?? `MyShows ${opts.label} ${status.id}`;
      if (detail.imdbId) {
        opts.store.putLink({
          site: "myshows",
          siteKey: key,
          imdbId: detail.imdbId,
          title,
          originalTitle: detail.originalTitle,
          year: detail.year,
          kind: opts.kind,
          siteRef: { [opts.refField]: status.id },
        });
      }
    }
    const title =
      detail.title ?? cached?.title ?? `MyShows ${opts.label} ${status.id}`;
    const originalTitle = detail.originalTitle ?? cached?.originalTitle;
    const year = detail.year ?? cached?.year;
    const imdbId = detail.imdbId ?? cached?.imdbId;
    const row: RatedRow = {
      site: "myshows",
      nativeKey: key,
      rawValue: status.rating,
      normalized: normalizeMyshowsStars(status.rating),
      kind: opts.kind,
      title,
      siteRef: { [opts.refField]: status.id },
    };
    if (imdbId) row.imdbId = imdbId;
    else {
      unresolved.push({
        site: "myshows",
        title,
        year,
        nativeKey: key,
        reason: `missing IMDb ID in MyShows ${opts.label} details`,
      });
    }
    if (originalTitle) row.originalTitle = originalTitle;
    if (year !== undefined) row.year = year;
    rows.push(row);
  }
  return { rows, unresolved, ignoredUnrated };
}

export function createMyshowsAdapter(): SiteAdapter {
  let cachedToken: { session: ChromeSession; token: string } | undefined;

  async function refreshToken(
    session: ChromeSession,
    page: Parameters<typeof pageFetch>[0],
  ): Promise<string> {
    const res = await pageFetch(page, SESSION_URL, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ locale: "en" }),
    });
    if (res.status === 401 || res.status === 403) {
      throw new SiteError("auth", "MyShows is not logged in", {
        status: res.status,
      });
    }
    if (res.status === 429) {
      throw new SiteError(
        "rate_limit",
        "MyShows rate-limited the session refresh (HTTP 429)",
        { status: 429 },
      );
    }
    if (res.status >= 500) {
      throw new SiteError(
        "network",
        `MyShows session refresh returned HTTP ${res.status}`,
        { status: res.status },
      );
    }
    if (res.status !== 200) {
      throw new SiteError(
        "schema",
        `MyShows session refresh returned HTTP ${res.status}`,
        { status: res.status },
      );
    }
    if (isChallengeTitle(res.text.slice(0, 600))) {
      throw new SiteError("challenge", "MyShows showed a human check");
    }
    if (looksLikeHtml(res.text)) {
      throw new SiteError(
        "auth",
        "MyShows session refresh returned a login page (session expired)",
      );
    }
    let json: unknown;
    try {
      json = JSON.parse(res.text);
    } catch {
      throw new SiteError(
        "schema",
        "MyShows session refresh returned invalid JSON",
      );
    }
    const token = (json as { token?: unknown })?.token;
    if (typeof token !== "string" || token === "") {
      throw new SiteError("auth", "MyShows session refresh returned no token");
    }
    cachedToken = { session, token };
    return token;
  }

  async function tokenFor(
    session: ChromeSession,
    page: Parameters<typeof pageFetch>[0],
  ): Promise<string> {
    if (cachedToken?.session === session) return cachedToken.token;
    return refreshToken(session, page);
  }

  function rpcHeaders(token: string): Record<string, string> {
    return {
      "content-type": "application/json",
      accept: "application/json",
      "x-apisrv-sql": "true",
      Authorization2: `Bearer ${token}`,
    };
  }

  function ensureRpcHttpOk(status: number): void {
    if (status === 401 || status === 403) {
      throw new SiteError(
        "auth",
        `MyShows API rejected the session (HTTP ${status})`,
        { status },
      );
    }
    if (status === 429) {
      throw new SiteError(
        "rate_limit",
        "MyShows rate-limited the API (HTTP 429)",
        { status: 429 },
      );
    }
    if (status >= 500) {
      throw new SiteError("network", `MyShows API returned HTTP ${status}`, {
        status,
      });
    }
  }

  function parseRpcJson(text: string, status: number): unknown {
    try {
      return JSON.parse(text);
    } catch {
      if (isChallengeText(text)) {
        throw new SiteError("challenge", "MyShows API showed a human check");
      }
      if (looksLikeHtml(text)) {
        throw new SiteError(
          "auth",
          "MyShows API returned a login page (session expired)",
        );
      }
      throw new SiteError(
        status >= 200 && status < 300 ? "schema" : "rejected",
        `MyShows API returned HTTP ${status} without JSON`,
        { status },
      );
    }
  }

  async function postRpc(
    page: Parameters<typeof pageFetch>[0],
    token: string,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    const res = await pageFetch(page, RPC_URL, {
      method: "POST",
      headers: rpcHeaders(token),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    ensureRpcHttpOk(res.status);
    const json = parseRpcJson(res.text, res.status);
    if (Array.isArray(json) || json === null || typeof json !== "object") {
      throw new SiteError(
        "schema",
        "MyShows API returned an unexpected response",
      );
    }
    const envelope = json as { result?: unknown; error?: RpcError };
    if (envelope.error) throw rpcEnvelopeError(envelope.error);
    if (!("result" in envelope)) {
      throw new SiteError("schema", "MyShows API response is missing result");
    }
    return envelope.result;
  }

  async function postRpcBatch(
    page: Parameters<typeof pageFetch>[0],
    token: string,
    calls: { method: string; params: unknown }[],
  ): Promise<unknown[]> {
    const res = await pageFetch(page, RPC_URL, {
      method: "POST",
      headers: rpcHeaders(token),
      body: JSON.stringify(
        calls.map((call, index) => ({
          jsonrpc: "2.0",
          id: index + 1,
          method: call.method,
          params: call.params,
        })),
      ),
    });
    ensureRpcHttpOk(res.status);
    const json = parseRpcJson(res.text, res.status);
    if (!Array.isArray(json) || json.length !== calls.length) {
      throw new SiteError(
        "schema",
        "MyShows API returned an unexpected batch response",
      );
    }
    const byId = new Map<number, { result?: unknown; error?: RpcError }>();
    for (const raw of json) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        throw new SiteError(
          "schema",
          "MyShows API returned an unexpected batch response",
        );
      }
      const envelope = raw as {
        id?: unknown;
        result?: unknown;
        error?: RpcError;
      };
      if (
        typeof envelope.id !== "number" ||
        !Number.isInteger(envelope.id) ||
        envelope.id < 1 ||
        envelope.id > calls.length ||
        byId.has(envelope.id)
      ) {
        throw new SiteError(
          "schema",
          "MyShows API returned an unexpected batch response",
        );
      }
      byId.set(envelope.id, envelope);
    }
    return calls.map((_call, index) => {
      const envelope = byId.get(index + 1);
      if (!envelope) {
        throw new SiteError(
          "schema",
          "MyShows API batch response is missing a result",
        );
      }
      if (envelope.error) throw rpcEnvelopeError(envelope.error);
      if (!("result" in envelope)) {
        throw new SiteError(
          "schema",
          "MyShows API batch response is missing result",
        );
      }
      return envelope.result;
    });
  }

  async function withTokenRetry<T>(
    session: ChromeSession,
    page: Parameters<typeof pageFetch>[0],
    run: (token: string) => Promise<T>,
  ): Promise<T> {
    let token = await tokenFor(session, page);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await run(token);
      } catch (error) {
        if (
          attempt === 0 &&
          error instanceof SiteError &&
          error.kind === "auth" &&
          cachedToken?.session === session
        ) {
          cachedToken = undefined;
          token = await tokenFor(session, page);
          continue;
        }
        throw error;
      }
    }
    throw new SiteError("auth", "MyShows API rejected the refreshed session");
  }

  function rpc(
    session: ChromeSession,
    page: Parameters<typeof pageFetch>[0],
    method: string,
    params: unknown,
  ): Promise<unknown> {
    return withTokenRetry(session, page, (token) =>
      postRpc(page, token, method, params),
    );
  }

  function rpcBatch(
    session: ChromeSession,
    page: Parameters<typeof pageFetch>[0],
    calls: { method: string; params: unknown }[],
  ): Promise<unknown[]> {
    return withTokenRetry(session, page, (token) =>
      postRpcBatch(page, token, calls),
    );
  }

  return {
    site: "myshows",

    loginUrl(): string {
      return HOME_URL;
    },

    async checkIdentity(
      session: ChromeSession,
      config: Config,
    ): Promise<IdentityResult> {
      const page = await session.pageFor("myshows", HOME_URL);
      const cleared = await waitForChallengeToClear(page, 8000);
      const title = await page.title().catch(() => "");
      if (
        !cleared ||
        isChallengeTitle(title) ||
        /captcha|challenge/i.test(page.url())
      ) {
        return { ok: false, reason: "challenge", detail: title || page.url() };
      }
      try {
        const result = await rpc(session, page, "profile.Get", {});
        const login = extractMyshowsLogin(result);
        if (!login) return { ok: false, reason: "not_logged_in" };
        if (login.toLowerCase() !== config.myshowsUsername.toLowerCase()) {
          return { ok: false, reason: "wrong_account", observed: login };
        }
        return { ok: true, observed: login };
      } catch (error) {
        if (error instanceof SiteError) {
          if (error.kind === "auth" || error.kind === "not_found") {
            return { ok: false, reason: "not_logged_in" };
          }
          if (error.kind === "challenge") {
            return { ok: false, reason: "challenge", detail: error.message };
          }
          if (error.kind === "rate_limit" || error.kind === "network") {
            return { ok: false, reason: "unreachable", detail: error.message };
          }
          return { ok: false, reason: "unreadable", detail: error.message };
        }
        return {
          ok: false,
          reason: "unreachable",
          detail: errorMessage(error),
        };
      }
    },

    async read(
      session: ChromeSession,
      _config: Config,
      store: StateStore,
    ): Promise<SiteSnapshot> {
      const page = await session.ensureTab("myshows", HOME_URL);
      const showStatuses = parseMyshowsShowStatuses(
        await rpc(session, page, "profile.ShowStatuses", {}),
      );
      const movieStatuses = parseMyshowsMovieStatuses(
        await rpc(session, page, "profile.MovieStatuses", {}),
      );
      const shows = await readRatedRows({
        store,
        statuses: showStatuses.map((status) => ({
          id: status.showId,
          rating: status.rating,
        })),
        kind: "tv",
        prefix: "show",
        refField: "showId",
        label: "show",
        fetchDetails: async (ids) =>
          (
            await rpcBatch(
              session,
              page,
              ids.map((id) => ({
                method: "shows.GetById",
                params: { showId: Number(id) },
              })),
            )
          ).map((result) => parseMyshowsShowDetail(result)),
      });
      const movies = await readRatedRows({
        store,
        statuses: movieStatuses.map((status) => ({
          id: status.movieId,
          rating: status.rating,
        })),
        kind: "film",
        prefix: "film",
        refField: "movieId",
        label: "movie",
        fetchDetails: async (ids) =>
          (
            await rpcBatch(
              session,
              page,
              ids.map((id) => ({
                method: "movies.GetById",
                params: { movieId: Number(id) },
              })),
            )
          ).map((result) => parseMyshowsMovieDetail(result)),
      });

      return makeSnapshot(
        "myshows",
        collapseIdenticalRows([...shows.rows, ...movies.rows]),
        {
          ignoredUnrated: shows.ignoredUnrated + movies.ignoredUnrated,
          unresolved: [...shows.unresolved, ...movies.unresolved],
        },
      );
    },

    async resolveTarget(
      session: ChromeSession,
      film: FilmQuery,
      store: StateStore,
      _config: Config,
    ): Promise<ResolveTargetResult> {
      const kind = film.kind === "tv" ? "tv" : "film";
      const prefix = kind === "tv" ? "show" : "film";
      const plural = kind === "tv" ? "shows" : "movies";
      const cached = store
        .findLinksByImdb("myshows", film.imdbId)
        .filter((link) => link.siteKey.startsWith(`${prefix}:`));
      const distinct = new Map(cached.map((link) => [link.siteKey, link]));
      if (distinct.size > 1) {
        return { ok: false, reason: `multiple MyShows ${plural} matched` };
      }
      if (cached.length === 1) {
        const link = cached[0]!;
        const id =
          (kind === "tv" ? link.siteRef?.showId : link.siteRef?.movieId) ??
          link.siteKey.slice(prefix.length + 1);
        if (/^\d+$/.test(id) && id !== "0") {
          const ref: TargetRef = {
            site: "myshows",
            imdbId: film.imdbId,
            nativeKey: `${prefix}:${id}`,
          };
          if (kind === "tv") ref.showId = id;
          else ref.filmId = id;
          return { ok: true, ref };
        }
      }

      const page = await session.ensureTab("myshows", HOME_URL);
      if (kind === "tv") {
        const idMatch = /^tt(\d+)$/i.exec(film.imdbId);
        if (!idMatch) return { ok: false, reason: "invalid IMDb ID" };
        let result: unknown;
        try {
          result = await rpc(session, page, "shows.GetByExternalId", {
            id: Number(idMatch[1]),
            source: "imdb",
          });
        } catch (error) {
          if (error instanceof SiteError && error.kind === "not_found") {
            return {
              ok: false,
              reason: "no MyShows show matched exact IMDb ID",
            };
          }
          throw error;
        }
        if (result === null || result === undefined || result === false) {
          return { ok: false, reason: "no MyShows show matched exact IMDb ID" };
        }
        const show = parseMyshowsShowDetail(result);
        if (!show.imdbId || show.imdbId !== film.imdbId.toLowerCase()) {
          return {
            ok: false,
            reason: "MyShows show IMDb ID did not match exact IMDb ID",
          };
        }
        const key = `show:${show.showId}`;
        store.putLink({
          site: "myshows",
          siteKey: key,
          imdbId: film.imdbId,
          title: show.title ?? film.title,
          originalTitle: show.originalTitle ?? film.originalTitle,
          year: show.year ?? film.year,
          kind: "tv",
          siteRef: { showId: show.showId },
        });
        return {
          ok: true,
          ref: {
            site: "myshows",
            imdbId: film.imdbId,
            nativeKey: key,
            showId: show.showId,
          },
        };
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
        return { ok: false, reason: "no title available to search MyShows" };
      }
      const targetImdbId = film.imdbId.toLowerCase();
      for (const query of queries) {
        const result = await rpc(session, page, "movies.SearchExternalMovies", {
          source: "tmdb",
          query,
        });
        const candidates = rankMovieCandidates(
          parseMyshowsMovieSearch(result),
          film,
        );
        for (const candidate of candidates.slice(0, MOVIE_CANDIDATE_LIMIT)) {
          const detail = parseMyshowsMovieDetail(
            await rpc(session, page, "movies.GetById", {
              movieId: Number(candidate.movieId),
            }),
          );
          if (detail.imdbId !== targetImdbId) continue;
          const key = `film:${detail.movieId}`;
          store.putLink({
            site: "myshows",
            siteKey: key,
            imdbId: film.imdbId,
            title: detail.title ?? candidate.title ?? film.title,
            originalTitle:
              detail.originalTitle ??
              candidate.originalTitle ??
              film.originalTitle,
            year: detail.year ?? candidate.year ?? film.year,
            kind: "film",
            siteRef: { movieId: detail.movieId },
          });
          return {
            ok: true,
            ref: {
              site: "myshows",
              imdbId: film.imdbId,
              nativeKey: key,
              filmId: detail.movieId,
            },
          };
        }
      }
      return { ok: false, reason: "no MyShows movie matched exact IMDb ID" };
    },

    async write(
      session: ChromeSession,
      ref: TargetRef,
      value: number,
      _config: Config,
    ): Promise<void> {
      const showMatch = /^show:(\d+)$/.exec(ref.nativeKey);
      const filmMatch = /^film:(\d+)$/.exec(ref.nativeKey);
      const isMovie =
        ref.nativeKey.startsWith("film:") ||
        (ref.filmId !== undefined && !ref.nativeKey.startsWith("show:"));
      const id = isMovie
        ? (ref.filmId ?? filmMatch?.[1])
        : (ref.showId ?? showMatch?.[1]);
      const label = isMovie ? "movie" : "show";
      if (!id || !/^\d+$/.test(id) || id === "0") {
        throw new SiteError(
          "rejected",
          `MyShows target ${ref.nativeKey} has no numeric ${label} id`,
        );
      }
      try {
        normalizeMyshowsStars(value);
      } catch {
        throw new SiteError(
          "rejected",
          `MyShows target ${ref.nativeKey} has invalid rating ${value}`,
        );
      }
      const page = await session.ensureTab("myshows", HOME_URL);
      let result: unknown;
      if (isMovie) {
        result = await rpc(session, page, "manage.RateMovie", {
          movieId: Number(id),
          rating: value,
        });
      } else {
        result = await rpc(session, page, "manage.RateShow", {
          id: Number(id),
          rating: value,
        });
        if (result !== true) {
          // MyShows rejects ratings for shows that are not tracked yet. Its
          // own rating flow first adds the show as "watching", then rates it.
          const tracked = await rpc(session, page, "manage.SetShowStatus", {
            id: Number(id),
            status: "watching",
          });
          if (tracked === true) {
            result = await rpc(session, page, "manage.RateShow", {
              id: Number(id),
              rating: value,
            });
          }
        }
      }
      if (result !== true) {
        throw new SiteError(
          "rejected",
          `MyShows did not confirm rating ${value} for ${label} ${id}`,
        );
      }
    },
  };
}
