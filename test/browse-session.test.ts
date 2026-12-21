import test from "node:test";
import assert from "node:assert/strict";
import {
  ExistingChromeSession,
  type BrowseRunner,
} from "../src/browse-session.ts";
import { SiteError } from "../src/errors.ts";

const pageHtml = `<html><body>${"x".repeat(60010)}</body></html>`;
const bigText = `${"F".repeat(50000)}${"G".repeat(10000)}`;

function fakeBrowse(options: { connected?: boolean } = {}) {
  const calls: string[][] = [];
  let mode: "inline" | "large" = "inline";
  let contentOffset = 0;
  const run: BrowseRunner = async (args) => {
    calls.push(args);
    const [cmd] = args;
    if (cmd === "status")
      return {
        connected: options.connected ?? true,
        nextStep: "run browse install",
      };
    if (cmd === "tabs" && args[1] === "new")
      return { tab: 1, id: args[args.indexOf("--id") + 1] };
    if (cmd === "tabs" && args[1] === "close") return { closed: [1] };
    if (cmd === "navigate") return { url: args[3], navigated: true };
    if (cmd === "eval") {
      const expression = args[2] ?? "";
      if (expression === "document.title") return "Test Title";
      if (expression.startsWith("({ ready: document.readyState, len:")) {
        return { ready: "complete", len: pageHtml.length };
      }
      if (
        expression.startsWith(
          "(() => { const html = document.documentElement.outerHTML; globalThis.__moviesyncContent = html;",
        )
      ) {
        contentOffset = 0;
        return { len: pageHtml.length };
      }
      if (
        expression.startsWith(
          "(() => { const s = globalThis.__moviesyncContent;",
        )
      ) {
        const part = pageHtml.slice(contentOffset, contentOffset + 50000);
        contentOffset += 50000;
        return part;
      }
      if (
        expression ===
        "delete globalThis.__moviesyncContent; delete globalThis.__moviesyncOffset;"
      )
        return true;
      if (expression.startsWith("(() => { const person = globalThis.person;"))
        return { loggedIn: true, username: "sample_user" };
      if (
        expression.startsWith(
          "(() => { try { const token = globalThis.supermodelCSRF;",
        )
      )
        return "test-csrf";
      const fetchSlice = expression.match(
        /^globalThis\.__moviesyncFetches\["fetch-key"\]\.slice\((\d+), (\d+)\)$/,
      );
      if (fetchSlice)
        return bigText.slice(Number(fetchSlice[1]), Number(fetchSlice[2]));
      if (
        expression.startsWith(
          'delete globalThis.__moviesyncFetches["fetch-key"]',
        )
      )
        return true;
      if (expression.includes("fetch(input.url")) {
        if (mode === "inline") {
          return {
            status: 200,
            url: "https://example.test/api",
            contentType: "application/json",
            contentDisposition: 'attachment; filename="x.csv"',
            len: 5,
            text: "hello",
          };
        }
        return {
          status: 201,
          url: "https://example.test/big",
          contentType: "text/html",
          contentDisposition: "",
          len: bigText.length,
          key: "fetch-key",
        };
      }
      throw new Error(
        `unexpected eval expression: ${expression.slice(0, 120)}`,
      );
    }
    throw new Error(`unexpected browse args: ${args.join(" ")}`);
  };
  return {
    run,
    calls,
    setMode(next: "inline" | "large") {
      mode = next;
    },
  };
}

test("ExistingChromeSession requires a connected browse extension", async () => {
  const fake = fakeBrowse({ connected: false });
  await assert.rejects(
    ExistingChromeSession.open({ run: fake.run }),
    (error: unknown) =>
      error instanceof SiteError &&
      error.kind === "auth" &&
      /browse install/.test(error.message),
  );
  const ok = await ExistingChromeSession.open({ run: fakeBrowse().run });
  await ok.close();
});

test("pageFor, ensureTab, title/content chunking, newPage and group cleanup", async () => {
  const fake = fakeBrowse();
  const session = await ExistingChromeSession.open({
    group: "test-group",
    run: fake.run,
  });
  const page = await session.pageFor("imdb", "https://example.test/a");
  assert.equal(page.url(), "https://example.test/a");
  assert.equal(await page.title(), "Test Title");
  assert.equal(await page.content(), pageHtml);
  const newCalls = fake.calls.filter(
    (call) => call[0] === "tabs" && call[1] === "new",
  );
  assert.deepEqual(newCalls[0], [
    "tabs",
    "new",
    "--id",
    "moviesync-imdb",
    "--url",
    "about:blank",
    "--group",
    "test-group",
    "--keepOpen",
  ]);
  const navCount = fake.calls.filter((call) => call[0] === "navigate").length;
  await session.ensureTab("imdb", "https://example.test/b");
  assert.equal(
    fake.calls.filter((call) => call[0] === "navigate").length,
    navCount,
  );
  const other = await session.ensureTab("imdb", "https://other.test/c");
  assert.equal(other.url(), "https://other.test/c");
  assert.equal(
    fake.calls.filter((call) => call[0] === "navigate").length,
    navCount + 1,
  );

  const extra = await session.newPage("https://example.test/new");
  assert.equal(extra.tab, "moviesync-tmp-1");
  assert.equal(extra.url(), "https://example.test/new");

  await session.close();
  assert.ok(
    fake.calls.some(
      (call) => call.join(" ") === "tabs close --group test-group",
    ),
  );
});

test("evaluateFixed uses fixed page expressions and remoteFetch chunks large responses", async () => {
  const fake = fakeBrowse();
  const session = await ExistingChromeSession.open({ run: fake.run });
  const page = await session.pageFor("criticker", "https://example.test/");

  assert.deepEqual(await page.evaluateFixed("letterboxdIdentity"), {
    loggedIn: true,
    username: "sample_user",
  });
  assert.equal(await page.evaluateFixed("letterboxdCsrf"), "test-csrf");
  await assert.rejects(
    async () => page.evaluate((value: number) => value + 1, 41),
    /only supports remote fetch evaluation/,
  );

  const payload = {
    url: "https://example.test/api",
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  };
  const fetchFn = (async (input: unknown) => input) as unknown as (
    ...args: never[]
  ) => unknown;
  fake.setMode("inline");
  const inline = (await page.evaluate(fetchFn, payload)) as Record<
    string,
    unknown
  >;
  assert.equal(inline.status, 200);
  assert.equal(inline.text, "hello");
  assert.equal(inline.contentDisposition, 'attachment; filename="x.csv"');

  fake.setMode("large");
  const large = (await page.evaluate(fetchFn, payload)) as Record<
    string,
    unknown
  >;
  assert.equal(large.status, 201);
  assert.equal(large.text, bigText);
  assert.equal(large.text, bigText);
  assert.ok(
    fake.calls.some((call) =>
      call[2]?.startsWith('delete globalThis.__moviesyncFetches["fetch-key"]'),
    ),
  );
  await session.close();
});
