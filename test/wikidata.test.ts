import test from "node:test";
import assert from "node:assert/strict";
import { WikidataClient } from "../src/wikidata.ts";

interface Call {
  url: string;
  init: RequestInit;
  query: string;
}

function sparqlResponse(
  bindings: Array<Record<string, { value: string }>>,
): Response {
  return new Response(JSON.stringify({ results: { bindings } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("mapKinopoiskToImdb batches, dedupes and parses unambiguous forward mappings", async () => {
  const calls: Call[] = [];
  const fakeFetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    const body = new URLSearchParams(String(init?.body ?? ""));
    const query = body.get("query") ?? "";
    calls.push({ url: String(url), init: init ?? {}, query });
    if (query.includes('"10"') && query.includes('"20"')) {
      return sparqlResponse([
        {
          kp: { value: "10" },
          imdb: { value: "tt0000010" },
          tmdb: { value: "110" },
        },
        { kp: { value: "20" }, imdb: { value: "tt0000020" } },
      ]);
    }
    if (query.includes('"30"') && query.includes('"40"')) {
      return sparqlResponse([
        {
          kp: { value: "40" },
          imdb: { value: "tt0000040" },
          tmdb: { value: "140" },
        },
      ]);
    }
    return sparqlResponse([
      { kp: { value: "50" }, imdb: { value: "tt0000050" } },
    ]);
  }) as typeof fetch;

  const client = new WikidataClient({ fetchImpl: fakeFetch, chunkSize: 2 });
  const map = await client.mapKinopoiskToImdb([
    "10",
    "20",
    "30",
    "10",
    "40",
    "50",
  ]);
  assert.equal(calls.length, 3);
  assert.equal(calls[0]?.url, "https://query.wikidata.org/sparql");
  assert.equal(calls[0]?.init.method, "POST");
  const headers = calls[0]?.init.headers as Record<string, string>;
  assert.equal(headers.Accept, "application/sparql-results+json");
  assert.match(headers["User-Agent"] ?? "", /moviesync/i);
  assert.match(
    headers["Content-Type"] ?? "",
    /application\/x-www-form-urlencoded/,
  );
  assert.match(calls[0]?.query ?? "", /VALUES \?kp \{ "10" "20" \}/);
  assert.match(calls[1]?.query ?? "", /VALUES \?kp \{ "30" "40" \}/);
  assert.match(calls[2]?.query ?? "", /VALUES \?kp \{ "50" \}/);
  assert.match(calls[0]?.query ?? "", /wdt:P2603/);

  assert.deepEqual(map.get("10"), {
    imdbIds: ["tt0000010"],
    tmdbIds: ["110"],
    imdbId: "tt0000010",
    tmdbId: "110",
  });
  assert.deepEqual(map.get("20"), {
    imdbIds: ["tt0000020"],
    tmdbIds: [],
    imdbId: "tt0000020",
  });
  assert.deepEqual(map.get("40"), {
    imdbIds: ["tt0000040"],
    tmdbIds: ["140"],
    imdbId: "tt0000040",
    tmdbId: "140",
  });
  assert.deepEqual(map.get("50"), {
    imdbIds: ["tt0000050"],
    tmdbIds: [],
    imdbId: "tt0000050",
  });
  assert.equal(map.has("30"), false);
});

test("forward ambiguity never picks one IMDb ID and is independent of binding order", async () => {
  const orders = [
    [
      { kp: { value: "10" }, imdb: { value: "tt0000002" } },
      { kp: { value: "10" }, imdb: { value: "tt0000001" } },
      { kp: { value: "10" }, imdb: { value: "tt0000001" } },
      { kp: { value: "10" }, imdb: { value: "not-an-id" } },
    ],
    [
      { kp: { value: "10" }, imdb: { value: "tt0000001" } },
      { kp: { value: "10" }, imdb: { value: "tt0000002" } },
    ],
  ];
  for (const bindings of orders) {
    const fakeFetch = (async () => sparqlResponse(bindings)) as typeof fetch;
    const client = new WikidataClient({ fetchImpl: fakeFetch });
    const entry = (await client.mapKinopoiskToImdb(["10"])).get("10");
    assert.equal(entry?.imdbId, undefined);
    assert.deepEqual(entry, {
      imdbIds: ["tt0000001", "tt0000002"],
      tmdbIds: [],
    });
  }
});

test("mapImdbToKinopoisk returns multiple Kinopoisk IDs per IMDb ID", async () => {
  const calls: Call[] = [];
  const fakeFetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    const query =
      new URLSearchParams(String(init?.body ?? "")).get("query") ?? "";
    calls.push({ url: String(url), init: init ?? {}, query });
    assert.match(query, /VALUES \?imdb \{ "tt1" "tt2" \}/);
    return sparqlResponse([
      { imdb: { value: "tt1" }, kp: { value: "20" } },
      { imdb: { value: "tt1" }, kp: { value: "10" } },
      { imdb: { value: "tt2" }, kp: { value: "30" } },
    ]);
  }) as typeof fetch;

  const client = new WikidataClient({ fetchImpl: fakeFetch, chunkSize: 10 });
  const map = await client.mapImdbToKinopoisk(["tt1", "tt2", "tt1"]);
  assert.equal(calls.length, 1);
  assert.deepEqual(map.get("tt1"), ["10", "20"]);
  assert.deepEqual(map.get("tt2"), ["30"]);
  assert.equal(map.has("tt3"), false);
});

