import { SiteError } from "../errors.ts";

export interface MyshowsShowStatus {
  showId: string;
  rating: number;
}

export interface MyshowsShowDetail {
  showId: string;
  imdbId?: string;
  title?: string;
  originalTitle?: string;
  year?: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function normalizeMyshowsImdbId(value: unknown): string | undefined {
  let digits: string | undefined;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    digits = String(value);
  } else if (typeof value === "string") {
    const match = /^(?:tt)?(\d+)$/i.exec(value.trim());
    if (match) digits = match[1];
  }
  if (!digits) return undefined;
  const stripped = digits.replace(/^0+/, "");
  if (stripped === "") return undefined;
  return `tt${stripped.padStart(7, "0")}`;
}

function parsePositiveId(value: unknown, label: string): string {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value) && value !== "0") {
    return value;
  }
  throw new SiteError("schema", `${label} has an invalid id`);
}

export function parseMyshowsShowStatuses(result: unknown): MyshowsShowStatus[] {
  if (!Array.isArray(result)) {
    throw new SiteError(
      "schema",
      "MyShows profile.ShowStatuses result is not an array",
    );
  }
  return result.map((raw) => {
    const item = asRecord(raw);
    if (!item) {
      throw new SiteError(
        "schema",
        "MyShows show status entry is not an object",
      );
    }
    const showId = parsePositiveId(
      item.showId ?? item.id,
      "MyShows show status",
    );
    let rating = 0;
    if (item.rating !== undefined && item.rating !== null) {
      if (
        typeof item.rating !== "number" ||
        !Number.isInteger(item.rating) ||
        item.rating < 0 ||
        item.rating > 5
      ) {
        throw new SiteError(
          "schema",
          `MyShows show ${showId} has an invalid rating ${String(item.rating)}`,
        );
      }
      rating = item.rating;
    }
    return { showId, rating };
  });
}

export function parseMyshowsShowDetail(result: unknown): MyshowsShowDetail {
  const show = asRecord(result);
  if (!show) {
    throw new SiteError(
      "schema",
      "MyShows show details result is not an object",
    );
  }
  const showId = parsePositiveId(show.id, "MyShows show detail");
  const imdbFromUrl =
    typeof show.imdbUrl === "string"
      ? /\/title\/(tt\d+)/i.exec(show.imdbUrl)?.[1]
      : undefined;
  const imdbId =
    normalizeMyshowsImdbId(show.imdbId) ?? normalizeMyshowsImdbId(imdbFromUrl);
  const detail: MyshowsShowDetail = { showId };
  if (imdbId) detail.imdbId = imdbId;
  if (typeof show.title === "string" && show.title.trim() !== "") {
    detail.title = show.title.trim();
  }
  if (
    typeof show.titleOriginal === "string" &&
    show.titleOriginal.trim() !== ""
  ) {
    detail.originalTitle = show.titleOriginal.trim();
  }
  if (
    typeof show.year === "number" &&
    Number.isInteger(show.year) &&
    show.year > 1800
  ) {
    detail.year = show.year;
  }
  return detail;
}

export function extractMyshowsLogin(result: unknown): string | undefined {
  const profile = asRecord(result);
  const user = asRecord(profile?.user);
  const login = user?.login ?? profile?.login;
  return typeof login === "string" && login.trim() !== ""
    ? login.trim()
    : undefined;
}
