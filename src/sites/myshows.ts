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
  parseMyshowsShowDetail,
  parseMyshowsShowStatuses,
  type MyshowsShowDetail,
} from "./myshows-parse.ts";

const HOME_URL = "https://en.myshows.me/";
const SESSION_URL = "https://en.myshows.me/api/session";
const RPC_URL = "https://en.myshows.me/v3/rpc/";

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

  async function postRpc(
    page: Parameters<typeof pageFetch>[0],
    token: string,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    const res = await pageFetch(page, RPC_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "x-apisrv-sql": "true",
        Authorization2: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (res.status === 401 || res.status === 403) {
      throw new SiteError(
        "auth",
        `MyShows API rejected the session (HTTP ${res.status})`,
        { status: res.status },
      );
    }
    if (res.status === 429) {
      throw new SiteError(
        "rate_limit",
        "MyShows rate-limited the API (HTTP 429)",
        { status: 429 },
      );
    }
    if (res.status >= 500) {
      throw new SiteError(
        "network",
        `MyShows API returned HTTP ${res.status}`,
        { status: res.status },
      );
    }
    let json: unknown;
    try {
      json = JSON.parse(res.text);
    } catch {
      if (isChallengeText(res.text)) {
        throw new SiteError("challenge", "MyShows API showed a human check");
      }
      if (looksLikeHtml(res.text)) {
        throw new SiteError(
          "auth",
          "MyShows API returned a login page (session expired)",
        );
      }
      throw new SiteError(
        res.status >= 200 && res.status < 300 ? "schema" : "rejected",
        `MyShows API returned HTTP ${res.status} without JSON`,
        { status: res.status },
      );
    }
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

  async function rpc(
    session: ChromeSession,
    page: Parameters<typeof pageFetch>[0],
    method: string,
    params: unknown,
  ): Promise<unknown> {
    let token = await tokenFor(session, page);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await postRpc(page, token, method, params);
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
      const statuses = parseMyshowsShowStatuses(
        await rpc(session, page, "profile.ShowStatuses", {}),
      );
      const rows: RatedRow[] = [];
      const unresolved: UnresolvedItem[] = [];
      let ignoredUnrated = 0;

      for (const status of statuses) {
        const key = `show:${status.showId}`;
        if (status.rating === 0) {
          ignoredUnrated += 1;
          continue;
        }
        let detail: MyshowsShowDetail | undefined;
        const cached = store.getLink("myshows", key);
        if (cached?.imdbId && /^tt\d+$/.test(cached.imdbId)) {
          detail = { showId: status.showId, imdbId: cached.imdbId };
          if (cached.title) detail.title = cached.title;
          if (cached.originalTitle) detail.originalTitle = cached.originalTitle;
          if (cached.year !== undefined) detail.year = cached.year;
        } else {
          const result = await rpc(session, page, "shows.GetById", {
            showId: Number(status.showId),
          });
          detail = parseMyshowsShowDetail(result);
          const title = detail.title ?? `MyShows show ${status.showId}`;
          if (detail.imdbId) {
            store.putLink({
              site: "myshows",
              siteKey: key,
              imdbId: detail.imdbId,
              title,
              originalTitle: detail.originalTitle,
              year: detail.year,
              kind: "tv",
              siteRef: { showId: status.showId },
            });
          }
        }
        const title =
          detail.title ?? cached?.title ?? `MyShows show ${status.showId}`;
        const originalTitle = detail.originalTitle ?? cached?.originalTitle;
        const year = detail.year ?? cached?.year;
        const imdbId = detail.imdbId ?? cached?.imdbId;
        const row: RatedRow = {
          site: "myshows",
          nativeKey: key,
          rawValue: status.rating,
          normalized: normalizeMyshowsStars(status.rating),
          kind: "tv",
          title,
          siteRef: { showId: status.showId },
        };
        if (imdbId) row.imdbId = imdbId;
        else {
          unresolved.push({
            site: "myshows",
            title,
            year,
            nativeKey: key,
            reason: "missing IMDb ID in MyShows show details",
          });
        }
        if (originalTitle) row.originalTitle = originalTitle;
        if (year !== undefined) row.year = year;
        rows.push(row);
      }

      return makeSnapshot("myshows", collapseIdenticalRows(rows), {
        ignoredUnrated,
        unresolved,
      });
    },

    async resolveTarget(
      session: ChromeSession,
      film: FilmQuery,
      store: StateStore,
      _config: Config,
    ): Promise<ResolveTargetResult> {
      if (film.kind !== "tv") {
        return { ok: false, reason: "MyShows sync supports TV shows only" };
      }
      const cached = store
        .findLinksByImdb("myshows", film.imdbId)
        .filter((link) => link.siteKey.startsWith("show:"));
      const distinct = new Map(cached.map((link) => [link.siteKey, link]));
      if (distinct.size > 1) {
        return { ok: false, reason: "multiple MyShows shows matched" };
      }
      if (cached.length === 1) {
        const link = cached[0]!;
        const showId =
          link.siteRef?.showId ?? link.siteKey.slice("show:".length);
        if (/^\d+$/.test(showId)) {
          return {
            ok: true,
            ref: {
              site: "myshows",
              imdbId: film.imdbId,
              nativeKey: `show:${showId}`,
              showId,
            },
          };
        }
      }

      const idMatch = /^tt(\d+)$/i.exec(film.imdbId);
      if (!idMatch) return { ok: false, reason: "invalid IMDb ID" };
      const page = await session.ensureTab("myshows", HOME_URL);
      let result: unknown;
      try {
        result = await rpc(session, page, "shows.GetByExternalId", {
          id: Number(idMatch[1]),
          source: "imdb",
        });
      } catch (error) {
        if (error instanceof SiteError && error.kind === "not_found") {
          return { ok: false, reason: "no MyShows show matched exact IMDb ID" };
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
      const ref: TargetRef = {
        site: "myshows",
        imdbId: film.imdbId,
        nativeKey: key,
        showId: show.showId,
      };
      return { ok: true, ref };
    },

    async write(
      session: ChromeSession,
      ref: TargetRef,
      value: number,
      _config: Config,
    ): Promise<void> {
      const showId =
        ref.showId ?? /^show:(\d+)$/.exec(ref.nativeKey)?.[1] ?? undefined;
      if (!showId || !/^\d+$/.test(showId)) {
        throw new SiteError(
          "rejected",
          `MyShows target ${ref.nativeKey} has no numeric show id`,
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
      const result = await rpc(session, page, "manage.RateShow", {
        id: Number(showId),
        rating: value,
      });
      if (result !== true) {
        throw new SiteError(
          "rejected",
          `MyShows did not confirm rating ${value} for show ${showId}`,
        );
      }
    },
  };
}
