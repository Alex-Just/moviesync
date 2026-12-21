export type Site =
  | "letterboxd"
  | "kinopoisk"
  | "criticker"
  | "imdb"
  | "movielens";

export const SITES: readonly Site[] = [
  "letterboxd",
  "kinopoisk",
  "criticker",
  "imdb",
  "movielens",
];
export const SOURCE_PRIORITY: readonly Site[] = [
  "letterboxd",
  "kinopoisk",
  "criticker",
  "imdb",
  "movielens",
];
// Letterboxd and MovieLens carry films only, so TV is planned across these sites.
export const TV_SITES: readonly Site[] = ["kinopoisk", "criticker", "imdb"];
export const TV_SOURCE_PRIORITY: readonly Site[] = [
  "kinopoisk",
  "criticker",
  "imdb",
];
export const SITE_LABELS: Record<Site, string> = {
  letterboxd: "Letterboxd",
  kinopoisk: "Kinopoisk",
  criticker: "Criticker",
  imdb: "IMDb",
  movielens: "MovieLens",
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

export function normalizeCritickerScore(score: number): number {
  requireFinite(score, "Criticker score");
  if (score < 0 || score > 100) {
    throw new RangeError(
      `Criticker score must be between 0 and 100, got ${score}`,
    );
  }
  return Math.min(10, Math.max(1, Math.round(score / 10)));
}

export function writeValue(site: Site, k: number): number {
  assertNormalized(k);
  switch (site) {
    case "letterboxd":
    case "movielens":
      return k / 2;
    case "criticker":
      return k * 10;
    case "imdb":
    case "kinopoisk":
      return k;
    default: {
      const neverSite: never = site;
      throw new RangeError(`unknown site: ${String(neverSite)}`);
    }
  }
}
