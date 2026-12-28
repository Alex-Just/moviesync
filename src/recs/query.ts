import {
  REC_SITE_BITS,
  REC_SITES,
  type RecSort,
  type RecommendationsQuery,
} from "./types.ts";

export type SqlValue = string | number | null;

export const RECOMMENDATION_SORTS: readonly RecSort[] = [
  "score",
  "year_desc",
  "year_asc",
  "title",
  "community",
  "sources",
];

export const RECOMMENDATION_SELECT_COLUMNS =
  "r.*, t.title, t.original_title, t.year, t.kind, t.imdb_id, t.genres, t.plot, t.poster_url, t.runtime";

const SORTS: Record<RecSort, string> = {
  score:
    "r.rank_score DESC, r.score DESC, COALESCE(r.quality, 0) DESC, t.title COLLATE NOCASE ASC, t.id ASC",
  year_desc:
    "t.year IS NULL ASC, t.year DESC, r.rank_score DESC, t.title COLLATE NOCASE ASC, t.id ASC",
  year_asc:
    "t.year IS NULL ASC, t.year ASC, r.rank_score DESC, t.title COLLATE NOCASE ASC, t.id ASC",
  title: "t.title COLLATE NOCASE ASC, r.rank_score DESC, t.id ASC",
  community:
    "r.quality IS NULL ASC, r.quality DESC, r.rank_score DESC, t.title COLLATE NOCASE ASC, t.id ASC",
  sources:
    "r.source_count DESC, r.rank_score DESC, t.title COLLATE NOCASE ASC, t.id ASC",
};

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function normGenre(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function genresText(genres: string[]): string {
  const tokens = [
    ...new Set(genres.map(normGenre).filter((genre) => genre !== "")),
  ];
  return tokens.length > 0 ? `|${tokens.join("|")}|` : "";
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function optionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  return undefined;
}

export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

export interface RecommendationFilter {
  where: string[];
  params: SqlValue[];
  orderBy: string;
  limit: number;
  offset: number;
}

/**
 * Build the shared recommendation filter/sort SQL using aliases `r`
 * (recommendations) and `t` (titles). Callers add their own scope, such as
 * skip exclusion or account/upload ownership.
 */
export function buildRecommendationFilter(
  query: RecommendationsQuery = {},
): RecommendationFilter {
  const limit = clampInt(query.limit ?? 50, 1, 100);
  const offset = clampInt(query.offset ?? 0, 0, Number.MAX_SAFE_INTEGER);
  const where: string[] = [];
  const params: SqlValue[] = [];

  if (query.q && query.q.trim() !== "") {
    const pattern = `%${escapeLike(query.q.trim())}%`;
    where.push(
      "(t.title LIKE ? ESCAPE '\\' COLLATE NOCASE OR COALESCE(t.original_title, '') LIKE ? ESCAPE '\\' COLLATE NOCASE)",
    );
    params.push(pattern, pattern);
  }
  if (query.kind === "film" || query.kind === "tv") {
    where.push("t.kind = ?");
    params.push(query.kind);
  }
  if (query.after !== undefined && Number.isFinite(query.after)) {
    where.push("t.year IS NOT NULL AND t.year > ?");
    params.push(Math.trunc(query.after));
  }
  if (query.before !== undefined && Number.isFinite(query.before)) {
    where.push("t.year IS NOT NULL AND t.year < ?");
    params.push(Math.trunc(query.before));
  }
  if (query.year !== undefined && Number.isFinite(query.year)) {
    where.push("t.year = ?");
    params.push(Math.trunc(query.year));
  }
  if (query.yearFrom !== undefined && Number.isFinite(query.yearFrom)) {
    where.push("t.year IS NOT NULL AND t.year >= ?");
    params.push(Math.trunc(query.yearFrom));
  }
  if (query.yearTo !== undefined && Number.isFinite(query.yearTo)) {
    where.push("t.year IS NOT NULL AND t.year <= ?");
    params.push(Math.trunc(query.yearTo));
  }
  if (query.decade !== undefined && Number.isFinite(query.decade)) {
    const start = Math.floor(query.decade / 10) * 10;
    where.push("t.year IS NOT NULL AND t.year >= ? AND t.year <= ?");
    params.push(start, start + 9);
  }
  const includeGenres: string[] = [];
  const addGenre = (value: string | undefined): void => {
    if (!value) return;
    const token = normGenre(value);
    if (token !== "" && !includeGenres.includes(token))
      includeGenres.push(token);
  };
  addGenre(query.genre);
  for (const value of query.genres ?? []) addGenre(value);
  if (includeGenres.length > 0) {
    if (query.genreMode === "all") {
      for (const token of includeGenres) {
        where.push("r.genres_text LIKE ? ESCAPE '\\'");
        params.push(`%|${escapeLike(token)}|%`);
      }
    } else {
      where.push(
        `(${includeGenres.map(() => "r.genres_text LIKE ? ESCAPE '\\'").join(" OR ")})`,
      );
      for (const token of includeGenres) {
        params.push(`%|${escapeLike(token)}|%`);
      }
    }
  }
  const excludeGenres = [
    ...new Set(
      (query.excludeGenres ?? [])
        .map(normGenre)
        .filter((token) => token !== ""),
    ),
  ];
  for (const token of excludeGenres) {
    where.push("r.genres_text NOT LIKE ? ESCAPE '\\'");
    params.push(`%|${escapeLike(token)}|%`);
  }
  const uniqueCountries = (values: string[] | undefined): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of values ?? []) {
      const country = raw.trim();
      if (country === "") continue;
      const key = country.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(country);
    }
    return out;
  };
  const countries = uniqueCountries(query.countries);
  if (countries.length > 0) {
    where.push(
      `EXISTS (SELECT 1 FROM json_each(r.signals, '$.kp.countries') WHERE json_each.value COLLATE NOCASE IN (${countries.map(() => "?").join(", ")}))`,
    );
    params.push(...countries);
  }
  const excludeCountries = uniqueCountries(query.excludeCountries);
  for (const country of excludeCountries) {
    where.push(
      "NOT EXISTS (SELECT 1 FROM json_each(r.signals, '$.kp.countries') WHERE json_each.value COLLATE NOCASE = ?)",
    );
    params.push(country);
  }
  const addSignalRange = (
    path: string,
    min: number | undefined,
    max: number | undefined,
  ): void => {
    const expr = `json_extract(r.signals, '${path}')`;
    if (min !== undefined && Number.isFinite(min)) {
      where.push(`${expr} >= ?`);
      params.push(min);
    }
    if (max !== undefined && Number.isFinite(max)) {
      where.push(`${expr} <= ?`);
      params.push(max);
    }
  };
  addSignalRange("$.imdb.rating", query.minImdbRating, query.maxImdbRating);
  addSignalRange("$.kp.rating", query.minKpRating, query.maxKpRating);
  addSignalRange("$.cr.psi", query.minCritickerPsi, query.maxCritickerPsi);
  addSignalRange("$.ml.avg", query.minMlAvg, query.maxMlAvg);
  addSignalRange("$.ms.percent", query.minMsPercent, query.maxMsPercent);
  if (query.minQuality !== undefined && Number.isFinite(query.minQuality)) {
    where.push("r.quality IS NOT NULL AND r.quality >= ?");
    params.push(query.minQuality);
  }
  if (query.maxQuality !== undefined && Number.isFinite(query.maxQuality)) {
    where.push("r.quality IS NOT NULL AND r.quality <= ?");
    params.push(query.maxQuality);
  }
  if (query.minVotes !== undefined && Number.isFinite(query.minVotes)) {
    const votes = Math.trunc(query.minVotes);
    switch (query.votesSource ?? "any") {
      case "imdb":
        where.push("json_extract(r.signals, '$.imdb.votes') >= ?");
        params.push(votes);
        break;
      case "movielens":
        where.push("json_extract(r.signals, '$.ml.numRatings') >= ?");
        params.push(votes);
        break;
      case "myshows":
        where.push("json_extract(r.signals, '$.ms.voted') >= ?");
        params.push(votes);
        break;
      default:
        where.push(
          "MAX(COALESCE(json_extract(r.signals, '$.imdb.votes'), 0), COALESCE(json_extract(r.signals, '$.ml.numRatings'), 0), COALESCE(json_extract(r.signals, '$.ms.voted'), 0)) >= ?",
        );
        params.push(votes);
    }
  }
  if (query.minScore !== undefined && Number.isFinite(query.minScore)) {
    where.push("r.score >= ?");
    params.push(query.minScore);
  }
  if (query.maxScore !== undefined && Number.isFinite(query.maxScore)) {
    where.push("r.score <= ?");
    params.push(query.maxScore);
  }
  if (
    query.minSources !== undefined &&
    Number.isFinite(query.minSources) &&
    query.minSources > 0
  ) {
    where.push("r.source_count >= ?");
    params.push(Math.trunc(query.minSources));
  }
  const requestedSources = (query.sources ?? []).filter((site) =>
    REC_SITES.includes(site),
  );
  if (requestedSources.length > 0) {
    let mask = 0;
    for (const site of requestedSources) mask |= REC_SITE_BITS[site];
    if (query.sourceMode === "all") {
      where.push("(r.site_mask & ?) = ?");
      params.push(mask, mask);
    } else {
      where.push("(r.site_mask & ?) != 0");
      params.push(mask);
    }
  }

  const sort: RecSort =
    query.sort && query.sort in SORTS ? query.sort : "score";
  return {
    where,
    params,
    orderBy: SORTS[sort]!,
    limit,
    offset,
  };
}
