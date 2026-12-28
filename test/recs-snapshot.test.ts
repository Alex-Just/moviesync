import test from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { RecsStore } from "../src/recs/db.ts";
import { SNAPSHOT_LIMITS } from "../src/recs/snapshot.ts";
import type { RecommendationRecord } from "../src/recs/types.ts";

function makeRecord(input: {
  id: string;
  title: string;
  year: number;
  kind?: "film" | "tv";
  rankScore: number;
}): RecommendationRecord {
  return {
    title: {
      id: input.id,
      imdbId: input.id,
      title: input.title,
      year: input.year,
      kind: input.kind ?? "film",
      genres: ["Drama"],
      plot: `Plot for ${input.title}`,
    },
    signals: {
      ml: {
        title: input.title,
        movieId: input.id,
        prediction: 4.5,
        fallback: 4.5,
        blend: 9,
        genres: [],
        plot: "",
      },
    },
    rankScore: input.rankScore,
    score: input.rankScore - 0.1,
    baseScore: input.rankScore - 0.2,
    sourceCount: 1,
    baseSourceCount: 1,
    updatedAt: "2026-12-27T12:00:00.000Z",
  };
}

function seedStore(): RecsStore {
  const store = new RecsStore(":memory:");
  for (const [id, title, year, kind] of [
    ["tt0000001", "Pick One", 1999, "film"],
    ["tt0000002", "Pick Two", 2020, "tv"],
    ["tt0000003", "Skipped Pick", 2001, "film"],
    ["tt0000004", "Rated Only", 2010, "film"],
  ] as const) {
    store.upsertTitle({ id, title, year, kind, genres: ["Drama"], plot: "" });
  }
  store.replaceRecommendations(
    [
      makeRecord({
        id: "tt0000001",
        title: "Pick One",
        year: 1999,
        rankScore: 9.5,
      }),
      makeRecord({
        id: "tt0000002",
        title: "Pick Two",
        year: 2020,
        kind: "tv",
        rankScore: 9.0,
      }),
      makeRecord({
        id: "tt0000003",
        title: "Skipped Pick",
        year: 2001,
        rankScore: 8.5,
      }),
    ],
    "2026-12-27T12:00:00.000Z",
  );
  store.replaceRatingsForSite(
    "imdb",
    [
      {
        titleId: "tt0000001",
        rawValue: "8",
        normalized: 8,
        siteKey: "tt0000001",
      },
      {
        titleId: "tt0000002",
        rawValue: "7",
        normalized: 7,
        siteKey: "tt0000002",
      },
    ],
    "2026-12-27T11:00:00.000Z",
  );
  store.replaceRatingsForSite(
    "letterboxd",
    [
      {
        titleId: "tt0000004",
        rawValue: "4.5",
        normalized: 9,
        siteKey: "rated-only",
      },
    ],
    "2026-12-27T11:00:00.000Z",
  );
  store.skipTitle("tt0000003", "2026-12-27T13:00:00.000Z");
  store.setMetaValue("last_refresh_at", "2026-12-27T12:00:00.000Z");
  store.setSourceStatus({
    task: "ratings:imdb",
    ok: false,
    lastAttemptAt: "2026-12-27T12:00:00.000Z",
    itemCount: 0,
    error: "x".repeat(400),
  });
  return store;
}

test("exportRecsSnapshot includes picks, rec-only ratings, skips, and sanitized meta", () => {
  const store = seedStore();
  try {
    const snapshot = store.exportRecsSnapshot("2026-12-28T00:00:00.000Z");
    assert.equal(snapshot.manifest.schemaVersion, 1);
    assert.equal(snapshot.manifest.generatedAt, "2026-12-28T00:00:00.000Z");
    assert.deepEqual(snapshot.manifest.counts, {
      recommendations: 3,
      ratings: 2,
      skips: 1,
    });
    assert.deepEqual(
      snapshot.recommendations.map((rec) => rec.title.id).sort(),
      ["tt0000001", "tt0000002", "tt0000003"],
    );
    assert.deepEqual(
      snapshot.ratings.map((rating) => `${rating.titleId}:${rating.site}`),
      ["tt0000001:imdb", "tt0000002:imdb"],
    );
    assert.ok(
      snapshot.ratings.every((rating) => rating.titleId !== "tt0000004"),
      "rated-only titles must not be uploaded",
    );
    assert.deepEqual(snapshot.skips, [
      { titleId: "tt0000003", skippedAt: "2026-12-27T13:00:00.000Z" },
    ]);
    assert.equal(snapshot.manifest.profile.totalTitles, 3);
    assert.equal(snapshot.manifest.profile.totalRatings, 3);
    assert.equal(snapshot.manifest.meta.totalTitles, 3);
    assert.equal(snapshot.manifest.meta.totalRatings, 3);
    assert.equal(
      snapshot.manifest.meta.lastRefreshAt,
      "2026-12-27T12:00:00.000Z",
    );
    assert.equal(
      snapshot.manifest.meta.recommendationsUpdatedAt,
      "2026-12-27T12:00:00.000Z",
    );
    assert.equal(snapshot.manifest.meta.sourceStatuses.length, 1);
    const status = snapshot.manifest.meta.sourceStatuses[0]!;
    assert.equal(status.ok, false);
    assert.equal(status.error?.length, 300);
    assert.ok(status.error?.startsWith("xxxx"));
    const serialized = JSON.stringify(snapshot);
    assert.ok(!serialized.includes("config.json"));
    assert.ok(!serialized.includes("recs.sqlite3"));
  } finally {
    store.close();
  }
});

test("exportRecsSnapshot rejects a local skip set above the sync limit", () => {
  const store = new RecsStore(":memory:");
  try {
    const raw = store as unknown as { db: DatabaseSync };
    const insertTitle = raw.db.prepare(
      "INSERT INTO titles(id, title, kind, genres, plot) VALUES(?, ?, 'film', '[]', '')",
    );
    const insertSkip = raw.db.prepare(
      "INSERT INTO skipped_titles(title_id, skipped_at) VALUES(?, ?)",
    );
    raw.db.exec("BEGIN");
    for (let i = 0; i < SNAPSHOT_LIMITS.maxSkips + 1; i += 1) {
      const id = `local:skip:${i}`;
      insertTitle.run(id, `Skipped ${i}`);
      insertSkip.run(id, "2026-12-27T13:00:00.000Z");
    }
    raw.db.exec("COMMIT");

    assert.throws(
      () => store.exportRecsSnapshot("2026-12-28T00:00:00.000Z"),
      /skips.*limit/i,
    );
  } finally {
    store.close();
  }
});
