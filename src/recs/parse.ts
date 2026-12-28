import { SiteError } from "../errors.ts";
import { decodeHtmlEntities } from "../sites/letterboxd-parse.ts";
import { normalizeImdbId, normalizeTitle } from "./score.ts";
import type {
  ImdbFeedItem,
  KpFeedItem,
  LbFeedItem,
  LbHit,
  MlFeedItem,
  MsFeedItem,
} from "./types.ts";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const num = Number(value);
    if (Number.isFinite(num)) return num;
  }
  return undefined;
}

function parseYear(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 1800)
    return value;
  if (typeof value === "string") {
    const match = /\b(18|19|20)\d{2}\b/.exec(value);
    if (match) {
      const year = Number(match[0]);
      if (year > 1800) return year;
    }
  }
  return undefined;
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function htmlToLines(html: string): string[] {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:div|p|span|a|h[1-6]|li|dt|dd|tr|td|section)>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  )
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "");
}

function mlItemOrNull(raw: unknown): MlFeedItem | null {
  const item = asRecord(raw);
  const movie = asRecord(item?.movie);
  const user = asRecord(item?.movieUserData);
  if (!item || !movie) return null;
  const title =
    typeof movie.title === "string"
      ? decodeHtmlEntities(movie.title).trim()
      : "";
  const movieId =
    typeof item.movieId === "number" || typeof item.movieId === "string"
      ? String(item.movieId)
      : "";
  const prediction = finiteNumber(user?.prediction);
  if (!title || !movieId || prediction === undefined) return null;
  const details = asRecord(user?.predictionDetails);
  const components = Array.isArray(details?.components)
    ? details.components
    : [];
  const fallbackComponent = components.find(
    (entry) => asRecord(entry)?.type === "FALLBACK",
  );
  const fallback =
    finiteNumber(asRecord(fallbackComponent)?.pred) ?? prediction;
  const result: MlFeedItem = {
    movieId,
    title,
    prediction,
    fallback,
    blend: (prediction * 2 + fallback * 2) / 2,
    genres: [],
    plot: "",
  };
  const originalTitle =
    typeof movie.originalTitle === "string"
      ? decodeHtmlEntities(movie.originalTitle).trim()
      : undefined;
  if (originalTitle) result.originalTitle = originalTitle;
  const year = parseYear(movie.releaseYear ?? movie.year);
  if (year !== undefined) result.year = year;
  const imdb = normalizeImdbId(movie.imdbMovieId ?? movie.imdb);
  if (imdb) result.imdb = imdb;
  const avg = finiteNumber(movie.avgRating);
  if (avg !== undefined) result.avg = avg;
  const numRatings = finiteNumber(movie.numRatings);
  if (numRatings !== undefined) result.numRatings = numRatings;
  if (Array.isArray(movie.genres)) {
    result.genres = movie.genres.filter(
      (genre): genre is string =>
        typeof genre === "string" && genre.trim() !== "",
    );
  }
  if (typeof movie.plotSummary === "string")
    result.plot = decodeHtmlEntities(movie.plotSummary).trim();
  if (typeof movie.posterPath === "string" && movie.posterPath.trim() !== "")
    result.posterPath = movie.posterPath;
  const runtime = finiteNumber(movie.runtime);
  if (runtime !== undefined) result.runtime = runtime;
  return result;
}

function mlSearchResults(input: unknown, label: string): unknown[] {
  const root = asRecord(input);
  const data = asRecord(root?.data ?? root);
  const results = data?.searchResults;
  if (!Array.isArray(results)) {
    throw new SiteError(
      "schema",
      `MovieLens ${label} response is missing searchResults`,
    );
  }
  return results;
}

