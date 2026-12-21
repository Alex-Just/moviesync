import { parseCsv } from "../csv.ts";
import { SiteError } from "../errors.ts";
import { normalizeMovielensStars } from "../scales.ts";
import { collapseIdenticalRows, makeSnapshot } from "../snapshot.ts";
import type { RatedRow, SiteSnapshot, UnresolvedItem } from "../types.ts";

const REQUIRED_COLUMNS = ["movie_id", "imdb_id", "tmdb_id", "rating", "title"];

export interface MovielensSearchMatch {
  movieId: string;
  imdbId?: string;
  tmdbId?: string;
  title?: string;
  originalTitle?: string;
  year?: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function normalizeMovielensImdbId(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const digits = String(value).trim().replace(/^tt/i, "");
  return /^\d{5,}$/.test(digits) ? `tt${digits}` : undefined;
}

function normalizeTmdbId(value: unknown): string | undefined {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string") return undefined;
  const digits = text.trim();
  return /^\d+$/.test(digits) && digits !== "0" ? digits : undefined;
}

function splitTitleYear(raw: string): { title: string; year?: number } {
  const text = raw.trim();
  const match = text.match(/^(.*?)\s*\((\d{4})\)\s*$/);
  if (!match) return { title: text };
  return { title: match[1]!.trim(), year: Number(match[2]) };
}

function parseYear(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 1800) {
    return value;
  }
  if (typeof value === "string") {
    const match = /^(\d{4})/.exec(value.trim());
    if (match) {
      const year = Number(match[1]);
      return year > 1800 ? year : undefined;
    }
  }
  return undefined;
}

export function parseMovielensRatingsCsv(text: string): SiteSnapshot {
  const table = parseCsv(text);
  if (table.length === 0) {
    throw new SiteError("schema", "MovieLens export is empty");
  }
  const header = table[0]!.map((name) => name.trim());
  const missing = REQUIRED_COLUMNS.filter((name) => !header.includes(name));
  if (missing.length > 0) {
    throw new SiteError(
      "schema",
      `MovieLens export header changed; missing columns: ${missing.join(", ")}`,
    );
  }
  const col = (name: string) => header.indexOf(name);
  const rows: RatedRow[] = [];
  const unresolved: UnresolvedItem[] = [];

  for (const record of table.slice(1)) {
    if (record.every((cell) => cell.trim() === "")) continue;
    const movieId = (record[col("movie_id")] ?? "").trim();
    if (!/^\d+$/.test(movieId)) {
      throw new SiteError(
        "schema",
        `MovieLens export has an invalid movie_id "${movieId}"`,
      );
    }
    const rawRating = (record[col("rating")] ?? "").trim();
    const stars = Number(rawRating);
    let normalized: number;
    try {
      normalized = normalizeMovielensStars(stars);
    } catch {
      throw new SiteError(
        "schema",
        `MovieLens export row ${movieId} has an invalid rating "${rawRating}"`,
      );
    }
    const rawTitle = (record[col("title")] ?? "").trim();
    const { title: parsedTitle, year } = splitTitleYear(rawTitle);
    const title = parsedTitle || `MovieLens ${movieId}`;
    const imdbId = normalizeMovielensImdbId(record[col("imdb_id")] ?? "");
    const row: RatedRow = {
      site: "movielens",
      nativeKey: movieId,
      rawValue: stars,
      normalized,
      kind: "film",
      title,
      year,
      siteRef: {
        movieId,
        url: `https://movielens.org/movies/${encodeURIComponent(movieId)}`,
      },
    };
    if (imdbId) row.imdbId = imdbId;
    rows.push(row);
    if (!imdbId) {
      unresolved.push({
        site: "movielens",
        title,
        year,
        nativeKey: movieId,
        reason: "missing IMDb ID in MovieLens export",
      });
    }
  }

  return makeSnapshot("movielens", collapseIdenticalRows(rows), { unresolved });
}

export function extractMovielensPrediction(json: unknown): number | undefined {
  const root = asRecord(json);
  const data = asRecord(root?.data);
  const details = asRecord(data?.movieDetails);
  const user = asRecord(details?.movieUserData);
  const prediction = user?.prediction;
  return typeof prediction === "number" && Number.isFinite(prediction)
    ? prediction
    : undefined;
}

export function extractMovielensUsername(json: unknown): string | undefined {
  const root = asRecord(json);
  const data = asRecord(root?.data);
  const account = asRecord(data?.account);
  const userName = account?.userName;
  return typeof userName === "string" && userName.trim() !== ""
    ? userName.trim()
    : undefined;
}

export function parseMovielensExplore(json: unknown): MovielensSearchMatch[] {
  const root = asRecord(json);
  const data = asRecord(root?.data);
  const searchResults = data?.searchResults;
  if (!Array.isArray(searchResults)) {
    throw new SiteError(
      "schema",
      "MovieLens search response is missing data.searchResults",
    );
  }
  const out: MovielensSearchMatch[] = [];
  for (const raw of searchResults) {
    const item = asRecord(raw);
    const movie = asRecord(item?.movie);
    if (!movie) {
      throw new SiteError(
        "schema",
        "MovieLens search result is missing its movie details",
      );
    }
    const idRaw = movie.movieId;
    const movieId =
      typeof idRaw === "number" && Number.isInteger(idRaw) && idRaw > 0
        ? String(idRaw)
        : typeof idRaw === "string" && /^\d+$/.test(idRaw) && idRaw !== "0"
          ? idRaw
          : undefined;
    if (!movieId) {
      throw new SiteError(
        "schema",
        "MovieLens search result has no valid movieId",
      );
    }
    const match: MovielensSearchMatch = { movieId };
    const imdbId = normalizeMovielensImdbId(movie.imdbMovieId);
    if (imdbId) match.imdbId = imdbId;
    const tmdbId = normalizeTmdbId(movie.tmdbMovieId);
    if (tmdbId) match.tmdbId = tmdbId;
    if (typeof movie.title === "string" && movie.title.trim() !== "") {
      match.title = movie.title.trim();
    }
    if (
      typeof movie.originalTitle === "string" &&
      movie.originalTitle.trim() !== ""
    ) {
      match.originalTitle = movie.originalTitle.trim();
    }
    const year = parseYear(movie.releaseYear ?? movie.releaseDate);
    if (year !== undefined) match.year = year;
    out.push(match);
  }
  return out;
}
