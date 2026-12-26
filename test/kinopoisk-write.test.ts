import test from "node:test";
import assert from "node:assert/strict";
import type { ChromeSession } from "../src/browser.ts";
import type { Config } from "../src/config.ts";
import { SiteError } from "../src/errors.ts";
import { createKinopoiskAdapter } from "../src/sites/kinopoisk.ts";
import { KP_VOTE_MUTATION } from "../src/sites/kinopoisk-query.ts";

const CONFIG: Config = {
  critickerUsername: "sample_criticker",
  imdbUserId: "ur12345678",
  kinopoiskUserId: "1234567",
  letterboxdUsername: "sample_user",
  movielensUsername: "sample_movielens",
  myshowsUsername: "sample_myshows",
};

function fakeWriteSession(reply: { status: number; text: string }): {
  session: ChromeSession;
  calls: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string;
  }[];
} {
  const calls: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string;
  }[] = [];
  const page = {
    url: () => "https://www.kinopoisk.ru/",
    evaluate: async (
      _fn: unknown,
      arg: {
        url: string;
        method?: string;
        headers?: Record<string, string>;
        body?: string;
      },
    ) => {
      calls.push({
        url: arg.url,
        method: arg.method ?? "GET",
        headers: arg.headers ?? {},
        body: arg.body ?? "",
      });
      return {
        status: reply.status,
        url: arg.url,
        contentType: "application/json",
        text: reply.text,
      };
    },
  };
  return {
    session: { ensureTab: async () => page } as unknown as ChromeSession,
    calls,
  };
}

test("Kinopoisk write uses the allowlisted MovieSetVote document and official request shape", async () => {
  const { session, calls } = fakeWriteSession({
    status: 200,
    text: JSON.stringify({
      data: { movie: { vote: { set: { error: null, status: true } } } },
    }),
  });
  await createKinopoiskAdapter().write(
    session,
    {
      site: "kinopoisk",
      imdbId: "tt2543164",
      nativeKey: "718811",
      filmId: "718811",
    },
    10,
    CONFIG,
  );
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.method, "POST");
  assert.equal(
    call.url,
    "https://graphql.kinopoisk.ru/graphql/?operationName=MovieSetVote",
  );
  assert.equal(call.headers["service-id"], "25");
  assert.equal(call.headers["source-id"], "1");
  assert.equal(call.headers["x-preferred-language"], "ru");
  assert.ok(call.headers["x-request-id"]);
  assert.ok(call.headers["x-search-request-id"]);
  assert.match(call.headers.traceparent ?? "", /^00-[0-9a-f]+-[0-9a-f]+-01$/);
  const body = JSON.parse(call.body) as {
    operationName: string;
    query: string;
    variables: Record<string, unknown>;
  };
  assert.equal(body.operationName, "MovieSetVote");
  assert.equal(body.query, KP_VOTE_MUTATION);
  assert.match(body.query, /__typename/);
  assert.deepEqual(body.variables, { movieId: 718811, rate: 10 });
});

test("Kinopoisk write reports GraphQL rejections without claiming success", async () => {
  const { session } = fakeWriteSession({
    status: 200,
    text: JSON.stringify({
      data: {
        movie: {
          vote: {
            set: { error: { message: "rate is too high" }, status: null },
          },
        },
      },
    }),
  });
  await assert.rejects(
    createKinopoiskAdapter().write(
      session,
      {
        site: "kinopoisk",
        imdbId: "tt2543164",
        nativeKey: "718811",
        filmId: "718811",
      },
      10,
      CONFIG,
    ),
    (error: unknown) =>
      error instanceof SiteError &&
      error.kind === "rejected" &&
      /rate is too high/.test(error.message),
  );
});
