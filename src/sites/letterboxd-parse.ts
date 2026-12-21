import { SiteError } from "../errors.ts";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
};

export function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (match, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      const named = NAMED_ENTITIES[entity.toLowerCase()];
      return named ?? match;
    },
  );
}

export interface LetterboxdListingRow {
  filmId: string;
  slug: string;
  lid?: string;
  name: string;
  normalized: number | null;
}

export interface LetterboxdListingPage {
  rows: LetterboxdListingRow[];
  hasPagination: boolean;
  lastPage: number;
}

function extractClassTokens(block: string): string[] {
  const tokens: string[] = [];
  const attrRe = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  for (const match of block.matchAll(attrRe)) {
    const value = match[1] ?? match[2] ?? match[3] ?? "";
    for (const token of value.split(/\s+/)) {
      if (token) tokens.push(token);
    }
  }
  return tokens;
}

function attrValue(block: string, name: string): string | undefined {
  const pattern = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\x60]+))`,
    "i",
  );
  const match = block.match(pattern);
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

function parseRatingFromBlock(block: string): number | null {
  let ratingMarkup = false;
  let malformed = false;
  const ratedValues = new Set<number>();

  for (const token of extractClassTokens(block)) {
    if (/^rating$/i.test(token)) {
      ratingMarkup = true;
      continue;
    }
    if (/^rated-/i.test(token)) {
      ratingMarkup = true;
      const match = token.match(/^rated-(\d+)$/i);
      if (!match) {
        malformed = true;
        continue;
      }
      const value = Number(match[1]);
      if (!Number.isInteger(value) || value < 1 || value > 10) {
        malformed = true;
        continue;
      }
      ratedValues.add(value);
    }
  }

  if (malformed)
    throw new SiteError(
      "schema",
      "Letterboxd grid item has malformed rating markup",
    );
  if (!ratingMarkup) return null;
  if (ratedValues.size === 0) {
    throw new SiteError(
      "schema",
      "Letterboxd grid item has rating markup without a valid rated-N class",
    );
  }
  if (ratedValues.size > 1) {
    throw new SiteError(
      "schema",
      "Letterboxd grid item has conflicting rated classes",
    );
  }
  return [...ratedValues][0]!;
}

export function parseLetterboxdListingHtml(
  html: string,
): LetterboxdListingPage {
  const byKey = new Map<string, LetterboxdListingRow>();
  const itemRe =
    /<li[^>]*class="[^"]*\bgriditem\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  for (const match of html.matchAll(itemRe)) {
    const block = match[1]!;
    const slugRaw = attrValue(block, "data-item-slug");
    const nameRaw = attrValue(block, "data-item-name");
    const identRaw = attrValue(block, "data-postered-identifier");
    if (
      slugRaw === undefined ||
      nameRaw === undefined ||
      identRaw === undefined
    ) {
      throw new SiteError(
        "schema",
        "Letterboxd grid item is missing slug, name or poster identifier",
      );
    }
    const slug = decodeHtmlEntities(slugRaw).trim();
    const name = decodeHtmlEntities(nameRaw).trim();
    if (!slug || !name)
      throw new SiteError(
        "schema",
        "Letterboxd grid item has an empty slug or name",
      );

    let identifier: unknown;
    try {
      identifier = JSON.parse(decodeHtmlEntities(identRaw));
    } catch {
      throw new SiteError(
        "schema",
        "Letterboxd poster identifier is not valid JSON",
      );
    }
    const uid = (identifier as { uid?: unknown })?.uid;
    const filmMatch =
      typeof uid === "string" ? uid.match(/^film:(\d+)$/) : null;
    if (!filmMatch)
      throw new SiteError(
        "schema",
        "Letterboxd poster identifier is missing a film id",
      );
    const filmId = filmMatch[1]!;
    const lidRaw = (identifier as { lid?: unknown }).lid;
    const lid =
      typeof lidRaw === "string" && lidRaw !== "" ? lidRaw : undefined;

    const normalized = parseRatingFromBlock(block);
    const key = `${filmId}|${normalized === null ? "none" : normalized}`;
    if (!byKey.has(key)) {
      const row: LetterboxdListingRow = { filmId, slug, name, normalized };
      if (lid !== undefined) row.lid = lid;
      byKey.set(key, row);
    }
  }

  let lastPage = 1;
  let hasPagination = false;
  const hrefRe = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  for (const match of html.matchAll(hrefRe)) {
    const href = match[1] ?? match[2] ?? match[3] ?? "";
    const pageMatch = href.match(/\/films\/(?:[^"'?#\s]*\/)?page\/(\d+)\/?/i);
    if (!pageMatch) continue;
    const pageNo = Number(pageMatch[1]);
    if (!Number.isInteger(pageNo) || pageNo < 1) continue;
    hasPagination = true;
    if (pageNo > lastPage) lastPage = pageNo;
  }

  return { rows: [...byKey.values()], lastPage, hasPagination };
}

export type LetterboxdPageFetcher = (
  pageNo: number,
) => Promise<LetterboxdListingPage | null>;

export async function collectLetterboxdListing(
  fetchPage: LetterboxdPageFetcher,
): Promise<LetterboxdListingRow[]> {
  const first = await fetchPage(1);
  if (!first || first.rows.length === 0)
    throw new SiteError("schema", "Letterboxd listing returned no films");

  const allRows: LetterboxdListingRow[] = [];
  const seenFilmIds = new Set<string>();
  for (const row of first.rows) {
    allRows.push(row);
    seenFilmIds.add(row.filmId);
  }

  const addPage = (pageNo: number, page: LetterboxdListingPage): void => {
    if (page.rows.length === 0)
      throw new SiteError("schema", `Letterboxd page ${pageNo} had no films`);
    const hasNewFilm = page.rows.some((row) => !seenFilmIds.has(row.filmId));
    if (!hasNewFilm) {
      throw new SiteError(
        "schema",
        `Letterboxd page ${pageNo} repeated earlier films; read incomplete`,
      );
    }
    for (const row of page.rows) {
      allRows.push(row);
      seenFilmIds.add(row.filmId);
    }
  };

  if (first.hasPagination) {
    const last = first.lastPage;
    if (!Number.isInteger(last) || last < 1 || last > 10000) {
      throw new SiteError(
        "schema",
        `Letterboxd pagination last page is invalid (${last})`,
      );
    }
    for (let pageNo = 2; pageNo <= last; pageNo += 1) {
      const page = await fetchPage(pageNo);
      if (!page)
        throw new SiteError(
          "schema",
          `Letterboxd page ${pageNo}/${last} was not found`,
        );
      if (page.hasPagination && page.lastPage > last) {
        throw new SiteError(
          "schema",
          `Letterboxd pagination changed (${last} to ${page.lastPage})`,
        );
      }
      addPage(pageNo, page);
    }
    return allRows;
  }

  // No pagination metadata on page 1: probe forward until a 404/empty page ends
  // the listing, or a later page reveals explicit pagination.
  for (let pageNo = 2; pageNo <= 1000; pageNo += 1) {
    const page = await fetchPage(pageNo);
    if (page === null || page.rows.length === 0) return allRows;
    addPage(pageNo, page);
    if (page.hasPagination) {
      const last = page.lastPage;
      if (!Number.isInteger(last) || last < pageNo || last > 10000) {
        throw new SiteError(
          "schema",
          `Letterboxd pagination is inconsistent at page ${pageNo} (last page ${last})`,
        );
      }
      for (let nextNo = pageNo + 1; nextNo <= last; nextNo += 1) {
        const next = await fetchPage(nextNo);
        if (!next)
          throw new SiteError(
            "schema",
            `Letterboxd page ${nextNo}/${last} was not found`,
          );
        if (next.hasPagination && next.lastPage > last) {
          throw new SiteError(
            "schema",
            `Letterboxd pagination changed (${last} to ${next.lastPage})`,
          );
        }
        addPage(nextNo, next);
      }
      return allRows;
    }
  }
  throw new SiteError(
    "schema",
    "Letterboxd pagination did not terminate within 1000 pages",
  );
}

export function parseLetterboxdFilmPage(html: string): {
  imdbId?: string;
  tmdbId?: string;
} {
  const result: { imdbId?: string; tmdbId?: string } = {};
  const imdb = html.match(/imdb\.com\/title\/(tt\d+)/i)?.[1];
  if (imdb) result.imdbId = imdb.toLowerCase();
  const tmdb = html.match(/data-tmdb-id\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+))/i);
  const tmdbId = tmdb ? (tmdb[1] ?? tmdb[2] ?? tmdb[3]) : undefined;
  if (tmdbId) result.tmdbId = tmdbId;
  return result;
}

export interface LetterboxdAutocompleteRow {
  filmId: string;
  slug: string;
  lid?: string;
  name: string;
  year?: number;
}

export function parseLetterboxdAutocomplete(
  json: unknown,
): LetterboxdAutocompleteRow[] {
  const data = (json as { data?: unknown })?.data;
  if (!json || typeof json !== "object" || !Array.isArray(data)) {
    throw new SiteError(
      "schema",
      "Letterboxd autocomplete response is missing data[]",
    );
  }
  const out: LetterboxdAutocompleteRow[] = [];
  for (const entry of data) {
    // Real autocomplete payloads can include unrelated entries with a null
    // slug (for example unmapped/imported titles). Skip those candidates; the
    // exact IMDb match is still verified on a real film page before writing.
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const id = item.id;
    const slug = item.slug;
    const name = item.name;
    if (
      typeof id !== "number" ||
      !Number.isInteger(id) ||
      id <= 0 ||
      typeof slug !== "string" ||
      slug === "" ||
      typeof name !== "string" ||
      name === ""
    ) {
      continue;
    }
    const row: LetterboxdAutocompleteRow = { filmId: String(id), slug, name };
    if (typeof item.lid === "string" && item.lid !== "") row.lid = item.lid;
    if (
      typeof item.releaseYear === "number" &&
      Number.isInteger(item.releaseYear)
    )
      row.year = item.releaseYear;
    out.push(row);
  }
  return out;
}