export function parseMovieLensExploreJson(input: unknown): MlFeedItem[] {
  const results = mlSearchResults(input, "explore");
  const items = results.map((entry, index) => {
    const item = mlItemOrNull(entry);
    if (!item) {
      throw new SiteError(
        "schema",
        "MovieLens explore result is missing title/id/prediction",
      );
    }
    const ranked: MlFeedItem = { ...item, rank: index + 1 };
    return ranked;
  });
  if (items.length === 0) {
    throw new SiteError("schema", "MovieLens explore response is empty");
  }
  return items;
}

/** Lenient search parser: skips entries without a usable prediction. */
export function parseMovieLensSearchJson(input: unknown): MlFeedItem[] {
  const results = mlSearchResults(input, "search");
  const items: MlFeedItem[] = [];
  for (const entry of results) {
    const item = mlItemOrNull(entry);
    if (item) items.push(item);
  }
  return items;
}

export function parseMovieLensFrontpageJson(input: unknown): {
  section: string;
  items: MlFeedItem[];
}[] {
  const root = asRecord(input);
  const data = asRecord(root?.data ?? root);
  const sections = data?.listOfSearchResults;
  if (!Array.isArray(sections)) {
    throw new SiteError(
      "schema",
      "MovieLens frontpage response is missing listOfSearchResults",
    );
  }
  return sections.map((rawSection) => {
    const section = asRecord(rawSection);
    const title =
      typeof section?.title === "string" ? section.title.trim() : "unknown";
    const results = Array.isArray(section?.searchResults)
      ? section.searchResults
      : [];
    const items: MlFeedItem[] = [];
    for (const entry of results) {
      const item = mlItemOrNull(entry);
      if (item) items.push({ ...item, section: title });
    }
    return { section: title, items };
  });
}

