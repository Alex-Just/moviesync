import type {
  DecadeStat,
  HistoryProfile,
  ProfileRatingInput,
  RecKind,
  RecSignals,
  ScoredTitle,
} from "./types.ts";

export const SITE_WEIGHTS = {
  ml: 1.0,
  cr: 0.9,
  kp: 0.9,
  imdb: 0.8,
  ms: 0.8,
} as const;

export const QUALITY_WEIGHT = 0.3;
export const HISTORY_WEIGHT = 0.15;
export const CONSENSUS_BONUS = 0.2;
export const LB_BONUS_STEP = 0.1;
export const LB_BONUS_MAX = 0.3;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Normalize an IMDb ID to `tt` plus at least seven digits. */
export function normalizeImdbId(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value).trim();
  const match = /^(?:tt)?(\d+)$/i.exec(text);
  if (!match) return undefined;
  const stripped = match[1]!.replace(/^0+/, "");
  if (stripped === "") return undefined;
  return `tt${stripped.padStart(7, "0")}`;
}

/** Accent/punctuation-insensitive key for cross-site title matching. */
export function normalizeTitle(value: string | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface HistoryAffinity {
  kind: RecKind;
  year?: number;
  profile: HistoryProfile;
}

/**
 * Smoothed average rating the user gave titles of the same kind and decade.
 * Returns undefined until at least three titles exist in that bucket.
 */
export function historyAffinityFor(
  profile: HistoryProfile | undefined,
  kind: RecKind,
  year: number | undefined,
): number | undefined {
  if (!profile || year === undefined || !Number.isFinite(year))
    return undefined;
  if (!finite(profile.overallAverage)) return undefined;
  const decade = Math.floor(year / 10) * 10;
  const bucket = profile.kindDecades.find(
    (entry) => entry.kind === kind && entry.decade === decade,
  );
  if (!bucket || bucket.count < 3) return undefined;
  const priorWeight = 5;
  const smoothed =
    (bucket.avg * bucket.count + profile.overallAverage * priorWeight) /
    (bucket.count + priorWeight);
  return clamp(smoothed, 1, 10);
}

export function scoreRecommendation(
  signals: RecSignals,
  history?: HistoryAffinity,
): ScoredTitle | null {
  let weighted = 0;
  let weightSum = 0;
  let baseSites = 0;

  const ml = signals.ml;
  if (ml) {
    const blend = finite(ml.blend)
      ? ml.blend
      : finite(ml.prediction) && finite(ml.fallback)
        ? (ml.prediction * 2 + ml.fallback * 2) / 2
        : finite(ml.prediction)
          ? ml.prediction * 2
          : undefined;
    if (blend !== undefined) {
      weighted += SITE_WEIGHTS.ml * clamp(blend, 0, 10);
      weightSum += SITE_WEIGHTS.ml;
      baseSites += 1;
    }
  }

  const cr = signals.cr;
  if (cr && finite(cr.psi)) {
    weighted += SITE_WEIGHTS.cr * clamp(cr.psi / 10, 0, 10);
    weightSum += SITE_WEIGHTS.cr;
    baseSites += 1;
  }

  const kp = signals.kp;
  if (kp && finite(kp.rank) && kp.rank >= 1) {
    const kpScore = clamp(10 - (2 * (kp.rank - 1)) / 49, 8, 10);
    weighted += SITE_WEIGHTS.kp * kpScore;
    weightSum += SITE_WEIGHTS.kp;
    baseSites += 1;
  }

  const imdb = signals.imdb;
  if (imdb && finite(imdb.rank) && imdb.rank >= 1) {
    const imdbScore = clamp(10 - (1.5 * (imdb.rank - 1)) / 11, 8.5, 10);
    weighted += SITE_WEIGHTS.imdb * imdbScore;
    weightSum += SITE_WEIGHTS.imdb;
    baseSites += 1;
  }

  const ms = signals.ms;
  if (ms && finite(ms.percent)) {
    weighted += SITE_WEIGHTS.ms * clamp(ms.percent / 10, 0, 10);
    weightSum += SITE_WEIGHTS.ms;
    baseSites += 1;
  }

  if (baseSites === 0 || weightSum === 0) return null;

  const qualityValues: number[] = [];
  if (ml && finite(ml.avg)) qualityValues.push(clamp(ml.avg * 2, 0, 10));
  if (kp && finite(kp.rating)) qualityValues.push(clamp(kp.rating, 0, 10));
  if (imdb && finite(imdb.rating))
    qualityValues.push(clamp(imdb.rating, 0, 10));
  if (ms && finite(ms.rating)) qualityValues.push(clamp(ms.rating * 2, 0, 10));
  const quality =
    qualityValues.length > 0
      ? qualityValues.reduce((sum, value) => sum + value, 0) /
        qualityValues.length
      : undefined;

  if (quality !== undefined) {
    weighted += QUALITY_WEIGHT * quality;
    weightSum += QUALITY_WEIGHT;
  }

  const historyScore = history?.profile
    ? historyAffinityFor(history.profile, history.kind, history.year)
    : undefined;
  if (historyScore !== undefined) {
    weighted += HISTORY_WEIGHT * historyScore;
    weightSum += HISTORY_WEIGHT;
  }

  const baseScore = weighted / weightSum;
  const consensus = CONSENSUS_BONUS * Math.max(0, baseSites - 1);
  const lb = signals.lb;
  const lbScore = lb && finite(lb.score) ? Math.max(0, lb.score) : 0;
  const lbBonus = LB_BONUS_STEP * Math.min(3, lbScore);
  const rankScore = baseScore + consensus + lbBonus;
  const sourceCount =
    baseSites + (signals.lb && (lb?.hits.length ?? 0) > 0 ? 1 : 0);
  const result: ScoredTitle = {
    rankScore,
    score: clamp(rankScore, 0, 10),
    baseScore,
    sourceCount,
    baseSourceCount: baseSites,
  };
  if (quality !== undefined) result.quality = quality;
  return result;
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Aggregate current per-site ratings into consolidated history facts. */
export function buildHistoryProfile(
  rows: ProfileRatingInput[],
): HistoryProfile {
  const titleMap = new Map<
    string,
    { values: number[]; kind?: string; year?: number }
  >();
  const siteStats = new Map<string, { sum: number; count: number }>();

  for (const row of rows) {
    if (!finite(row.normalized)) continue;
    let title = titleMap.get(row.titleId);
    if (!title) {
      title = { values: [] };
      titleMap.set(row.titleId, title);
    }
    title.values.push(row.normalized);
    if (!title.kind && row.kind) title.kind = row.kind;
    if (title.year === undefined && row.year !== undefined)
      title.year = row.year;

    let site = siteStats.get(row.site);
    if (!site) {
      site = { sum: 0, count: 0 };
      siteStats.set(row.site, site);
    }
    site.sum += row.normalized;
    site.count += 1;
  }

  const kindCounts = { film: 0, tv: 0, unknown: 0 };
  const distribution = new Map<number, number>();
  const decadeByKind = new Map<
    string,
    { kind: RecKind; decade: number; sum: number; count: number }
  >();
  const decadeAll = new Map<number, { sum: number; count: number }>();
  let titleAvgSum = 0;
  let titleYears = 0;

  for (const title of titleMap.values()) {
    const avg =
      title.values.reduce((sum, value) => sum + value, 0) / title.values.length;
    titleAvgSum += avg;
    titleYears += 1;

    const kind =
      title.kind === "film" || title.kind === "tv" ? title.kind : "unknown";
    kindCounts[kind] += 1;
    const bucket = clamp(Math.round(avg), 1, 10);
    distribution.set(bucket, (distribution.get(bucket) ?? 0) + 1);

    if (title.year !== undefined && Number.isFinite(title.year)) {
      const decade = Math.floor(title.year / 10) * 10;
      let all = decadeAll.get(decade);
      if (!all) {
        all = { sum: 0, count: 0 };
        decadeAll.set(decade, all);
      }
      all.sum += avg;
      all.count += 1;
      if (kind !== "unknown") {
        const key = `${kind}:${decade}`;
        let entry = decadeByKind.get(key);
        if (!entry) {
          entry = { kind, decade, sum: 0, count: 0 };
          decadeByKind.set(key, entry);
        }
        entry.sum += avg;
        entry.count += 1;
      }
    }
  }

  const decades: DecadeStat[] = [...decadeAll.entries()]
    .map(([decade, entry]) => ({
      decade,
      count: entry.count,
      avg: round(entry.sum / entry.count, 2),
    }))
    .sort((a, b) => a.decade - b.decade);

  const kindDecades: HistoryProfile["kindDecades"] = [...decadeByKind.values()]
    .map((entry) => ({
      kind: entry.kind,
      decade: entry.decade,
      count: entry.count,
      avg: round(entry.sum / entry.count, 2),
    }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.decade - b.decade);

  const siteCounts = [...siteStats.entries()]
    .map(([site, stat]) => ({
      site: site as HistoryProfile["siteCounts"][number]["site"],
      count: stat.count,
      average: stat.count > 0 ? round(stat.sum / stat.count, 2) : undefined,
    }))
    .sort((a, b) => b.count - a.count || a.site.localeCompare(b.site));

  const profile: HistoryProfile = {
    totalTitles: titleMap.size,
    totalRatings: rows.length,
    siteCounts,
    kindCounts,
    ratingDistribution: Array.from({ length: 10 }, (_, index) => ({
      score: index + 1,
      count: distribution.get(index + 1) ?? 0,
    })),
    decades,
    kindDecades,
  };
  if (titleYears > 0)
    profile.overallAverage = round(titleAvgSum / titleYears, 2);
  return profile;
}
