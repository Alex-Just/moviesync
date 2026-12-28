import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCommitBody,
  parseCriteriaBody,
  parseSnapshotBatch,
  parseSnapshotManifest,
  parseTokenCreateBody,
  SnapshotValidationError,
} from "../src/recs/snapshot-validate.ts";
import type { RecsSnapshot, SnapshotManifest } from "../src/recs/snapshot.ts";

function sampleSnapshot(): RecsSnapshot {
  const manifest: SnapshotManifest = {
    schemaVersion: 1,
    generatedAt: "2026-12-28T00:00:00.000Z",
    counts: { recommendations: 1, ratings: 1, skips: 1 },
    meta: {
      totalTitles: 10,
      totalRatings: 20,
      lastRefreshAt: "2026-12-27T12:00:00.000Z",
      recommendationsUpdatedAt: "2026-12-27T12:00:00.000Z",
      sourceStatuses: [
        {
          task: "ratings:imdb",
          ok: true,
          lastAttemptAt: "2026-12-27T12:00:00.000Z",
          lastSuccessAt: "2026-12-27T12:00:00.000Z",
          itemCount: 5,
        },
      ],
    },
    profile: {
      totalTitles: 3,
      totalRatings: 3,
      overallAverage: 8,
      siteCounts: [{ site: "imdb", count: 3, average: 8 }],
      kindCounts: { film: 3, tv: 0, unknown: 0 },
      ratingDistribution: [{ score: 8, count: 3 }],
      decades: [{ decade: 1990, count: 3, avg: 8 }],
      kindDecades: [{ kind: "film", decade: 1990, count: 3, avg: 8 }],
    },
  };
  return {
    manifest,
    recommendations: [
      {
        title: {
          id: "tt0000001",
          imdbId: "tt0000001",
          title: "Pick One",
          originalTitle: "Original",
          year: 1999,
          kind: "film",
          genres: ["Drama"],
          plot: "Plot",
          posterUrl: "https://example.test/poster.jpg",
          runtime: 120,
          justwatchUrl: "https://www.justwatch.com/us/search?q=ignored",
          countries: ["США"],
        },
        signals: {
          ml: {
            title: "Pick One",
            movieId: "1",
            prediction: 4.5,
            fallback: 4.5,
            blend: 9,
            genres: [],
            plot: "",
          },
        },
        rankScore: 9.5,
        score: 9.4,
        baseScore: 9.2,
        quality: 8.8,
        sourceCount: 1,
        baseSourceCount: 1,
        updatedAt: "2026-12-27T12:00:00.000Z",
      },
    ],
    ratings: [
      {
        titleId: "tt0000001",
        site: "imdb",
        rawValue: "8",
        normalized: 8,
        observedAt: "2026-12-27T11:00:00.000Z",
      },
    ],
    skips: [{ titleId: "tt0000001", skippedAt: "2026-12-27T13:00:00.000Z" }],
  };
}

function roundTrip<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

test("snapshot validators accept exported pieces after a JSON round-trip", () => {
  const snapshot = sampleSnapshot();
  const manifest = parseSnapshotManifest(roundTrip(snapshot.manifest));
  assert.deepEqual(manifest, snapshot.manifest);

  const recBatch = parseSnapshotBatch({
    kind: "recommendations",
    items: roundTrip(snapshot.recommendations),
    ignored: true,
  });
  assert.equal(recBatch.kind, "recommendations");
  if (recBatch.kind === "recommendations") {
    assert.equal(recBatch.items.length, 1);
    assert.equal(recBatch.items[0]!.title.id, "tt0000001");
    assert.equal(recBatch.items[0]!.title.justwatchUrl, undefined);
    assert.equal(recBatch.items[0]!.title.countries, undefined);
    assert.equal(recBatch.items[0]!.baseSourceCount, 1);
  }

  const ratingBatch = parseSnapshotBatch({
    kind: "ratings",
    items: roundTrip(snapshot.ratings),
  });
  assert.equal(ratingBatch.kind, "ratings");
  if (ratingBatch.kind === "ratings") {
    assert.deepEqual(ratingBatch.items, snapshot.ratings);
  }

  const skipBatch = parseSnapshotBatch({
    kind: "skips",
    items: roundTrip(snapshot.skips),
  });
  assert.equal(skipBatch.kind, "skips");
  if (skipBatch.kind === "skips") {
    assert.deepEqual(skipBatch.items, snapshot.skips);
  }
});

test("parseSnapshotManifest rejects invalid manifests", () => {
  const base = sampleSnapshot().manifest;
  const badManifests: unknown[] = [
    { ...base, schemaVersion: 2 },
    {
      ...base,
      schemaVersion: 1,
      counts: { recommendations: 2001, ratings: 0, skips: 0 },
    },
    { ...base, counts: { recommendations: 1.5, ratings: 0, skips: 0 } },
    { ...base, counts: { recommendations: -1, ratings: 0, skips: 0 } },
    { ...base, generatedAt: "not-a-date" },
    { ...base, meta: { ...base.meta, totalTitles: -1 } },
    { ...base, meta: { ...base.meta, lastRefreshAt: 123 } },
    {
      ...base,
      meta: {
        ...base.meta,
        sourceStatuses: [
          { task: "x", ok: "yes", lastAttemptAt: "now", itemCount: 0 },
        ],
      },
    },
    { ...base, meta: { ...base.meta, sourceStatuses: "nope" } },
    { ...base, profile: null },
    { ...base, profile: [] },
    null,
  ];
  for (const candidate of badManifests) {
    assert.throws(
      () => parseSnapshotManifest(candidate),
      SnapshotValidationError,
      JSON.stringify(candidate)?.slice(0, 80),
    );
  }
});

