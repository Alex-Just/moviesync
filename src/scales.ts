export type Site =
  | "letterboxd"
  | "kinopoisk"
  | "criticker"
  | "imdb"
  | "movielens"
  | "myshows";

// Film-capable sites, in source priority order.
export const FILM_SITES: readonly Site[] = [
  "letterboxd",
  "kinopoisk",
  "criticker",
  "imdb",
  "movielens",
];
// All configured accounts (used for reads, preflight, reports and executor order).
export const SITES: readonly Site[] = [...FILM_SITES, "myshows"];
export const SOURCE_PRIORITY: readonly Site[] = FILM_SITES;
// Letterboxd and MovieLens carry films only; MyShows is used for TV shows only.
export const TV_SITES: readonly Site[] = [
  "kinopoisk",
  "criticker",
  "imdb",
  "myshows",
];
export const TV_SOURCE_PRIORITY: readonly Site[] = [
  "kinopoisk",
  "criticker",
  "imdb",
  "myshows",
];
export const SITE_LABELS: Record<Site, string> = {
  letterboxd: "Letterboxd",
  kinopoisk: "Kinopoisk",
  criticker: "Criticker",
  imdb: "IMDb",
  movielens: "MovieLens",
  myshows: "MyShows",
};

function requireFinite(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number`);
  }
  return value;
}

export function assertNormalized(k: number): number {
  requireFinite(k, "normalized rating");
  if (!Number.isInteger(k) || k < 1 || k > 10) {
    throw new RangeError(
      `normalized rating must be an integer from 1 to 10, got ${k}`,
    );
  }
  return k;
}

export function normalizeTenPoint(raw: number): number {
  requireFinite(raw, "ten-point rating");
  if (!Number.isInteger(raw) || raw < 1 || raw > 10) {
    throw new RangeError(
      `ten-point rating must be an integer from 1 to 10, got ${raw}`,
    );
  }
  return raw;
}

function normalizeFiveStarRating(stars: number, label: string): number {
  requireFinite(stars, label);
  if (stars < 0.5 || stars > 5) {
    throw new RangeError(`${label} must be between 0.5 and 5, got ${stars}`);
  }
  const doubled = stars * 2;
  if (Math.abs(doubled - Math.round(doubled)) > 1e-9) {
    throw new RangeError(`${label} must use 0.5 steps, got ${stars}`);
  }
  return Math.round(doubled);
}

export function normalizeLetterboxdStars(stars: number): number {
  return normalizeFiveStarRating(stars, "Letterboxd rating");
}

export function normalizeMovielensStars(stars: number): number {
  return normalizeFiveStarRating(stars, "MovieLens rating");
}

/** MyShows accepts whole stars 1-5, normalized to even levels on the 1-10 scale. */
export function normalizeMyshowsStars(stars: number): number {
  requireFinite(stars, "MyShows rating");
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
    throw new RangeError(
      `MyShows rating must be an integer from 1 to 5, got ${stars}`,
    );
  }
  return stars * 2;
}

export function normalizeCritickerScore(score: number): number {
  requireFinite(score, "Criticker score");
  if (score < 0 || score > 100) {
    throw new RangeError(
      `Criticker score must be between 0 and 100, got ${score}`,
    );
  }
  return Math.min(10, Math.max(1, Math.round(score / 10)));
}

export function expectedNormalizedAfterWrite(site: Site, k: number): number {
  const written = writeValue(site, k);
  return site === "myshows" ? normalizeMyshowsStars(written) : k;
}

export function writeValue(site: Site, k: number): number {
  assertNormalized(k);
  switch (site) {
    case "letterboxd":
    case "movielens":
      return k / 2;
    case "criticker":
      return k * 10;
    case "myshows":
      // Whole stars only: nearest star to the normalized 1-10 value.
      return Math.max(1, Math.min(5, Math.round(k / 2)));
    case "imdb":
    case "kinopoisk":
      return k;
    default: {
      const neverSite: never = site;
      throw new RangeError(`unknown site: ${String(neverSite)}`);
    }
  }
}