export function parseKinopoiskRecommendationsHtml(html: string): KpFeedItem[] {
  const anchors: {
    start: number;
    end: number;
    kind: "film" | "tv";
    kpId: string;
    inner: string;
    tail: string;
  }[] = [];
  const tagRe = /<a\b[^>]*>/gi;
  for (const match of html.matchAll(tagRe)) {
    const tag = match[0];
    if (!/data-test-id=["']next-link["']/i.test(tag)) continue;
    const href = /href=["']\/(film|series)\/(\d+)\/(?:[^"']*)["']/i.exec(tag);
    if (!href) continue;
    const start = (match.index ?? 0) + tag.length;
    const end = html.indexOf("</a>", start);
    if (end < 0) continue;
    anchors.push({
      start: match.index ?? 0,
      end: end + 4,
      kind: href[1]!.toLowerCase() === "series" ? "tv" : "film",
      kpId: href[2]!,
      inner: html.slice(start, end),
      tail: "",
    });
  }
  // Remove duplicates (poster + text anchors can both carry the same item).
  const unique: typeof anchors = [];
  const seen = new Set<string>();
  for (const anchor of anchors) {
    if (seen.has(anchor.kpId)) continue;
    seen.add(anchor.kpId);
    unique.push(anchor);
  }
  const items: KpFeedItem[] = [];
  for (let index = 0; index < unique.length; index += 1) {
    const anchor = unique[index]!;
    const nextStart = unique[index + 1]?.start ?? html.length;
    anchor.tail = html.slice(
      anchor.end,
      Math.min(nextStart, anchor.end + 8000),
    );
    const lines = htmlToLines(anchor.inner);
    const title = lines[0]?.trim() ?? "";
    if (!title) continue;
    let originalTitle: string | undefined;
    if (lines.length > 1) {
      const candidate = lines[1]!.trim();
      if (
        /[A-Za-z]/.test(candidate) &&
        !/^(?:\d{4}|,)/.test(candidate) &&
        !candidate.includes("•") &&
        !/Режиссёр|В ролях|Россия|США|Великобритания/.test(candidate)
      ) {
        originalTitle = candidate.replace(/,$/, "").trim();
      }
    }
    let year: number | undefined;
    let countries: string[] | undefined;
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (year === undefined) {
        const match = /\b(18|19|20)\d{2}\b/.exec(line);
        if (match) year = Number(match[0]);
      }
      if (countries === undefined) {
        const bullet = line.indexOf("•");
        if (bullet > 0) {
          const head = line.slice(0, bullet).trim();
          if (
            head !== "" &&
            !/^[\d,]/.test(head) &&
            !/Режиссёр|В ролях|Рейтинг/i.test(head)
          ) {
            const parsed = head
              .split(",")
              .map((part) => part.trim())
              .filter(
                (part) =>
                  part.length > 1 &&
                  part.length <= 40 &&
                  !/[0-9•:]/.test(part) &&
                  /[A-Za-zА-Яа-яЁё]/.test(part),
              );
            if (parsed.length > 0) countries = parsed;
          }
        }
      }
    }
    const ratingMatch = /Рейтинг Кинопоиска\s*([0-9]+(?:\.[0-9]+)?)/i.exec(
      anchor.tail,
    );
    const rating = ratingMatch ? Number(ratingMatch[1]) : undefined;
    const item: KpFeedItem = {
      rank: items.length + 1,
      kpId: anchor.kpId,
      title,
      kind: anchor.kind,
      url: `https://www.kinopoisk.ru/${anchor.kind === "tv" ? "series" : "film"}/${anchor.kpId}/`,
    };
    if (originalTitle) item.originalTitle = originalTitle;
    if (year !== undefined) item.year = year;
    if (rating !== undefined && Number.isFinite(rating)) item.rating = rating;
    if (countries) item.countries = countries;
    items.push(item);
  }
  return items;
}

export function parseImdbTopPicksHtml(
  html: string,
): { rank: number; tt: string; title: string }[] {
  const found = new Map<string, { rank: number; tt: string; title: string }>();
  const anchorRe = /<a\b([^>]*ref_=watch_tpks_t_(\d+)_[^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(anchorRe)) {
    const attrs = match[1] ?? "";
    const rank = Number(match[2]);
    const href = /href=["']([^"']+)["']/.exec(attrs)?.[1] ?? "";
    const tt = /\/title\/(tt\d+)/.exec(href)?.[1];
    if (!tt || !Number.isInteger(rank) || rank < 1) continue;
    const text = stripTags(match[3] ?? "");
    if (!text || found.has(tt)) continue;
    found.set(tt, { rank, tt, title: text });
  }
  return [...found.values()]
    .filter((item) => item.rank <= 12)
    .sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title));
}

