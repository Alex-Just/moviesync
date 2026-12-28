import assert from "node:assert/strict";
import { RecsStore } from "../../src/recs/db.ts";
import type { RecsSnapshot } from "../../src/recs/snapshot.ts";
import type {
  RecommendationRecord,
  RecKind,
  RecSignals,
} from "../../src/recs/types.ts";
import type { HostedTestApp } from "./hosted-app.ts";
import { hostedRequest } from "./hosted-app.ts";

function mlSignal(
  title: string,
  avg: number,
  numRatings: number,
): NonNullable<RecSignals["ml"]> {
  return {
    title,
    movieId: title,
    prediction: 4.5,
    fallback: 4.5,
    blend: 9,
    avg,
    numRatings,
    genres: [],
    plot: "",
  };
}

function makeRecord(input: {
  id: string;
  title: string;
  year: number;
  kind?: RecKind;
  genres?: string[];
  signals: RecSignals;
  score: number;
  rankScore: number;
  quality?: number;
  sourceCount: number;
}): RecommendationRecord {
  return {
    title: {
      id: input.id,
      imdbId: input.id.startsWith("tt") ? input.id : undefined,
      title: input.title,
      year: input.year,
      kind: input.kind ?? "film",
      genres: input.genres ?? [],
      plot: `Plot for ${input.title}`,
      runtime: 100,
    },
    signals: input.signals,
    rankScore: input.rankScore,
    score: input.score,
    baseScore: input.rankScore - 0.2,
    quality: input.quality,
    sourceCount: input.sourceCount,
    baseSourceCount: input.sourceCount,
    updatedAt: "2026-12-27T12:00:00.000Z",
  };
}

export function makeFixtureStore(): RecsStore {
  const store = new RecsStore(":memory:");
  const records: RecommendationRecord[] = [
    makeRecord({
      id: "tt0000001",
      title: "The Matrix",
      year: 1999,
      genres: ["Science Fiction", "Action"],
      signals: {
        ml: mlSignal("The Matrix", 4.5, 5000),
        cr: { psi: 100 },
        imdb: {
          rank: 1,
          tt: "tt0000001",
          title: "The Matrix",
          rating: 8.7,
          votes: 2_000_000,
          genres: [],
        },
        kp: {
          rank: 1,
          kpId: "1",
          title: "The Matrix",
          rating: 8.5,
          countries: ["США", "Австралия"],
        },
      },
      score: 9.4,
      rankScore: 9.8,
      quality: 8.8,
      sourceCount: 4,
    }),
    makeRecord({
      id: "tt0000002",
      title: "Heat",
      year: 1995,
      genres: ["Crime", "Drama"],
      signals: {
        ml: mlSignal("Heat", 4.0, 800),
        kp: {
          rank: 2,
          kpId: "2",
          title: "Heat",
          rating: 8.3,
          countries: ["США"],
        },
        lb: {
          slug: "heat",
          title: "Heat",
          score: 2,
          hits: [
            {
              seed: "The Matrix",
              seedSlug: "matrix",
              rank: 1,
              slug: "heat",
              title: "Heat",
            },
          ],
        },
      },
      score: 9.1,
      rankScore: 9.3,
      quality: 8.3,
      sourceCount: 3,
    }),
    makeRecord({
      id: "tt0000003",
      title: "Dune: Part Two",
      year: 2024,
      genres: ["Science Fiction", "Adventure"],
      signals: {
        ml: mlSignal("Dune: Part Two", 4.3, 120000),
        imdb: {
          rank: 3,
          tt: "tt0000003",
          title: "Dune: Part Two",
          rating: 8.4,
          votes: 700_000,
          genres: [],
        },
        kp: {
          rank: 3,
          kpId: "3",
          title: "Dune: Part Two",
          rating: 8.0,
          countries: ["США", "Канада"],
        },
      },
      score: 8.7,
      rankScore: 9.0,
      quality: 8.4,
      sourceCount: 3,
    }),
    makeRecord({
      id: "tt0000004",
      title: "Planet Earth",
      year: 2006,
      kind: "tv",
      genres: ["Documentary"],
      signals: {
        ml: mlSignal("Planet Earth", 4.1, 3000),
        cr: { psi: 95 },
        ms: {
          rank: 1,
          percent: 96,
          showId: "show-1",
          title: "Planet Earth",
          rating: 9.0,
          voted: 5000,
          genres: [],
        },
      },
      score: 8.2,
      rankScore: 8.5,
      quality: 8.6,
      sourceCount: 3,
    }),
    makeRecord({
      id: "tt0000005",
      title: "Breaking Bad",
      year: 2008,
      kind: "tv",
      genres: ["Crime", "Drama", "Thriller"],
      signals: {
        kp: {
          rank: 4,
          kpId: "5",
          title: "Breaking Bad",
          rating: 9.2,
          countries: ["США"],
        },
        ms: {
          rank: 2,
          percent: 99,
          showId: "show-2",
          title: "Breaking Bad",
          rating: 9.5,
          voted: 120000,
          genres: [],
        },
        imdb: {
          rank: 2,
          tt: "tt0000005",
          title: "Breaking Bad",
          rating: 9.5,
          votes: 2_500_000,
          genres: [],
        },
      },
      score: 8.9,
      rankScore: 9.2,
      quality: 9.2,
      sourceCount: 3,
    }),
    makeRecord({
      id: "tt0000006",
      title: "Spirited Away",
      year: 2001,
      genres: ["Animation", "Fantasy"],
      signals: {
        cr: { psi: 88 },
        kp: {
          rank: 5,
          kpId: "6",
          title: "Spirited Away",
          rating: 8.1,
          countries: ["Япония"],
        },
        lb: {
          slug: "spirited-away",
          title: "Spirited Away",
          score: 1,
          hits: [
            {
              seed: "The Matrix",
              seedSlug: "matrix",
              rank: 2,
              slug: "spirited-away",
              title: "Spirited Away",
            },
          ],
        },
      },
      score: 7.8,
      rankScore: 8.1,
      quality: 8.1,
      sourceCount: 2,
    }),
  ];
  for (const record of records) {
    store.upsertTitle({
      id: record.title.id,
      imdbId: record.title.imdbId,
      kind: record.title.kind,
      title: record.title.title,
      year: record.title.year,
      genres: record.title.genres,
      plot: record.title.plot,
      posterUrl: record.title.posterUrl,
      runtime: record.title.runtime,
    });
  }
  store.upsertTitle({
    id: "tt0000009",
    imdbId: "tt0000009",
    kind: "film",
    title: "Rated Only",
    year: 2010,
    genres: ["Drama"],
    plot: "",
  });
  store.replaceRecommendations(records, "2026-12-27T12:00:00.000Z");
  store.replaceRatingsForSite(
    "imdb",
    [
      {
        titleId: "tt0000001",
        rawValue: "9",
        normalized: 9,
        siteKey: "tt0000001",
      },
      {
        titleId: "tt0000009",
        rawValue: "8",
        normalized: 8,
        siteKey: "tt0000009",
      },
    ],
    "2026-12-27T11:00:00.000Z",
  );
  store.replaceRatingsForSite(
    "letterboxd",
    [
      {
        titleId: "tt0000002",
        rawValue: "4.5",
        normalized: 9,
        siteKey: "heat",
      },
    ],
    "2026-12-27T11:00:00.000Z",
  );
  store.skipTitle("tt0000002", "2026-12-27T13:00:00.000Z");
  store.setMetaValue("last_refresh_at", "2026-12-27T12:00:00.000Z");
  store.setSourceStatus({
    task: "ratings:imdb",
    ok: true,
    lastAttemptAt: "2026-12-27T12:00:00.000Z",
    lastSuccessAt: "2026-12-27T12:00:00.000Z",
    itemCount: 2,
  });
  store.setSourceStatus({
    task: "feed:criticker",
    ok: false,
    lastAttemptAt: "2026-12-27T12:00:00.000Z",
    itemCount: 0,
    error: "Feed failed",
  });
  return store;
}

