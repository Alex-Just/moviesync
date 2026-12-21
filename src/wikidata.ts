import { SiteError } from "./errors.ts";
import { fetchWithRetry } from "./net.ts";

const ENDPOINT = "https://query.wikidata.org/sparql";
const USER_AGENT = "moviesync/0.1 (personal movie rating sync)";

export interface WikidataClientOptions {
  fetchImpl?: typeof fetch;
  chunkSize?: number;
}

export interface KinopoiskToImdbEntry {
  imdbIds: string[];
  tmdbIds: string[];
  imdbId?: string;
  tmdbId?: string;
}

export interface KinopoiskCandidate {
  kpId: string;
  titles: string[];
  years: number[];
}

type Binding = Record<string, { value: string }>;

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size)
    out.push(items.slice(i, i + size));
  return out;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function compareIds(a: string, b: string): number {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) return Number(a) - Number(b);
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class WikidataClient {
  private fetchImpl?: typeof fetch;
  private chunkSize: number;

  constructor(opts: WikidataClientOptions = {}) {
    const chunkSize = opts.chunkSize ?? 150;
    if (!Number.isInteger(chunkSize) || chunkSize < 1) {
      throw new RangeError(
        `chunkSize must be a positive integer, got ${chunkSize}`,
      );
    }
    this.chunkSize = chunkSize;
    this.fetchImpl = opts.fetchImpl;
  }

  private async query(query: string): Promise<Binding[]> {
    const body = new URLSearchParams({ query }).toString();
    const response = await fetchWithRetry(
      ENDPOINT,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/sparql-results+json",
          "User-Agent": USER_AGENT,
        },
        body,
      },
      { timeoutMs: 60000, label: "Wikidata", fetchImpl: this.fetchImpl },
    );
    if (!response.ok) {
      throw new SiteError(
        response.status === 429 ? "rate_limit" : "network",
        `Wikidata request failed with HTTP ${response.status}`,
        { status: response.status },
      );
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new SiteError("schema", "Wikidata returned invalid JSON");
    }
    const bindings = (json as { results?: { bindings?: unknown } })?.results
      ?.bindings;
    if (!Array.isArray(bindings)) {
      throw new SiteError(
        "schema",
        "Wikidata response is missing results.bindings",
      );
    }
    return bindings as Binding[];
  }

  async mapKinopoiskToImdb(
    kpIds: string[],
  ): Promise<Map<string, KinopoiskToImdbEntry>> {
    const ids = unique(kpIds);
    for (const id of ids) {
      if (!/^\d+$/.test(id))
        throw new RangeError(`Invalid Kinopoisk ID: ${id}`);
    }
    const raw = new Map<string, { imdb: Set<string>; tmdb: Set<string> }>();
    for (const chunk of chunks(ids, this.chunkSize)) {
      const values = chunk.map((id) => `"${id}"`).join(" ");
      const bindings = await this.query(
        `SELECT ?kp ?imdb ?tmdb WHERE { VALUES ?kp { ${values} } ?film wdt:P2603 ?kp . OPTIONAL { ?film wdt:P345 ?imdb } OPTIONAL { ?film wdt:P4947 ?tmdb } }`,
      );
      for (const binding of bindings) {
        const kp = binding.kp?.value;
        if (!kp || !/^\d+$/.test(kp)) continue;
        let entry = raw.get(kp);
        if (!entry) {
          entry = { imdb: new Set(), tmdb: new Set() };
          raw.set(kp, entry);
        }
        const imdb = binding.imdb?.value?.trim().toLowerCase();
        if (imdb && /^tt\d+$/.test(imdb)) entry.imdb.add(imdb);
        const tmdb = binding.tmdb?.value?.trim();
        if (tmdb && /^\d+$/.test(tmdb)) entry.tmdb.add(tmdb);
      }
    }

    const result = new Map<string, KinopoiskToImdbEntry>();
    for (const [kp, entry] of raw) {
      const imdbIds = [...entry.imdb].sort(compareIds);
      const tmdbIds = [...entry.tmdb].sort(compareIds);
      const out: KinopoiskToImdbEntry = { imdbIds, tmdbIds };
      if (imdbIds.length === 1) out.imdbId = imdbIds[0];
      if (tmdbIds.length === 1) out.tmdbId = tmdbIds[0];
      result.set(kp, out);
    }
    return result;
  }

  async resolveImdbToKinopoisk(
    imdbIds: string[],
  ): Promise<Map<string, KinopoiskCandidate[]>> {
    const ids = unique(imdbIds);
    for (const id of ids) {
      if (!/^tt\d+$/i.test(id)) throw new RangeError(`Invalid IMDb ID: ${id}`);
    }
    const raw = new Map<
      string,
      Map<string, { titles: Set<string>; years: Set<number> }>
    >();
    for (const chunk of chunks(ids, this.chunkSize)) {
      const values = chunk.map((id) => `"${id.toLowerCase()}"`).join(" ");
      const bindings = await this.query(
        `SELECT ?imdb ?kp ?title ?pubdate WHERE { VALUES ?imdb { ${values} } ?film wdt:P345 ?imdb ; wdt:P2603 ?kp . OPTIONAL { ?film rdfs:label ?title } OPTIONAL { ?film wdt:P577 ?pubdate } }`,
      );
      for (const binding of bindings) {
        const imdb = binding.imdb?.value?.trim().toLowerCase();
        const kp = binding.kp?.value?.trim();
        if (!imdb || !/^tt\d+$/.test(imdb) || !kp || !/^\d+$/.test(kp))
          continue;
        let byKp = raw.get(imdb);
        if (!byKp) {
          byKp = new Map();
          raw.set(imdb, byKp);
        }
        let entry = byKp.get(kp);
        if (!entry) {
          entry = { titles: new Set(), years: new Set() };
          byKp.set(kp, entry);
        }
        const title = binding.title?.value?.trim();
        if (title) entry.titles.add(title);
        const yearMatch = /^(\d{4})/.exec(binding.pubdate?.value?.trim() ?? "");
        if (yearMatch) {
          const year = Number(yearMatch[1]);
          if (Number.isInteger(year)) entry.years.add(year);
        }
      }
    }

    const result = new Map<string, KinopoiskCandidate[]>();
    for (const [imdb, byKp] of raw) {
      const candidates: KinopoiskCandidate[] = [...byKp.entries()]
        .map(([kpId, entry]) => ({
          kpId,
          titles: [...entry.titles].sort(compareText),
          years: [...entry.years].sort((a, b) => a - b),
        }))
        .sort((a, b) => compareIds(a.kpId, b.kpId));
      result.set(imdb, candidates);
    }
    return result;
  }

  async mapImdbToKinopoisk(imdbIds: string[]): Promise<Map<string, string[]>> {
    const detailed = await this.resolveImdbToKinopoisk(imdbIds);
    const result = new Map<string, string[]>();
    for (const [imdb, candidates] of detailed) {
      result.set(
        imdb,
        candidates.map((candidate) => candidate.kpId),
      );
    }
    return result;
  }
}