function findJsonLdItems(value: unknown, out: Record<string, unknown>[]): void {
  if (Array.isArray(value)) {
    for (const entry of value) findJsonLdItems(entry, out);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  if (record["@type"] && record.name) out.push(record);
  if (record["@graph"]) findJsonLdItems(record["@graph"], out);
}

export function parseImdbTitleHtml(
  html: string,
  tt: string,
): Omit<ImdbFeedItem, "rank"> {
  const items: Record<string, unknown>[] = [];
  for (const match of html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      findJsonLdItems(JSON.parse(match[1]!), items);
    } catch {
      // Ignore unrelated malformed JSON-LD blocks.
    }
  }
  const main =
    items.find((entry) => {
      const type = String(entry["@type"] ?? "");
      return (
        /^(Movie|TVSeries|TVMiniSeries|TVSpecial|TVMovie|TVEpisode|Short)$/i.test(
          type,
        ) || /Movie|TV/.test(type)
      );
    }) ?? items[0];
  const meta = (name: string): string | undefined => {
    const re = new RegExp(
      `<meta[^>]*(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`,
      "i",
    );
    const alt = new RegExp(
      `<meta[^>]*content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`,
      "i",
    );
    return decodeHtmlEntities(re.exec(html)?.[1] ?? alt.exec(html)?.[1] ?? "");
  };
  const title = decodeHtmlEntities(
    (typeof main?.name === "string" && main.name.trim()) ||
      meta("og:title") ||
      "",
  ).trim();
  if (!title) {
    throw new SiteError("schema", `IMDb title ${tt} has no title metadata`);
  }
  const rawType =
    typeof main?.["@type"] === "string" ? main["@type"] : undefined;
  const item: Omit<ImdbFeedItem, "rank"> = {
    tt,
    title,
    kind: rawType && /TV/i.test(rawType) ? "tv" : "film",
    genres: [],
  };
  if (rawType) item.imdbType = rawType;
  const year = parseYear(main?.datePublished) ?? parseYear(meta("og:title"));
  if (year !== undefined) item.year = year;
  const imageRaw = main?.image;
  const imageUrl =
    typeof imageRaw === "string"
      ? imageRaw
      : typeof asRecord(imageRaw)?.url === "string"
        ? (asRecord(imageRaw)!.url as string)
        : meta("og:image");
  if (imageUrl) item.image = imageUrl;
  const description = decodeHtmlEntities(
    (typeof main?.description === "string" && main.description.trim()) ||
      meta("description") ||
      "",
  ).trim();
  if (description) item.description = description.slice(0, 400);
  const agg = asRecord(main?.aggregateRating);
  const rating = finiteNumber(agg?.ratingValue);
  if (rating !== undefined) item.rating = rating;
  const votes = finiteNumber(agg?.ratingCount);
  if (votes !== undefined) item.votes = votes;
  const rawGenres = main?.genre;
  if (Array.isArray(rawGenres)) {
    item.genres = rawGenres
      .filter((g): g is string => typeof g === "string" && g.trim() !== "")
      .slice(0, 4);
  } else if (typeof rawGenres === "string" && rawGenres.trim() !== "") {
    item.genres = rawGenres
      .split(",")
      .map((g) => g.trim())
      .slice(0, 4);
  }
  item.url = `https://www.imdb.com/title/${tt}/`;
  return item;
}

