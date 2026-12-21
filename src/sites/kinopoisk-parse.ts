import { SiteError } from "../errors.ts";
import { normalizeTenPoint } from "../scales.ts";
import type {
  FilmKind,
  FilmQuery,
  RatedRow,
  UnresolvedItem,
} from "../types.ts";
import type { KinopoiskCandidate } from "../wikidata.ts";

export interface KpReaction {
  __typename?: string;
  value?: number;
  watched?: boolean;
}

export interface KpMovieReactionItem {
  movie: {
    __typename?: string;
    id: number | string;
    title?: { original?: string; localized?: string; russian?: string };
    productionYear?: number;
    /** GraphQL alias used by series (`fallbackYear: productionYear`). */
    fallbackYear?: number;
  };
  reactions: KpReaction[];
}

export interface KpPage {
  total: number;
  limit: number;
  offset: number;
  items: KpMovieReactionItem[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function parseKinopoiskPage(json: unknown): KpPage {
  const root = asRecord(json);
  const data = asRecord(root?.data);
  const profile = asRecord(data?.userProfileBySocialAlias);
  const userData = asRecord(profile?.userData);
  const movieReactions = asRecord(userData?.movieReactions);
  if (!movieReactions)
    throw new SiteError(
      "schema",
      "Kinopoisk response is missing movieReactions",
    );
  const { total, limit, offset, items } = movieReactions;
  if (
    !isNonNegativeInt(total) ||
    !isNonNegativeInt(limit) ||
    limit < 1 ||
    !isNonNegativeInt(offset)
  ) {
    throw new SiteError(
      "schema",
      "Kinopoisk response has invalid paging values",
    );
  }
  if (!Array.isArray(items))
    throw new SiteError("schema", "Kinopoisk response items is not an array");

  const parsedItems: KpMovieReactionItem[] = [];
  for (const raw of items) {
    const item = asRecord(raw);
    const movie = asRecord(item?.movie);
    const id = movie?.id;
    const validId =
      (typeof id === "number" && Number.isInteger(id) && id > 0) ||
      (typeof id === "string" && /^\d+$/.test(id));
    if (!item || !movie || !validId || !Array.isArray(item.reactions)) {
      throw new SiteError(
        "schema",
        "Kinopoisk response contains a malformed movie reaction item",
      );
    }
    parsedItems.push({
      movie: movie as unknown as KpMovieReactionItem["movie"],
      reactions: item.reactions as KpReaction[],
    });
  }
  return { total, limit, offset, items: parsedItems };
}

export function extractKinopoiskUserId(text: string): string | undefined {
  const patterns = [
    /UserProfile:(\d+):/,
    /"userId"\s*:\s*"?(\d+)/,
    /"user"\s*:\s*\{[^}]*"id"\s*:\s*"?(\d+)/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

export function extractKinopoiskHeaderUserId(html: string): string | undefined {
  const headerIndex = html.search(/class="[^"]*\bheader-v4__user-bar\b[^"]*"/);
  if (headerIndex < 0) return undefined;
  const header = html.slice(headerIndex, headerIndex + 8000);
  const linked = header.match(
    /\/user\/(\d+)\/movies\/planned-to-watch\//i,
  )?.[1];
  if (linked) return linked;
  return header.match(/get-kino-vod-users-avatar\/\d+\/(\d+)-/i)?.[1];
}

export function resolveKinopoiskIdentity(
  apiStatus: number,
  apiText: string,
  pageHtml = "",
): { uid: string } | { reason: "not_logged_in" | "unreadable" } {
  if (apiStatus === 401 || apiStatus === 403)
    return { reason: "not_logged_in" };
  if (apiStatus !== 200) return { reason: "unreadable" };
  const uid =
    extractKinopoiskHeaderUserId(pageHtml) ??
    extractKinopoiskUserId(apiText) ??
    extractKinopoiskUserId(pageHtml);
  return uid ? { uid } : { reason: "unreadable" };
}

function titleKey(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function validateKinopoiskCandidate(
  film: FilmQuery,
  candidate: KinopoiskCandidate,
): { ok: true } | { ok: false; reason: string } {
  const filmTitles = [film.title, film.originalTitle]
    .filter(
      (value): value is string =>
        typeof value === "string" && value.trim() !== "",
    )
    .map(titleKey)
    .filter(Boolean);
  const candidateTitles = candidate.titles.map(titleKey).filter(Boolean);
  const candidateYears = candidate.years.filter((year) =>
    Number.isInteger(year),
  );
  const titleChecked = filmTitles.length > 0 && candidateTitles.length > 0;
  const yearChecked = film.year !== undefined && candidateYears.length > 0;

  if (!titleChecked && !yearChecked) {
    return {
      ok: false,
      reason: "no Kinopoisk title/year metadata available to verify mapping",
    };
  }
  if (
    titleChecked &&
    !filmTitles.some((title) => candidateTitles.includes(title))
  ) {
    return {
      ok: false,
      reason: `title mismatch with Wikidata labels (${candidate.titles.slice(0, 3).join(", ")})`,
    };
  }
  if (
    yearChecked &&
    !candidateYears.some((year) => Math.abs(year - film.year!) <= 1)
  ) {
    return {
      ok: false,
      reason: `year mismatch (${film.year} vs ${candidateYears.join(", ")})`,
    };
  }
  return { ok: true };
}

export function kinopoiskKind(typename: string | undefined): FilmKind {
  if (typename === "Film" || typename === "Video") return "film";
  if (
    typename === "TvSeries" ||
    typename === "TvShow" ||
    typename === "MiniSeries"
  )
    return "tv";
  return "unknown";
}

function titleYear(movie: {
  productionYear?: number;
  fallbackYear?: number;
}): number | undefined {
  const year = movie.productionYear ?? movie.fallbackYear;
  return typeof year === "number" && Number.isInteger(year) ? year : undefined;
}

export function kinopoiskRows(
  items: KpMovieReactionItem[],
  links: Map<string, { imdbId?: string; tmdbId?: string; reason?: string }>,
): { rows: RatedRow[]; ignoredUnrated: number; unresolved: UnresolvedItem[] } {
  const rows: RatedRow[] = [];
  const unresolved: UnresolvedItem[] = [];
  let ignoredUnrated = 0;

  for (const item of items) {
    const movie = item.movie;
    const nativeKey = String(movie.id);
    const votes = item.reactions.filter(
      (reaction) => reaction.__typename === "Vote",
    );
    if (votes.length === 0) {
      ignoredUnrated += 1;
      continue;
    }
    const voteValues: number[] = [];
    for (const vote of votes) {
      if (typeof vote.value !== "number") {
        throw new SiteError(
          "schema",
          `Kinopoisk movie ${nativeKey} has a Vote reaction without a numeric value`,
        );
      }
      try {
        voteValues.push(normalizeTenPoint(vote.value));
      } catch {
        throw new SiteError(
          "schema",
          `Kinopoisk movie ${nativeKey} has invalid vote value ${String(vote.value)}`,
        );
      }
    }
    const distinctVotes = [...new Set(voteValues)];
    if (distinctVotes.length > 1) {
      throw new SiteError(
        "schema",
        `Kinopoisk movie ${nativeKey} has conflicting Vote reactions (${distinctVotes.join(", ")})`,
      );
    }
    const normalized = distinctVotes[0]!;

    const titleObj = movie.title ?? {};
    const title =
      titleObj.original ||
      titleObj.localized ||
      titleObj.russian ||
      `Kinopoisk ${nativeKey}`;
    const originalTitle = titleObj.original;
    const year = titleYear(movie);
    const kind = kinopoiskKind(movie.__typename);
    const link = links.get(nativeKey);
    const row: RatedRow = {
      site: "kinopoisk",
      nativeKey,
      rawValue: normalized,
      normalized,
      kind,
      title,
      originalTitle,
      year,
      siteRef: { movieId: nativeKey },
    };
    if (link?.imdbId) row.imdbId = link.imdbId.toLowerCase();
    rows.push(row);

    if (kind === "unknown") {
      unresolved.push({
        site: "kinopoisk",
        title,
        year,
        nativeKey,
        imdbId: row.imdbId,
        reason: `unknown Kinopoisk title type${movie.__typename ? `: ${movie.__typename}` : ""}`,
      });
    } else if ((kind === "film" || kind === "tv") && !row.imdbId) {
      unresolved.push({
        site: "kinopoisk",
        title,
        year,
        nativeKey,
        reason: link?.reason ?? "no IMDb ID found via Wikidata",
      });
    }
  }

  return { rows, ignoredUnrated, unresolved };
}
