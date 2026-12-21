import { SiteError } from "../errors.ts";
import { normalizeTenPoint } from "../scales.ts";
import { makeSnapshot } from "../snapshot.ts";
import type {
  FilmKind,
  RatedRow,
  SiteSnapshot,
  UnresolvedItem,
} from "../types.ts";

const FILM_TYPES = new Set([
  "movie",
  "tvmovie",
  "short",
  "tvshort",
  "video",
  "musicvideo",
]);
// Only series-like TV titles are syncable. Episodes and podcasts are left
// unclassified so they are reported as unresolved and never fanned out as shows.
const TV_TYPES = new Set(["tvseries", "tvminiseries", "tvspecial"]);

export interface ImdbTitleMeta {
  title?: string;
  originalTitle?: string;
  year?: number;
  type?: string;
}

function parseNextData(html: string): Record<string, unknown> {
  const match = html.match(
    /<script[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!match)
    throw new SiteError("schema", "IMDb page is missing __NEXT_DATA__");
  try {
    const parsed = JSON.parse(match[1]!) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new SiteError("schema", "IMDb page has invalid __NEXT_DATA__ JSON");
  }
}

function classifyType(type: string | undefined): FilmKind {
  if (!type) return "unknown";
  const lower = type.toLowerCase();
  if (FILM_TYPES.has(lower)) return "film";
  if (TV_TYPES.has(lower)) return "tv";
  return "unknown";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

export function parseImdbRatingsPage(
  html: string,
): SiteSnapshot & { total: number } {
  const data = parseNextData(html);
  const pageProps = asRecord(asRecord(data.props)?.pageProps);
  const search = asRecord(
    asRecord(pageProps?.mainColumnData)?.advancedTitleSearch,
  );
  if (!pageProps || !search)
    throw new SiteError("schema", "IMDb page is missing ratings data");
  const totalRaw = pageProps.totalItems ?? search.total;
  if (
    typeof totalRaw !== "number" ||
    !Number.isInteger(totalRaw) ||
    totalRaw < 0
  ) {
    throw new SiteError("schema", "IMDb page has no valid ratings total");
  }
  const total = totalRaw;
  const edges = search.edges;
  if (!Array.isArray(edges))
    throw new SiteError("schema", "IMDb page is missing ratings edges");

  const metaByTt = new Map<string, ImdbTitleMeta>();
  for (const edge of edges) {
    const node = asRecord(asRecord(edge)?.node);
    const title = asRecord(node?.title);
    const id = stringOf(title?.id)?.toLowerCase();
    if (!title || !id || !/^tt\d+$/.test(id)) {
      throw new SiteError(
        "schema",
        "IMDb page has a ratings edge without a valid title ID",
      );
    }
    const yearRaw = asRecord(title.releaseYear)?.year;
    const typeRaw = stringOf(asRecord(title.titleType)?.id);
    metaByTt.set(id, {
      title: stringOf(asRecord(title.titleText)?.text),
      originalTitle: stringOf(asRecord(title.originalTitleText)?.text),
      year:
        typeof yearRaw === "number" && Number.isInteger(yearRaw)
          ? yearRaw
          : undefined,
      type: typeRaw?.toLowerCase(),
    });
  }

  const rows: RatedRow[] = [];
  const unresolved: UnresolvedItem[] = [];
  let ignoredUnrated = 0;

  // Each rating card is an outer <li> that itself contains nested <li> metadata
  // rows, so slice from one card start to the next instead of matching </li>.
  const cardStarts: number[] = [];
  for (const match of html.matchAll(
    /<li[^>]*class="[^"]*ipc-metadata-list-summary-item[^"]*"[^>]*>/gi,
  )) {
    cardStarts.push(match.index ?? 0);
  }
  for (let cardIndex = 0; cardIndex < cardStarts.length; cardIndex += 1) {
    const block = html.slice(
      cardStarts[cardIndex]!,
      cardStarts[cardIndex + 1] ?? html.length,
    );
    const tt = block.match(/\/title\/(tt\d+)/i)?.[1]?.toLowerCase();
    if (!tt) continue;

    const button =
      block.match(
        /<button[^>]*class="[^"]*\bipc-rate-button\b[^"]*"[^>]*>([\s\S]*?)<\/button>/i,
      ) ??
      block.match(
        /<[a-z]+[^>]*class="[^"]*\bipc-rate-button\b[^"]*"[^>]*>([\s\S]*?)<\/[a-z]+>/i,
      );
    if (!button) {
      ignoredUnrated += 1;
      continue;
    }
    const inner = button[1] ?? "";
    const openTag = button[0].slice(0, button[0].indexOf(">") + 1);
    const ratingText =
      inner.match(
        /class="[^"]*ipc-rating-star--rating[^"]*"[^>]*>\s*([^<]+?)\s*</i,
      )?.[1] ?? openTag.match(/aria-label="[^"]*?(\d+)\s*"/i)?.[1];
    if (ratingText === undefined) {
      throw new SiteError(
        "schema",
        `IMDb row ${tt} has an unreadable user rating`,
      );
    }
    let rating: number;
    try {
      rating = normalizeTenPoint(Number(ratingText.trim()));
    } catch {
      throw new SiteError(
        "schema",
        `IMDb row ${tt} has an invalid user rating "${ratingText.trim()}"`,
      );
    }

    const meta = metaByTt.get(tt);
    const kind = classifyType(meta?.type);
    const title = meta?.title ?? tt;
    rows.push({
      site: "imdb",
      nativeKey: tt,
      rawValue: rating,
      normalized: rating,
      imdbId: tt,
      kind,
      title,
      originalTitle: meta?.originalTitle,
      year: meta?.year,
    });
    if (kind === "unknown") {
      unresolved.push({
        site: "imdb",
        title,
        year: meta?.year,
        nativeKey: tt,
        imdbId: tt,
        reason: `unknown IMDb title type${meta?.type ? `: ${meta.type}` : ""}`,
      });
    }
  }

  if (rows.length === 0)
    throw new SiteError("schema", "IMDb page contains no rated titles");
  const domIds = new Set(rows.map((row) => row.nativeKey));
  const missingEdges = [...metaByTt.keys()].filter((id) => !domIds.has(id));
  if (missingEdges.length > 0) {
    throw new SiteError(
      "schema",
      `IMDb page DOM is missing rated titles from __NEXT_DATA__ edges: ${missingEdges.slice(0, 5).join(", ")}`,
    );
  }
  if (domIds.size > total) {
    throw new SiteError(
      "schema",
      `IMDb ratings count mismatch: page reports ${total} but DOM has ${domIds.size} rated titles`,
    );
  }

  return {
    ...makeSnapshot("imdb", rows, { ignoredUnrated, unresolved }),
    total,
  };
}

export function parseImdbExportsOwnUserId(html: string): string | undefined {
  return html.match(/\/user\/([A-Za-z0-9_.-]+)\/ratings\//i)?.[1];
}