export function parseCritickerListingPsiHtml(html: string): {
  title: string;
  year?: number;
  psi?: number;
  link: string;
  kind: "film" | "tv";
  poster?: string;
}[] {
  const starts: number[] = [];
  for (const match of html.matchAll(
    /<div[^>]*class=["'][^"']*\btitlecard_container\b[^"']*["'][^>]*>/gi,
  )) {
    starts.push(match.index ?? 0);
  }
  const rows: {
    title: string;
    year?: number;
    psi?: number;
    link: string;
    kind: "film" | "tv";
    poster?: string;
  }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < starts.length; i += 1) {
    const block = html.slice(starts[i]!, starts[i + 1] ?? html.length);
    const linkMatch =
      /href=["']((?:https?:\/\/[^"']+)?\/(?:film|tv)\/[^"'#?]+)["']/i.exec(
        block,
      ) ?? /data-titlelink=["']([^"']+)["']/i.exec(block);
    if (!linkMatch) continue;
    const rawLink = linkMatch[1]!;
    const link = rawLink.startsWith("http")
      ? rawLink
      : `https://www.criticker.com${rawLink}`;
    let kind: "film" | "tv";
    try {
      const pathname = new URL(link).pathname;
      kind = pathname.startsWith("/tv/") ? "tv" : "film";
    } catch {
      continue;
    }
    if (seen.has(link)) continue;
    const titleMatch =
      /data-bs-title=["']([^"']+)["']/i.exec(block) ??
      /<a\b[^>]*class=["'][^"']*\btitlecard\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(
        block,
      );
    if (!titleMatch) continue;
    const rawTitle = stripTags(titleMatch[1] ?? "");
    const nameMatch = /^(.*?)\s*\((\d{4})/.exec(rawTitle);
    const title = (nameMatch ? nameMatch[1]! : rawTitle).trim();
    if (!title) continue;
    const psiMatch =
      /class=["'][^"']*\bpsipsi\b[^"']*["'][^>]*>\s*(\d+|\?)\s*</i.exec(
        block,
      )?.[1] ?? /\bpsipsi\b[^>]*>\s*(\d+|\?)\s*</i.exec(block)?.[1];
    const posterMatch =
      /background-image:\s*url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(block);
    seen.add(link);
    const row: (typeof rows)[number] = { title, link, kind };
    if (nameMatch) row.year = Number(nameMatch[2]);
    if (psiMatch !== undefined && /^\d+$/.test(psiMatch))
      row.psi = Number(psiMatch);
    if (posterMatch) {
      const rawPoster = posterMatch[1]!.trim();
      row.poster = rawPoster.startsWith("//")
        ? `https:${rawPoster}`
        : rawPoster;
    }
    rows.push(row);
  }
  return rows;
}

export function parseCritickerSearchPsiHtml(html: string): {
  title: string;
  year?: number;
  psi?: number;
  link: string;
  kind: "film" | "tv";
}[] {
  const starts: number[] = [];
  for (const match of html.matchAll(
    /<div[^>]*class=["'][^"']*\btitlerow\b[^"']*["'][^>]*>/gi,
  )) {
    starts.push(match.index ?? 0);
  }
  const rows: {
    title: string;
    year?: number;
    psi?: number;
    link: string;
    kind: "film" | "tv";
  }[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const block = html.slice(starts[i]!, starts[i + 1] ?? html.length);
    const psiText =
      /class=["'][^"']*\bpsipsi\b[^"']*["'][^>]*>\s*(\d+|\?)\s*</i.exec(
        block,
      )?.[1] ?? /\bpsipsi\b[^>]*>\s*(\d+|\?)\s*</i.exec(block)?.[1];
    let matched: {
      title: string;
      year?: number;
      link: string;
      kind: "film" | "tv";
    } | null = null;
    for (const anchor of block.matchAll(
      /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    )) {
      const href = anchor[1] ?? "";
      const pathMatch = /(?:https?:\/\/[^/]+)?\/(film|tv)\/[^"'#?]+/i.exec(
        href,
      );
      if (!pathMatch) continue;
      const text = stripTags(anchor[2] ?? "");
      const nameMatch = /^(.*?)\s*\((\d{4})/.exec(text);
      if (!nameMatch) continue;
      const title = nameMatch[1]!.trim();
      if (!title) continue;
      const link = href.startsWith("http")
        ? href
        : `https://www.criticker.com${href}`;
      matched = {
        title,
        year: Number(nameMatch[2]),
        link,
        kind: pathMatch[1]!.toLowerCase() === "tv" ? "tv" : "film",
      };
      break;
    }
    if (!matched) continue;
    const row: (typeof rows)[number] = { ...matched };
    if (psiText !== undefined && /^\d+$/.test(psiText))
      row.psi = Number(psiText);
    rows.push(row);
  }
  return rows;
}

export function findCritickerPsi(
  rows: {
    title: string;
    year?: number;
    psi?: number;
    link: string;
    kind: "film" | "tv";
  }[],
  title: string,
  year: number | undefined,
  aliases: string[] = [],
): (typeof rows)[number] | undefined {
  const wanted = new Set(
    [title, ...aliases]
      .map((value) => normalizeTitle(value))
      .filter((value) => value !== ""),
  );
  if (wanted.size === 0) return undefined;
  const sameTitle = rows.filter((row) => wanted.has(normalizeTitle(row.title)));
  if (sameTitle.length === 0) return undefined;
  if (year === undefined) return sameTitle[0];
  const exact = sameTitle.find((row) => row.year === year);
  if (exact) return exact;
  return sameTitle.find(
    (row) => row.year !== undefined && Math.abs(row.year - year) <= 1,
  );
}

export function parseLetterboxdSimilarHtml(
  html: string,
  seedSlug: string,
): { slug: string; title: string; year: number; rank: number }[] {
  const out: { slug: string; title: string; year: number; rank: number }[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(
    /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    const href = match[1] ?? "";
    const slugMatch = /(?:^|\/)film\/([^/?#]+)\/?/i.exec(href);
    if (!slugMatch) continue;
    const slug = slugMatch[1]!;
    if (slug === seedSlug || seen.has(slug)) continue;
    const text = stripTags(match[2] ?? "");
    const nameMatch = /^(.*?)\s*\((\d{4})\)$/.exec(text);
    if (!nameMatch) continue;
    const title = nameMatch[1]!.trim();
    if (!title) continue;
    seen.add(slug);
    out.push({
      slug,
      title,
      year: Number(nameMatch[2]),
      rank: out.length + 1,
    });
  }
  return out;
}

export function aggregateLetterboxdSimilar(
  seed: { title: string; slug: string; normalized: number },
  rows: { slug: string; title: string; year: number; rank: number }[],
): LbFeedItem[] {
  if (rows.length === 0) return [];
  const seedWeight = Math.max(0, Math.min(1, seed.normalized / 10));
  const bySlug = new Map<string, { item: LbFeedItem; hits: LbHit[] }>();
  for (const row of rows) {
    const weight =
      seedWeight * (1 - (0.5 * (row.rank - 1)) / Math.max(1, rows.length - 1));
    let entry = bySlug.get(row.slug);
    if (!entry) {
      entry = {
        item: {
          slug: row.slug,
          title: row.title,
          year: row.year,
          score: 0,
          hits: [],
        },
        hits: [],
      };
      bySlug.set(row.slug, entry);
    }
    entry.item.score += weight;
    entry.hits.push({
      seed: seed.title,
      seedSlug: seed.slug,
      rank: row.rank,
      slug: row.slug,
      title: row.title,
      year: row.year,
    });
  }
  return [...bySlug.values()].map(({ item, hits }) => ({
    ...item,
    score: Math.round(item.score * 10000) / 10000,
    hits,
  }));
}

export function parseMyshowsRecommendations(result: unknown): MsFeedItem[] {
  if (!Array.isArray(result)) {
    throw new SiteError(
      "schema",
      "MyShows recommendation.Get result is not an array",
    );
  }
  const items: MsFeedItem[] = [];
  for (const [index, raw] of result.entries()) {
    const entry = asRecord(raw);
    const show = asRecord(entry?.show);
    if (!entry || !show) {
      throw new SiteError(
        "schema",
        "MyShows recommendation entry is malformed",
      );
    }
    const percent = finiteNumber(entry.percent);
    const showId =
      typeof show.id === "number" || typeof show.id === "string"
        ? String(show.id)
        : "";
    const title = typeof show.title === "string" ? show.title.trim() : "";
    if (percent === undefined || !showId || !title) {
      throw new SiteError(
        "schema",
        "MyShows recommendation is missing percent/id/title",
      );
    }
    const item: MsFeedItem = {
      rank: index + 1,
      percent,
      showId,
      title,
      genres: [],
      url: `https://en.myshows.me/shows/${showId}/`,
    };
    if (
      typeof show.titleOriginal === "string" &&
      show.titleOriginal.trim() !== ""
    )
      item.titleOriginal = show.titleOriginal.trim();
    const year = parseYear(show.year);
    if (year !== undefined) item.year = year;
    const rating = finiteNumber(show.rating);
    if (rating !== undefined) item.rating = rating;
    const voted = finiteNumber(show.voted);
    if (voted !== undefined) item.voted = voted;
    if (typeof show.image === "string" && show.image.trim() !== "")
      item.image = show.image;
    if (Array.isArray(show.genres)) {
      item.genres = show.genres
        .map((genre) => {
          const record = asRecord(genre);
          return typeof record?.title === "string"
            ? record.title.trim()
            : typeof genre === "string"
              ? genre.trim()
              : "";
        })
        .filter((genre) => genre !== "")
        .slice(0, 5);
    }
    items.push(item);
  }
  return items;
}
