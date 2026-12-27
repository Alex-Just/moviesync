import { createHash } from "node:crypto";
import { normalizeImdbId, normalizeTitle } from "./score.ts";
import type { RatedTitleRef, RecKind } from "./types.ts";

/** Stable ID for a title that has no IMDb ID. */
export function localTitleId(
  kind: string,
  title: string,
  year?: number,
): string {
  const digest = createHash("sha1")
    .update(`${kind}|${year ?? ""}|${normalizeTitle(title)}`)
    .digest("hex")
    .slice(0, 12);
  return `local:${kind}:${year ?? "0"}:${digest}`;
}

/** Canonical stored title ID: IMDb ID when known, otherwise a local hash. */
export function titleIdFor(input: {
  imdbId?: string;
  kind: RecKind | "unknown";
  title: string;
  year?: number;
}): string {
  const imdb = normalizeImdbId(input.imdbId);
  if (imdb) return imdb;
  return localTitleId(input.kind, input.title, input.year);
}

export interface RatedTitleIndex {
  titleIds: Set<string>;
  imdbIds: Set<string>;
  titleYearKeys: Set<string>;
}

function ratedKey(title: string, year: number | undefined): string | undefined {
  const normalized = normalizeTitle(title);
  if (!normalized) return undefined;
  return `${normalized}|${year ?? ""}`;
}

export function buildRatedTitleIndex(rows: RatedTitleRef[]): RatedTitleIndex {
  const titleIds = new Set<string>();
  const imdbIds = new Set<string>();
  const titleYearKeys = new Set<string>();
  for (const row of rows) {
    if (row.titleId) titleIds.add(row.titleId);
    const imdb = normalizeImdbId(row.imdbId);
    if (imdb) imdbIds.add(imdb);
    for (const title of [row.title, row.originalTitle]) {
      if (!title) continue;
      const key = ratedKey(title, row.year);
      if (key) titleYearKeys.add(key);
    }
  }
  return { titleIds, imdbIds, titleYearKeys };
}

export function isRatedCandidate(
  index: RatedTitleIndex,
  candidate: {
    titleId: string;
    imdbId?: string;
    aliases: string[];
    year?: number;
  },
): boolean {
  if (index.titleIds.has(candidate.titleId)) return true;
  const imdb = normalizeImdbId(candidate.imdbId);
  if (imdb && index.imdbIds.has(imdb)) return true;
  for (const alias of candidate.aliases) {
    const key = ratedKey(alias, candidate.year);
    if (key && index.titleYearKeys.has(key)) return true;
  }
  return false;
}

/**
 * Pick the best search query for a candidate. Prefers a title that
 * survives normalization (Latin alphanumerics) and is not a year-only string.
 */
export function lookupQueryFor(
  titles: (string | undefined)[],
): string | undefined {
  const seen = new Set<string>();
  const usable: { raw: string; normalized: string; latin: boolean }[] = [];
  for (const value of titles) {
    const raw = value?.trim();
    if (!raw) continue;
    const normalized = normalizeTitle(raw);
    if (!normalized) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    usable.push({ raw, normalized, latin: /[a-z]/.test(normalized) });
  }
  return (usable.find((entry) => entry.latin) ?? usable[0])?.raw;
}

/** Adjust a normalized title map key for year-aware alias lookup. */
export function aliasKeys(
  titles: (string | undefined)[],
  year: number | undefined,
): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const title of titles) {
    const normalized = normalizeTitle(title);
    if (!normalized) continue;
    const key = `${normalized}|${year ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}
