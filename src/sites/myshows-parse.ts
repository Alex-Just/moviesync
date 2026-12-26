import { SiteError } from "../errors.ts";

export interface MyshowsShowStatus {
  showId: string;
  rating: number;
}

export interface MyshowsMovieStatus {
  movieId: string;
  rating: number;
}

export interface MyshowsShowDetail {
  showId: string;
  imdbId?: string;
  title?: string;
  originalTitle?: string;
  year?: number;
}

export interface MyshowsMovieDetail {
  movieId: string;
  imdbId?: string;
  title?: string;
  originalTitle?: string;
  year?: number;
}

export interface MyshowsMovieSearchResult {
  movieId: string;
  title?: string;
  originalTitle?: string;
  year?: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function normalizeMyshowsImdbId(value: unknown): string | undefined {
  let digits: string | undefined;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    digits = String(value);
  } else if (typeof value === "string") {
    const match = /^(?:tt)?(\d+)$/i.exec(value.trim());
    if (match) digits = match[1];
  }
  if (!digits) return undefined;
  const stripped = digits.replace(/^0+/, "");
  if (stripped === "") return undefined;
  return `tt${stripped.padStart(7, "0")}`;
}

function parsePositiveId(value: unknown, label: string): string {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value) && value !== "0") {
    return value;
  }
  throw new SiteError("schema", `${label} has an invalid id`);
}

function parseTitleMetadata(item: Record<string, unknown>): {
  imdbId?: string;
  title?: string;
  originalTitle?: string;
  year?: number;
} {
  const imdbFromUrl =
    typeof item.imdbUrl === "string"
      ? /\/title\/(tt\d+)/i.exec(item.imdbUrl)?.[1]
      : undefined;
  const imdbId =
    normalizeMyshowsImdbId(item.imdbId) ?? normalizeMyshowsImdbId(imdbFromUrl);
  const meta: {
    imdbId?: string;
    title?: string;
    originalTitle?: string;
    year?: number;
  } = {};
  if (imdbId) meta.imdbId = imdbId;
  if (typeof item.title === "string" && item.title.trim() !== "") {
    meta.title = item.title.trim();
  }
  if (
    typeof item.titleOriginal === "string" &&
    item.titleOriginal.trim() !== ""
  ) {
    meta.originalTitle = item.titleOriginal.trim();
  }
  if (
    typeof item.year === "number" &&
    Number.isInteger(item.year) &&
    item.year > 1800
  ) {
    meta.year = item.year;
  }
  return meta;
}

function parseRatingStatuses(
  result: unknown,
  resource: string,
  label: string,
): { id: string; rating: number }[] {
  if (!Array.isArray(result)) {
    throw new SiteError("schema", `MyShows ${resource} result is not an array`);
  }
  return result.map((raw) => {
    const item = asRecord(raw);
    if (!item) {
      throw new SiteError("schema", `MyShows ${label} entry is not an object`);
    }
    const id = parsePositiveId(
      item.showId ?? item.movieId ?? item.id,
      `MyShows ${label}`,
    );
    let rating = 0;
    if (item.rating !== undefined && item.rating !== null) {
      if (
        typeof item.rating !== "number" ||
        !Number.isFinite(item.rating) ||
        item.rating < 0 ||
        item.rating > 5 ||
        !Number.isInteger(item.rating * 2)
      ) {
        throw new SiteError(
          "schema",
          `MyShows ${label} ${id} has an invalid rating ${String(item.rating)}`,
        );
      }
      rating = item.rating;
    }
    return { id, rating };
  });
}

export function parseMyshowsShowStatuses(result: unknown): MyshowsShowStatus[] {
  return parseRatingStatuses(result, "profile.ShowStatuses", "show status").map(
    ({ id, rating }) => ({ showId: id, rating }),
  );
}

export function parseMyshowsMovieStatuses(
  result: unknown,
): MyshowsMovieStatus[] {
  return parseRatingStatuses(
    result,
    "profile.MovieStatuses",
    "movie status",
  ).map(({ id, rating }) => ({ movieId: id, rating }));
}

export function parseMyshowsShowDetail(result: unknown): MyshowsShowDetail {
  const detail = asRecord(result);
  if (!detail) {
    throw new SiteError(
      "schema",
      "MyShows show details result is not an object",
    );
  }
  const showId = parsePositiveId(detail.id, "MyShows show detail");
  return { showId, ...parseTitleMetadata(detail) };
}

export function parseMyshowsMovieDetail(result: unknown): MyshowsMovieDetail {
  const detail = asRecord(result);
  if (!detail) {
    throw new SiteError(
      "schema",
      "MyShows movie details result is not an object",
    );
  }
  const movieId = parsePositiveId(detail.id, "MyShows movie detail");
  return { movieId, ...parseTitleMetadata(detail) };
}

export function parseMyshowsMovieSearch(
  result: unknown,
): MyshowsMovieSearchResult[] {
  if (!Array.isArray(result)) {
    throw new SiteError(
      "schema",
      "MyShows movies.SearchExternalMovies result is not an array",
    );
  }
  const candidates: MyshowsMovieSearchResult[] = [];
  for (const raw of result) {
    const item = asRecord(raw);
    if (!item) {
      throw new SiteError(
        "schema",
        "MyShows movie search entry is not an object",
      );
    }
    // TMDB-only results not yet mapped to a MyShows movie carry id 0 and
    // cannot be inspected via movies.GetById, so skip them.
    if (item.id === 0 || item.id === "0") continue;
    const movieId = parsePositiveId(item.id, "MyShows movie search");
    const candidate: MyshowsMovieSearchResult = { movieId };
    if (typeof item.title === "string" && item.title.trim() !== "") {
      candidate.title = item.title.trim();
    }
    if (
      typeof item.titleOriginal === "string" &&
      item.titleOriginal.trim() !== ""
    ) {
      candidate.originalTitle = item.titleOriginal.trim();
    }
    if (
      typeof item.year === "number" &&
      Number.isInteger(item.year) &&
      item.year > 1800
    ) {
      candidate.year = item.year;
    }
    candidates.push(candidate);
  }
  return candidates;
}

export function extractMyshowsLogin(result: unknown): string | undefined {
  const profile = asRecord(result);
  const user = asRecord(profile?.user);
  const login = user?.login ?? profile?.login;
  return typeof login === "string" && login.trim() !== ""
    ? login.trim()
    : undefined;
}
