import { parseCsv } from "../csv.ts";
import { normalizeCritickerScore } from "../scales.ts";
import { makeSnapshot } from "../snapshot.ts";
import type { RatedRow, SiteSnapshot, UnresolvedItem } from "../types.ts";
import { decodeHtmlEntities } from "./letterboxd-parse.ts";

export function canonicalCritickerPath(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new Error(`Invalid Criticker URL: ${url}`);
  }
  if (!/(^|\.)criticker\.com$/i.test(parsed.hostname)) {
    throw new Error(`Not a Criticker URL: ${url}`);
  }
  const path = parsed.pathname.toLowerCase().replace(/\/+$/, "");
  return `${path}/`;
}

function normalizeImdbId(value: string): string | undefined {
  const trimmed = value.trim().toLowerCase();
  return /^tt\d+$/.test(trimmed) ? trimmed : undefined;
}

export function critickerKindFromNativeKey(
  nativeKey: string,
): "film" | "tv" | "unknown" {
  if (nativeKey.startsWith("/tv/")) return "tv";
  if (nativeKey.startsWith("/film/")) return "film";
  return "unknown";
}

export function parseCritickerCsv(text: string): SiteSnapshot {
  const table = parseCsv(text);
  if (table.length === 0) throw new Error("Criticker CSV is empty");
  const header = table[0]!.map((h) => h.trim());
  const required = ["Rating", "Film Name", "Year", "URL", "IMDB ID"];
  const missing = required.filter((name) => !header.includes(name));
  if (missing.length > 0) {
    throw new Error(
      `Criticker CSV header changed; missing columns: ${missing.join(", ")}`,
    );
  }
  const col = (name: string) => header.indexOf(name);

  const rows: RatedRow[] = [];
  const unresolved: UnresolvedItem[] = [];
  let ignoredUnrated = 0;

  for (const record of table.slice(1)) {
    if (record.every((cell) => cell.trim() === "")) continue;
    const rawRating = (record[col("Rating")] ?? "").trim();
    if (rawRating === "") {
      ignoredUnrated += 1;
      continue;
    }
    const score = Number(rawRating);
    if (!Number.isFinite(score)) {
      throw new Error(`Criticker CSV: invalid rating "${rawRating}"`);
    }
    const normalized = normalizeCritickerScore(score);
    const url = (record[col("URL")] ?? "").trim();
    if (url === "") throw new Error("Criticker CSV: row has no URL");
    const nativeKey = canonicalCritickerPath(url);
    const title = (record[col("Film Name")] ?? "").trim() || nativeKey;
    const yearText = (record[col("Year")] ?? "").trim();
    const yearNum = Number(yearText);
    const year =
      yearText !== "" && Number.isInteger(yearNum) && yearNum > 1800
        ? yearNum
        : undefined;
    const imdbId = normalizeImdbId(record[col("IMDB ID")] ?? "");
    const kind = critickerKindFromNativeKey(nativeKey);

    rows.push({
      site: "criticker",
      nativeKey,
      rawValue: score,
      normalized,
      imdbId,
      kind,
      title,
      year,
    });

    if ((kind === "film" || kind === "tv") && !imdbId) {
      unresolved.push({
        site: "criticker",
        title,
        year,
        nativeKey,
        reason: "missing IMDb ID in Criticker export",
      });
    } else if (kind === "unknown") {
      unresolved.push({
        site: "criticker",
        title,
        year,
        nativeKey,
        reason: "unknown Criticker title type",
      });
    }
  }

  return makeSnapshot("criticker", rows, { ignoredUnrated, unresolved });
}

export interface CritickerSearchRow {
  titleId: string;
  url: string;
  nativeKey: string;
  title: string;
  year?: number;
}

export function parseCritickerSearchHtml(html: string): CritickerSearchRow[] {
  const starts: number[] = [];
  for (const match of html.matchAll(
    /<div[^>]*class=["'][^"']*\btitlerow\b[^"']*["'][^>]*>/gi,
  )) {
    starts.push(match.index ?? 0);
  }
  const rows: CritickerSearchRow[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < starts.length; i += 1) {
    const block = html.slice(starts[i]!, starts[i + 1] ?? html.length);
    const titleId = block.match(/data-titleid=["'](\d+)["']/i)?.[1];
    const href = block.match(
      /href=["']((?:https?:\/\/(?:www\.)?criticker\.com)?\/(?:film|tv)\/[^"'#?]+)["']/i,
    )?.[1];
    if (!titleId || !href) continue;
    const url = href.startsWith("/")
      ? `https://www.criticker.com${href}`
      : href;
    let nativeKey: string;
    try {
      nativeKey = canonicalCritickerPath(url);
    } catch {
      continue;
    }
    let nameHtml = block.match(
      /<a[^>]*class=["'][^"']*\btitlerow_name\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i,
    )?.[1];
    if (!nameHtml) {
      // Real search results wrap the title link in <div class="titlerow_name">
      // > <div class="titlerow_name_header"> <a>Title (Year)</a>.
      const nameIndex = block.search(/\btitlerow_name\b/i);
      if (nameIndex >= 0) {
        nameHtml = block
          .slice(nameIndex, nameIndex + 1200)
          .match(/<a[^>]*>([\s\S]*?)<\/a>/i)?.[1];
      }
    }
    if (!nameHtml) continue;
    const text = decodeHtmlEntities(
      nameHtml
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
    if (!text) continue;
    const match = text.match(/^(.*?)\s*\((\d{4})\)(?:\s*[-–].*)?\s*$/);
    const title = (match ? match[1]! : text).trim();
    const year = match ? Number(match[2]) : undefined;
    const key = `${titleId}|${nativeKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const row: CritickerSearchRow = { titleId, url, nativeKey, title };
    if (year !== undefined) row.year = year;
    rows.push(row);
  }
  return rows;
}

export function extractCritickerImdbId(html: string): string | undefined {
  return html.match(/imdb\.com\/title\/(tt\d+)/i)?.[1]?.toLowerCase();
}

export function extractCritickerTitleId(html: string): string | undefined {
  return html.match(/data-titleid=["'](\d+)["']/i)?.[1];
}

export function extractCritickerOwnUsername(html: string): string | undefined {
  return html.match(/\/collection\/:([A-Za-z0-9_.-]+?)-/)?.[1];
}

export function extractCritickerExportUsername(
  contentDisposition: string,
): string | undefined {
  return contentDisposition.match(
    /([A-Za-z0-9_.-]+)-ratings-[^"/;]+\.csv/i,
  )?.[1];
}
