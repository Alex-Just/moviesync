import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { RecsStore } from "./db.ts";
import {
  REC_SITES,
  type RecKind,
  type RecSite,
  type RecSort,
  type RecommendationsQuery,
  type VotesSource,
} from "./types.ts";

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cross-origin-resource-policy": "same-origin",
};

const STATIC_ASSETS: Record<string, { file: string; contentType: string }> = {
  "/": { file: "index.html", contentType: "text/html; charset=utf-8" },
  "/index.html": {
    file: "index.html",
    contentType: "text/html; charset=utf-8",
  },
  "/app.js": { file: "app.js", contentType: "text/javascript; charset=utf-8" },
  "/styles.css": { file: "styles.css", contentType: "text/css; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", contentType: "image/svg+xml" },
};

const SORTS: readonly RecSort[] = [
  "score",
  "year_desc",
  "year_asc",
  "title",
  "community",
  "sources",
];

class BadRequestError extends Error {}

const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

/**
 * Reject non-loopback Host headers so DNS names that resolve to 127.0.0.1
 * (DNS rebinding) cannot read or change the local recommendations store.
 */
export function isLoopbackHost(host: string | undefined): boolean {
  return typeof host === "string" && LOOPBACK_HOST_RE.test(host.trim());
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

function localMutationError(
  req: http.IncomingMessage,
): { status: number; error: string } | null {
  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    return { status: 415, error: "Content-Type must be application/json" };
  }
  const fetchSite = req.headers["sec-fetch-site"];
  if (
    typeof fetchSite === "string" &&
    fetchSite !== "" &&
    fetchSite !== "same-origin" &&
    fetchSite !== "none"
  ) {
    return { status: 403, error: "Cross-origin requests are not allowed" };
  }
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin !== "") {
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = "";
    }
    const requestHost = String(req.headers.host ?? "").toLowerCase();
    if (originHost === "" || originHost !== requestHost) {
      return { status: 403, error: "Cross-origin requests are not allowed" };
    }
  }
  return null;
}

