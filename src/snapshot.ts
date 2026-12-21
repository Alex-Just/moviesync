import type { RatedRow, Site, SiteSnapshot, UnresolvedItem } from "./types.ts";

export function makeSnapshot(
  site: Site,
  rows: RatedRow[],
  opts: { ignoredUnrated?: number; unresolved?: UnresolvedItem[] } = {},
): SiteSnapshot {
  const nativeKeys = new Set<string>();
  const filmsByImdb = new Map<string, RatedRow[]>();
  const tvByImdb = new Map<string, RatedRow[]>();
  let excludedTv = 0;

  for (const row of rows) {
    nativeKeys.add(row.nativeKey);
    if (row.kind === "tv") {
      excludedTv += 1;
      if (row.imdbId) {
        const list = tvByImdb.get(row.imdbId);
        if (list) list.push(row);
        else tvByImdb.set(row.imdbId, [row]);
      }
      continue;
    }
    if (row.kind === "film" && row.imdbId) {
      const list = filmsByImdb.get(row.imdbId);
      if (list) list.push(row);
      else filmsByImdb.set(row.imdbId, [row]);
    }
  }

  return {
    site,
    ratedRows: [...rows],
    nativeKeys,
    filmsByImdb,
    tvByImdb,
    ignoredUnrated: opts.ignoredUnrated ?? 0,
    excludedTv,
    unresolved: [...(opts.unresolved ?? [])],
  };
}

/**
 * Collapse rows for the same native key and normalized value. Rows for one
 * native key with different values are preserved so the planner can withhold
 * the conflicting site instead of silently choosing one.
 */
export function collapseIdenticalRows(rows: RatedRow[]): RatedRow[] {
  const seen = new Map<string, Set<number>>();
  const out: RatedRow[] = [];
  for (const row of rows) {
    let values = seen.get(row.nativeKey);
    if (!values) {
      values = new Set();
      seen.set(row.nativeKey, values);
    }
    if (values.has(row.normalized)) continue;
    values.add(row.normalized);
    out.push(row);
  }
  return out;
}