export function makeFixtureSnapshot(store?: RecsStore): RecsSnapshot {
  const ownStore = store === undefined;
  const active = store ?? makeFixtureStore();
  try {
    return active.exportRecsSnapshot("2026-12-28T00:00:00.000Z");
  } finally {
    if (ownStore) active.close();
  }
}

export async function seedActiveSnapshot(
  ctx: HostedTestApp,
  token: string,
  snapshot: RecsSnapshot,
): Promise<string> {
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  const startRes = await hostedRequest(ctx.app, ctx.env, "/api/sync/start", {
    method: "POST",
    headers,
    body: JSON.stringify(snapshot.manifest),
  });
  assert.equal(startRes.status, 200);
  const { uploadId } = (await startRes.json()) as { uploadId: string };
  const send = async (kind: string, items: unknown[]) => {
    if (items.length === 0) return;
    const res = await hostedRequest(
      ctx.app,
      ctx.env,
      `/api/sync/${uploadId}/batches`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ kind, items }),
      },
    );
    assert.equal(res.status, 200);
  };
  for (let index = 0; index < snapshot.recommendations.length; index += 100) {
    await send(
      "recommendations",
      snapshot.recommendations.slice(index, index + 100),
    );
  }
  for (let index = 0; index < snapshot.ratings.length; index += 500) {
    await send("ratings", snapshot.ratings.slice(index, index + 500));
  }
  for (let index = 0; index < snapshot.skips.length; index += 500) {
    await send("skips", snapshot.skips.slice(index, index + 500));
  }
  const commitRes = await hostedRequest(
    ctx.app,
    ctx.env,
    `/api/sync/${uploadId}/commit`,
    {
      method: "POST",
      headers,
      body: "{}",
    },
  );
  assert.equal(commitRes.status, 200);
  return uploadId;
}
