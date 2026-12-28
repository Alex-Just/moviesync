import { optionalNumber, parseJson } from "./query.ts";
import {
  REC_SITE_BITS,
  REC_SITES,
  REC_SITE_LABELS,
  type RecSite,
  type SourceStatus,
} from "./types.ts";

export interface MetaRecommendationRow {
  kind: unknown;
  year: unknown;
  genres: unknown;
  countries?: unknown;
  siteMask: unknown;
}

export interface MetaDataInput {
  recommendations: MetaRecommendationRow[];
  skippedCount: number;
  totalTitles: number;
  totalRatings: number;
  lastRefreshAt: string | null;
  recommendationsUpdatedAt: string | null;
  sourceStatuses: SourceStatus[];
}

export interface RecsMeta {
  totalRecommendations: number;
  skippedCount: number;
  kinds: { film: number; tv: number };
  minYear?: number;
  maxYear?: number;
  genres: { name: string; count: number }[];
  decades: { decade: number; count: number }[];
  countries: { name: string; count: number }[];
  sources: { site: RecSite; label: string; count: number }[];
  totalTitles: number;
  totalRatings: number;
  lastRefreshAt: string | null;
  recommendationsUpdatedAt: string | null;
  sourceStatuses: SourceStatus[];
}

/**
 * Aggregate filter-option counts and static snapshot metadata for the API.
 * Rows passed here are already scoped to the visible (non-skipped) picks.
 */
export function buildMetaData(input: MetaDataInput): RecsMeta {
  const kinds = { film: 0, tv: 0 };
  const sources: Record<string, number> = {};
  for (const site of REC_SITES) sources[site] = 0;
  const genreCounts = new Map<string, number>();
  const decadeCounts = new Map<number, number>();
  const countryCounts = new Map<string, number>();
  let minYear: number | undefined;
  let maxYear: number | undefined;

  for (const row of input.recommendations) {
    const kind = row.kind === "tv" ? "tv" : "film";
    kinds[kind] += 1;
    const mask = Number(row.siteMask) || 0;
    for (const site of REC_SITES) {
      if ((mask & REC_SITE_BITS[site]) !== 0) sources[site]! += 1;
    }
    for (const genre of parseJson<string[]>(row.genres, [])) {
      if (typeof genre !== "string" || genre.trim() === "") continue;
      genreCounts.set(genre, (genreCounts.get(genre) ?? 0) + 1);
    }
    const year = optionalNumber(row.year);
    if (year !== undefined) {
      minYear = minYear === undefined ? year : Math.min(minYear, year);
      maxYear = maxYear === undefined ? year : Math.max(maxYear, year);
      const decade = Math.floor(year / 10) * 10;
      decadeCounts.set(decade, (decadeCounts.get(decade) ?? 0) + 1);
    }
    const rawCountries = Array.isArray(row.countries)
      ? row.countries
      : parseJson<unknown>(row.countries, []);
    if (Array.isArray(rawCountries)) {
      for (const country of new Set(rawCountries)) {
        if (typeof country !== "string" || country.trim() === "") continue;
        const name = country.trim();
        countryCounts.set(name, (countryCounts.get(name) ?? 0) + 1);
      }
    }
  }

  const genres = [...genreCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const decades = [...decadeCounts.entries()]
    .map(([decade, count]) => ({ decade, count }))
    .sort((a, b) => b.decade - a.decade);
  const countries = [...countryCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return {
    totalRecommendations: input.recommendations.length,
    skippedCount: input.skippedCount,
    kinds,
    minYear,
    maxYear,
    genres,
    decades,
    countries,
    sources: REC_SITES.map((site) => ({
      site,
      label: REC_SITE_LABELS[site],
      count: sources[site] ?? 0,
    })),
    totalTitles: input.totalTitles,
    totalRatings: input.totalRatings,
    lastRefreshAt: input.lastRefreshAt,
    recommendationsUpdatedAt: input.recommendationsUpdatedAt,
    sourceStatuses: input.sourceStatuses,
  };
}