test("resolveImdbToKinopoisk gathers labels and publication years per candidate", async () => {
  const calls: Call[] = [];
  const fakeFetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    const query =
      new URLSearchParams(String(init?.body ?? "")).get("query") ?? "";
    calls.push({ url: String(url), init: init ?? {}, query });
    return sparqlResponse([
      {
        imdb: { value: "tt1" },
        kp: { value: "20" },
        title: { value: "Other" },
        pubdate: { value: "1999-01-01T00:00:00Z" },
      },
      {
        imdb: { value: "tt1" },
        kp: { value: "10" },
        title: { value: "Interstellar" },
        pubdate: { value: "2014-11-05T00:00:00Z" },
      },
      {
        imdb: { value: "tt1" },
        kp: { value: "10" },
        title: { value: "Интерстеллар" },
        pubdate: { value: "2014-11-06T00:00:00Z" },
      },
      {
        imdb: { value: "tt1" },
        kp: { value: "10" },
        title: { value: "Interstellar" },
      },
    ]);
  }) as typeof fetch;

  const client = new WikidataClient({ fetchImpl: fakeFetch, chunkSize: 10 });
  const map = await client.resolveImdbToKinopoisk(["tt1"]);
  assert.equal(calls.length, 1);
  assert.match(calls[0]?.query ?? "", /wdt:P577/);
  assert.match(calls[0]?.query ?? "", /rdfs:label/);
  assert.deepEqual(map.get("tt1"), [
    { kpId: "10", titles: ["Interstellar", "Интерстеллар"], years: [2014] },
    { kpId: "20", titles: ["Other"], years: [1999] },
  ]);
});

test("empty inputs make no requests", async () => {
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    throw new Error("should not be called");
  }) as typeof fetch;
  const client = new WikidataClient({ fetchImpl: fakeFetch });
  assert.equal((await client.mapKinopoiskToImdb([])).size, 0);
  assert.equal((await client.mapImdbToKinopoisk([])).size, 0);
  assert.equal((await client.resolveImdbToKinopoisk([])).size, 0);
  assert.equal(calls, 0);
});

test("malformed Wikidata responses throw", async () => {
  const fakeFetch = (async () =>
    new Response("not json", { status: 200 })) as typeof fetch;
  const client = new WikidataClient({ fetchImpl: fakeFetch });
  await assert.rejects(client.mapKinopoiskToImdb(["10"]));
  assert.throws(() => new WikidataClient({ chunkSize: 0 }));
});
