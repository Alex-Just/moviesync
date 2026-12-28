import { justwatchSearchUrl } from "./links.ts";
import { optionalNumber, parseJson } from "./query.ts";
import {
  REC_SITE_BITS,
  REC_SITES,
  type RecommendationRecord,
  type RecSignals,
  type RecSite,
  type RecTitleMeta,
} from "./types.ts";

export function signalKey(site: RecSite): keyof RecSignals {
  switch (site) {
    case "movielens":
      return "ml";
    case "criticker":
      return "cr";
    case "kinopoisk":
      return "kp";
    case "imdb":
      return "imdb";
    case "myshows":
      return "ms";
    case "letterboxd":
      return "lb";
  }
}

export function siteMaskForSignals(signals: RecSignals): number {
  let mask = 0;
  for (const site of REC_SITES) {
    if (signals[signalKey(site)] != null) mask |= REC_SITE_BITS[site];
  }
  return mask;
}

export function rowToTitleMeta(row: Record<string, unknown>): RecTitleMeta {
  const meta: RecTitleMeta = {
    id: String(row.id),
    title: String(row.title),
    kind: row.kind === "tv" ? "tv" : "film",
    genres: parseJson<string[]>(row.genres, []),
    plot: row.plot != null ? String(row.plot) : "",
  };
  if (row.original_title != null)
    meta.originalTitle = String(row.original_title);
  const year = optionalNumber(row.year);
  if (year !== undefined) meta.year = year;
  if (row.imdb_id != null) meta.imdbId = String(row.imdb_id);
  if (row.poster_url != null) meta.posterUrl = String(row.poster_url);
  const runtime = optionalNumber(row.runtime);
  if (runtime !== undefined) meta.runtime = runtime;
  meta.justwatchUrl = justwatchSearchUrl(meta.title, meta.year);
  return meta;
}

export function rowToRecommendation(
  row: Record<string, unknown>,
): RecommendationRecord {
  const meta: RecTitleMeta = {
    id: String(row.title_id),
    title: String(row.title),
    kind: row.kind === "tv" ? "tv" : "film",
    genres: parseJson<string[]>(row.genres, []),
    plot: row.plot != null ? String(row.plot) : "",
  };
  if (row.original_title != null)
    meta.originalTitle = String(row.original_title);
  const year = optionalNumber(row.year);
  if (year !== undefined) meta.year = year;
  if (row.imdb_id != null) meta.imdbId = String(row.imdb_id);
  if (row.poster_url != null) meta.posterUrl = String(row.poster_url);
  const runtime = optionalNumber(row.runtime);
  if (runtime !== undefined) meta.runtime = runtime;
  meta.justwatchUrl = justwatchSearchUrl(meta.title, meta.year);
  const parsedSignals = parseJson<unknown>(row.signals, {});
  const signals: RecSignals =
    typeof parsedSignals === "object" &&
    parsedSignals !== null &&
    !Array.isArray(parsedSignals)
      ? (parsedSignals as RecSignals)
      : {};
  const rawCountries: unknown = signals.kp?.countries;
  const countries = (Array.isArray(rawCountries) ? rawCountries : []).filter(
    (country): country is string =>
      typeof country === "string" && country.trim() !== "",
  );
  if (countries.length > 0) meta.countries = [...new Set(countries)];
  const baseSourceCount = [
    signals.ml,
    signals.cr,
    signals.kp,
    signals.imdb,
    signals.ms,
  ].filter((signal) => signal != null).length;
  const record: RecommendationRecord = {
    title: meta,
    signals,
    rankScore: Number(row.rank_score),
    score: Number(row.score),
    baseScore: Number(row.base_score),
    sourceCount: Number(row.source_count),
    baseSourceCount,
    updatedAt: String(row.updated_at),
  };
  const quality = optionalNumber(row.quality);
  if (quality !== undefined) record.quality = quality;
  return record;
}
