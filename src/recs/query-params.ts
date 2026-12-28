import { RECOMMENDATION_SORTS } from "./query.ts";
import {
  REC_SITES,
  type RecKind,
  type RecSite,
  type RecSort,
  type RecommendationsQuery,
  type VotesSource,
} from "./types.ts";

export class BadRequestError extends Error {}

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
    if (!RECOMMENDATION_SORTS.includes(sort as RecSort)) {
      throw new BadRequestError(
        `sort must be one of: ${RECOMMENDATION_SORTS.join(", ")}`,
      );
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
