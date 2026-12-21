import test from "node:test";
import assert from "node:assert/strict";
import { SiteError } from "../src/errors.ts";
import { fetchWithRetry, retryAfterMs } from "../src/net.ts";

test("retryAfterMs parses numeric seconds and caps at 15 seconds", () => {
  const res = (value?: string) =>
    new Response("x", {
      headers: value === undefined ? {} : { "retry-after": value },
    });
  assert.equal(retryAfterMs(res("2")), 2000);
  assert.equal(retryAfterMs(res("0")), 0);
  assert.equal(retryAfterMs(res("100")), 15000);
  assert.equal(retryAfterMs(res("soon")), undefined);
  assert.equal(retryAfterMs(res()), undefined);
});

test("fetchWithRetry retries 500 and 429 then returns the successful response", async () => {
  const calls: string[] = [];
  const sleeps: number[] = [];
  const queue = [
    new Response("err", { status: 500 }),
    new Response("slow", { status: 429, headers: { "retry-after": "2" } }),
    new Response("ok", { status: 200 }),
  ];
  const fakeFetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return queue.shift()!;
  }) as typeof fetch;

  const res = await fetchWithRetry(
    "https://example.test/api",
    {},
    {
      fetchImpl: fakeFetch,
      baseDelayMs: 500,
      sleep: async (ms) => void sleeps.push(ms),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "ok");
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [500, 2000]);
});

test("fetchWithRetry returns non-retryable 4xx immediately", async () => {
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  const res = await fetchWithRetry(
    "https://example.test/x",
    {},
    { fetchImpl: fakeFetch, sleep: async () => {} },
  );
  assert.equal(res.status, 404);
  assert.equal(calls, 1);
});

test("fetchWithRetry throws rate_limit after retries are exhausted on 503", async () => {
  let calls = 0;
  const sleeps: number[] = [];
  const fakeFetch = (async () => {
    calls += 1;
    return new Response("down", { status: 503 });
  }) as typeof fetch;
  await assert.rejects(
    fetchWithRetry(
      "https://example.test/down",
      {},
      {
        fetchImpl: fakeFetch,
        retries: 2,
        baseDelayMs: 10,
        sleep: async (ms) => void sleeps.push(ms),
        label: "TestSite",
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof SiteError);
      assert.equal(error.kind, "rate_limit");
      assert.match(error.message, /TestSite/);
      assert.match(error.message, /503/);
      return true;
    },
  );
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [10, 20]);
});

test("fetchWithRetry throws network SiteError when fetch keeps rejecting", async () => {
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    throw new TypeError("connection refused");
  }) as typeof fetch;
  await assert.rejects(
    fetchWithRetry(
      "https://example.test/x",
      {},
      {
        fetchImpl: fakeFetch,
        retries: 1,
        baseDelayMs: 1,
        sleep: async () => {},
      },
    ),
    (error: unknown) => error instanceof SiteError && error.kind === "network",
  );
  assert.equal(calls, 2);
});