test("parseSnapshotBatch enforces batch limits and row shapes", () => {
  const snapshot = sampleSnapshot();
  const validRec = snapshot.recommendations[0]!;
  const validRating = snapshot.ratings[0]!;
  const validSkip = snapshot.skips[0]!;

  assert.throws(
    () =>
      parseSnapshotBatch({
        kind: "recommendations",
        items: Array.from({ length: 101 }, () => validRec),
      }),
    SnapshotValidationError,
  );
  assert.throws(
    () => parseSnapshotBatch({ kind: "bogus", items: [] }),
    SnapshotValidationError,
  );
  assert.throws(() => parseSnapshotBatch(null), SnapshotValidationError);
  assert.throws(
    () =>
      parseSnapshotBatch({
        kind: "ratings",
        items: [{ ...validRating, site: "bogus" }],
      }),
    SnapshotValidationError,
  );
  assert.throws(
    () =>
      parseSnapshotBatch({
        kind: "ratings",
        items: [{ ...validRating, normalized: 11 }],
      }),
    SnapshotValidationError,
  );
  assert.throws(
    () =>
      parseSnapshotBatch({
        kind: "skips",
        items: Array.from({ length: 501 }, () => validSkip),
      }),
    SnapshotValidationError,
  );

  const badRecs: unknown[] = [
    { ...validRec, title: { ...validRec.title, kind: "bogus" } },
    { ...validRec, title: { ...validRec.title, id: "" } },
    { ...validRec, title: { ...validRec.title, plot: "p".repeat(10001) } },
    { ...validRec, score: Number.NaN },
    { ...validRec, score: null },
    { ...validRec, signals: { ml: "x".repeat(70000) } },
    { ...validRec, signals: { unknown: {} } },
    { ...validRec, signals: { kp: "not-an-object" } },
    {
      ...validRec,
      signals: {
        kp: {
          rank: 1,
          kpId: "1",
          title: "Pick One",
          countries: Array.from({ length: 51 }, () => "US"),
        },
      },
    },
    {
      ...validRec,
      signals: {
        ml: {
          title: "Pick One",
          movieId: "1",
          prediction: 4.5,
          fallback: 4.5,
          blend: 9,
          genres: Array.from({ length: 51 }, () => "Drama"),
          plot: "",
        },
      },
    },
    {
      ...validRec,
      signals: {
        lb: {
          slug: "pick-one",
          title: "Pick One",
          score: 1,
          hits: Array.from({ length: 101 }, () => ({})),
        },
      },
    },
    { ...validRec, title: null },
    { ...validRec, updatedAt: "u".repeat(41) },
  ];
  for (const item of badRecs) {
    assert.throws(
      () => parseSnapshotBatch({ kind: "recommendations", items: [item] }),
      SnapshotValidationError,
    );
  }
});

test("parseCriteriaBody validates and canonicalizes criteria", () => {
  assert.equal(parseCriteriaBody({ criteria: "" }), "");
  assert.equal(
    parseCriteriaBody({ criteria: "sort=title&limit=24&yearFrom=1990" }),
    "sort=title&limit=24&yearFrom=1990",
  );
  assert.throws(
    () => parseCriteriaBody({ criteria: "yearFrom=2020&yearTo=2010" }),
    SnapshotValidationError,
  );
  assert.throws(
    () => parseCriteriaBody({ criteria: "sort=bogus" }),
    SnapshotValidationError,
  );
  assert.throws(
    () => parseCriteriaBody({ criteria: `q=${"a".repeat(4097)}` }),
    SnapshotValidationError,
  );
  assert.throws(
    () => parseCriteriaBody({ criteria: 5 }),
    SnapshotValidationError,
  );
  assert.throws(() => parseCriteriaBody(null), SnapshotValidationError);
});

test("parseTokenCreateBody validates label and consent fields", () => {
  assert.deepEqual(parseTokenCreateBody({}), {
    label: "CLI token",
    consent: false,
  });
  assert.deepEqual(
    parseTokenCreateBody({ label: "Laptop", consent: true, consentVersion: 1 }),
    { label: "Laptop", consent: true, consentVersion: 1 },
  );
  assert.deepEqual(parseTokenCreateBody({ label: "   " }), {
    label: "CLI token",
    consent: false,
  });
  assert.throws(
    () => parseTokenCreateBody({ label: "x".repeat(61) }),
    SnapshotValidationError,
  );
  assert.throws(
    () => parseTokenCreateBody({ consent: "yes" }),
    SnapshotValidationError,
  );
  assert.throws(
    () => parseTokenCreateBody({ consentVersion: 1.5 }),
    SnapshotValidationError,
  );
  assert.throws(() => parseTokenCreateBody(null), SnapshotValidationError);
});

test("parseCommitBody accepts only plain objects", () => {
  assert.deepEqual(parseCommitBody({}), {});
  assert.deepEqual(parseCommitBody({ ignored: true }), {});
  assert.throws(() => parseCommitBody(null), SnapshotValidationError);
  assert.throws(() => parseCommitBody([]), SnapshotValidationError);
  assert.throws(() => parseCommitBody("x"), SnapshotValidationError);
});