function sendText(
  res: http.ServerResponse,
  status: number,
  text: string,
  contentType = "text/plain; charset=utf-8",
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": contentType,
    "cache-control": "no-cache",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

function lastParam(params: URLSearchParams, key: string): string | undefined {
  const values = params.getAll(key);
  if (values.length === 0) return undefined;
  return values[values.length - 1];
}

function parseInteger(
  raw: string | undefined,
  name: string,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new BadRequestError(`${name} must be an integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new BadRequestError(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

function parseFiniteNumber(
  raw: string | undefined,
  name: string,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined) return undefined;
  if (raw.trim() === "") {
    throw new BadRequestError(`${name} must be a number`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new BadRequestError(
      `${name} must be a number between ${min} and ${max}`,
    );
  }
  return value;
}

const VOTES_SOURCES: readonly VotesSource[] = [
  "any",
  "imdb",
  "movielens",
  "myshows",
];

function parseListParam(
  params: URLSearchParams,
  keys: string[],
  name: string,
  maxLength = 60,
  maxItems = 40,
): string[] {
  const values: string[] = [];
  for (const key of keys) {
    for (const raw of params.getAll(key)) {
      for (const part of raw.split(",")) {
        const trimmed = part.trim();
        if (trimmed === "") continue;
        if (trimmed.length > maxLength) {
          throw new BadRequestError(
            `${name} values must be at most ${maxLength} characters`,
          );
        }
        if (
          !values.some((value) => value.toLowerCase() === trimmed.toLowerCase())
        ) {
          values.push(trimmed);
        }
      }
    }
  }
  if (values.length > maxItems) {
    throw new BadRequestError(`Too many ${name} values (max ${maxItems})`);
  }
  return values;
}

function parseRangePair(
  params: URLSearchParams,
  minKey: string,
  maxKey: string,
  min: number,
  max: number,
): { min?: number; max?: number } {
  const minValue = parseFiniteNumber(
    lastParam(params, minKey),
    minKey,
    min,
    max,
  );
  const maxValue = parseFiniteNumber(
    lastParam(params, maxKey),
    maxKey,
    min,
    max,
  );
  if (minValue !== undefined && maxValue !== undefined && minValue > maxValue) {
    throw new BadRequestError(`${minKey} must not exceed ${maxKey}`);
  }
  const out: { min?: number; max?: number } = {};
  if (minValue !== undefined) out.min = minValue;
  if (maxValue !== undefined) out.max = maxValue;
  return out;
}

function parseSources(params: URLSearchParams): RecSite[] {
  const raw: string[] = [];
  for (const key of ["sources", "source"]) {
    for (const value of params.getAll(key)) {
      for (const part of value.split(",")) {
        const trimmed = part.trim().toLowerCase();
        if (trimmed !== "") raw.push(trimmed);
      }
    }
  }
  const sites: RecSite[] = [];
  for (const value of raw) {
    if (!REC_SITES.includes(value as RecSite)) {
      throw new BadRequestError(
        `Unknown source "${value}". Expected one of: ${REC_SITES.join(", ")}`,
      );
    }
    if (!sites.includes(value as RecSite)) sites.push(value as RecSite);
  }
  return sites;
}

export function parseRecommendationsQuery(
  params: URLSearchParams,
): RecommendationsQuery {
  const query: RecommendationsQuery = {};
  const q = lastParam(params, "q");
  if (q !== undefined) {
    const trimmed = q.trim();
    if (trimmed.length > 200) {
      throw new BadRequestError("q must be at most 200 characters");
    }
    if (trimmed !== "") query.q = trimmed;
  }
  const kind = lastParam(params, "type");
  if (kind !== undefined && kind !== "") {
    if (kind !== "film" && kind !== "tv") {
      throw new BadRequestError('type must be "film" or "tv"');
    }
    query.kind = kind as RecKind;
  }
  const after = parseInteger(lastParam(params, "after"), "after", 1800, 2200);
  if (after !== undefined) query.after = after;
  const before = parseInteger(
    lastParam(params, "before"),
    "before",
    1800,
    2200,
  );
  if (before !== undefined) query.before = before;
  const year = parseInteger(lastParam(params, "year"), "year", 1800, 2200);
  if (year !== undefined) query.year = year;
  const yearFrom = parseInteger(
    lastParam(params, "yearFrom"),
    "yearFrom",
    1800,
    2200,
  );
  if (yearFrom !== undefined) query.yearFrom = yearFrom;
  const yearTo = parseInteger(
    lastParam(params, "yearTo"),
    "yearTo",
    1800,
    2200,
  );
  if (yearTo !== undefined) query.yearTo = yearTo;
  if (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo) {
    throw new BadRequestError("yearFrom must not exceed yearTo");
  }
  const decade = parseInteger(
    lastParam(params, "decade"),
    "decade",
    1800,
    2190,
  );
  if (decade !== undefined) {
    if (decade % 10 !== 0) {
      throw new BadRequestError("decade must be a multiple of 10 (e.g. 1990)");
    }
    query.decade = decade;
  }

  const genres = parseListParam(params, ["genre", "genres"], "genres", 60);
  if (genres.length > 0) query.genres = genres;
  const genreMode = lastParam(params, "genreMode");
  if (genreMode !== undefined && genreMode !== "") {
    if (genreMode !== "any" && genreMode !== "all") {
      throw new BadRequestError('genreMode must be "any" or "all"');
    }
    query.genreMode = genreMode;
  }
  const excludeGenres = parseListParam(
    params,
    ["excludeGenre", "excludeGenres"],
    "excludeGenres",
    60,
  );
  if (excludeGenres.length > 0) query.excludeGenres = excludeGenres;
  const countries = parseListParam(
    params,
    ["country", "countries"],
    "countries",
    80,
  );
  if (countries.length > 0) query.countries = countries;
  const excludeCountries = parseListParam(
    params,
    ["excludeCountry", "excludeCountries"],
    "excludeCountries",
    80,
  );
  if (excludeCountries.length > 0) query.excludeCountries = excludeCountries;
  const sources = parseSources(params);
  if (sources.length > 0) query.sources = sources;
  const sourceMode = lastParam(params, "sourceMode");
  if (sourceMode !== undefined && sourceMode !== "") {
    if (sourceMode !== "any" && sourceMode !== "all") {
      throw new BadRequestError('sourceMode must be "any" or "all"');
    }
    query.sourceMode = sourceMode;
  }
  const minSources = parseInteger(
    lastParam(params, "minSources"),
    "minSources",
    0,
    6,
  );
  if (minSources !== undefined) query.minSources = minSources;
  const minScore = parseFiniteNumber(
    lastParam(params, "minScore"),
    "minScore",
    0,
    10,
  );
  if (minScore !== undefined) query.minScore = minScore;
  const maxScore = parseFiniteNumber(
    lastParam(params, "maxScore"),
    "maxScore",
    0,
    10,
  );
  if (maxScore !== undefined) query.maxScore = maxScore;
  if (minScore !== undefined && maxScore !== undefined && minScore > maxScore) {
    throw new BadRequestError("minScore must not exceed maxScore");
  }
  const imdbRating = parseRangePair(
    params,
    "minImdbRating",
    "maxImdbRating",
    0,
    10,
  );
  if (imdbRating.min !== undefined) query.minImdbRating = imdbRating.min;
  if (imdbRating.max !== undefined) query.maxImdbRating = imdbRating.max;
  const kpRating = parseRangePair(params, "minKpRating", "maxKpRating", 0, 10);
  if (kpRating.min !== undefined) query.minKpRating = kpRating.min;
  if (kpRating.max !== undefined) query.maxKpRating = kpRating.max;
  const critickerPsi = parseRangePair(
    params,
    "minCritickerPsi",
    "maxCritickerPsi",
    0,
    100,
  );
  if (critickerPsi.min !== undefined) query.minCritickerPsi = critickerPsi.min;
  if (critickerPsi.max !== undefined) query.maxCritickerPsi = critickerPsi.max;
  const mlAvg = parseRangePair(params, "minMlAvg", "maxMlAvg", 0, 5);
  if (mlAvg.min !== undefined) query.minMlAvg = mlAvg.min;
  if (mlAvg.max !== undefined) query.maxMlAvg = mlAvg.max;
  const msPercent = parseRangePair(
    params,
    "minMsPercent",
    "maxMsPercent",
    0,
    100,
  );
  if (msPercent.min !== undefined) query.minMsPercent = msPercent.min;
  if (msPercent.max !== undefined) query.maxMsPercent = msPercent.max;
  const quality = parseRangePair(params, "minQuality", "maxQuality", 0, 10);
  if (quality.min !== undefined) query.minQuality = quality.min;
  if (quality.max !== undefined) query.maxQuality = quality.max;
  const minVotes = parseInteger(
    lastParam(params, "minVotes"),
    "minVotes",
    0,
    1_000_000_000,
  );
  if (minVotes !== undefined) query.minVotes = minVotes;
  const votesSource = lastParam(params, "votesSource");
  if (votesSource !== undefined && votesSource !== "") {
    if (!VOTES_SOURCES.includes(votesSource as VotesSource)) {
      throw new BadRequestError(
        `votesSource must be one of: ${VOTES_SOURCES.join(", ")}`,
      );
    }
    query.votesSource = votesSource as VotesSource;
  }
  const sort = lastParam(params, "sort");
  if (sort !== undefined && sort !== "") {
    if (!SORTS.includes(sort as RecSort)) {
      throw new BadRequestError(`sort must be one of: ${SORTS.join(", ")}`);
    }
    query.sort = sort as RecSort;
  }
  const limitRaw = parseInteger(lastParam(params, "limit"), "limit", 1, 100000);
  if (limitRaw !== undefined) query.limit = Math.min(100, limitRaw);
  const offset = parseInteger(
    lastParam(params, "offset"),
    "offset",
    0,
    1_000_000,
  );
  if (offset !== undefined) query.offset = offset;
  return query;
}

export interface RecsServerOptions {
  store: RecsStore;
  port?: number;
  webDir?: string;
}

export interface RecsServerHandle {
  server: http.Server;
  port: number;
  url: string;
  close(): Promise<void>;
}

function readStaticFile(
  webDir: string,
  pathname: string,
): { body: Buffer; contentType: string } | undefined {
  const asset = STATIC_ASSETS[pathname];
  if (!asset) return undefined;
  try {
    const body = readFileSync(path.join(webDir, asset.file));
    return { body, contentType: asset.contentType };
  } catch {
    return undefined;
  }
}

export async function startRecsServer(
  options: RecsServerOptions,
): Promise<RecsServerHandle> {
  const { store } = options;
  const requestedPort = options.port ?? 4310;
  const webDir = options.webDir ?? path.join(import.meta.dirname, "web");

  async function handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const method = req.method ?? "GET";
    if (!isLoopbackHost(req.headers.host)) {
      sendJson(res, 403, { error: "Host not allowed" });
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      sendJson(res, 400, { error: "Invalid request URL" });
      return;
    }
    const pathname = url.pathname;
    if (pathname.startsWith("/api/")) {
      const skipMatch = /^\/api\/titles\/([^/]+)\/skip$/.exec(pathname);
      if (skipMatch) {
        if (method !== "POST" && method !== "DELETE") {
          res.setHeader("allow", "POST, DELETE");
          sendJson(res, 405, { error: "Method not allowed" });
          return;
        }
        const rejected = localMutationError(req);
        if (rejected) {
          sendJson(res, rejected.status, { error: rejected.error });
          return;
        }
        try {
          let id: string;
          try {
            id = decodeURIComponent(skipMatch[1] ?? "");
          } catch {
            throw new BadRequestError("Invalid title id");
          }
          if (id === "" || id.length > 300) {
            throw new BadRequestError("Invalid title id");
          }
          if (method === "POST") {
            const skippedAt = store.skipTitle(id);
            if (skippedAt === undefined) {
              sendJson(res, 404, { error: "Recommendation not found" });
              return;
            }
            sendJson(res, 200, { titleId: id, skipped: true, skippedAt });
            return;
          }
          if (!store.getRecommendation(id)) {
            sendJson(res, 404, { error: "Recommendation not found" });
            return;
          }
          store.unskipTitle(id);
          sendJson(res, 200, { titleId: id, skipped: false });
        } catch (error) {
          if (error instanceof BadRequestError) {
            sendJson(res, 400, { error: error.message });
          } else {
            sendJson(res, 500, { error: "Internal server error" });
            console.error(
              `[recs] request failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        return;
      }
      if (method !== "GET") {
        res.setHeader("allow", "GET");
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      try {
        if (pathname === "/api/recommendations") {
          const query = parseRecommendationsQuery(url.searchParams);
          sendJson(res, 200, store.queryRecommendations(query));
          return;
        }
        if (pathname === "/api/skipped") {
          const items = store.listSkippedRecommendations();
          sendJson(res, 200, { total: items.length, items });
          return;
        }
        if (pathname === "/api/profile") {
          sendJson(res, 200, store.getProfile());
          return;
        }
        if (pathname === "/api/meta") {
          sendJson(res, 200, store.getMetaData());
          return;
        }
        if (pathname === "/api/health") {
          sendJson(res, 200, { ok: true });
          return;
        }
        if (pathname.startsWith("/api/titles/")) {
          const rawId = pathname.slice("/api/titles/".length);
          if (rawId === "" || rawId.includes("/")) {
            sendJson(res, 404, { error: "Not found" });
            return;
          }
          let id: string;
          try {
            id = decodeURIComponent(rawId);
          } catch {
            throw new BadRequestError("Invalid title id");
          }
          if (id.length > 300) {
            throw new BadRequestError("Invalid title id");
          }
          const detail = store.getTitleDetail(id);
          if (!detail) {
            sendJson(res, 404, { error: "Title not found" });
            return;
          }
          sendJson(res, 200, detail);
          return;
        }
        sendJson(res, 404, { error: "Not found" });
      } catch (error) {
        if (error instanceof BadRequestError) {
          sendJson(res, 400, { error: error.message });
          return;
        }
        sendJson(res, 500, { error: "Internal server error" });
        console.error(
          `[recs] request failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }

    if (method !== "GET") {
      res.setHeader("allow", "GET");
      sendText(res, 405, "Method not allowed");
      return;
    }
    const asset = readStaticFile(webDir, pathname);
    if (!asset) {
      sendText(res, 404, "Not found");
      return;
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "content-type": asset.contentType,
      "cache-control": "no-cache",
      "content-length": asset.body.length,
    });
    res.end(asset.body);
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: "Internal server error" });
      } else {
        res.destroy();
      }
      console.error(
        `[recs] request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EADDRINUSE") {
        reject(
          new Error(
            `Port ${requestedPort} is already in use; try --port <other>`,
          ),
        );
        return;
      }
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, "127.0.0.1");
  });

  const address = server.address() as AddressInfo | null;
  const port =
    address && typeof address === "object" ? address.port : requestedPort;
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeIdleConnections?.();
      }),
  };
}
