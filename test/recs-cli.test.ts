import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { parseCliArgs, usage } from "../src/cli.ts";
import { UsageError } from "../src/errors.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

test("parseCliArgs parses recs refresh and serve with their options", () => {
  const refresh = parseCliArgs([
    "recs",
    "refresh",
    "--existing",
    "--home",
    "/x/h",
    "--config",
    "/x/c.json",
    "--verbose",
  ]);
  assert.equal(refresh.command, "recs");
  assert.equal(refresh.recsAction, "refresh");
  assert.equal(refresh.existing, true);
  assert.equal(refresh.home, "/x/h");
  assert.equal(refresh.config, "/x/c.json");
  assert.equal(refresh.verbose, true);
  assert.equal(refresh.port, undefined);
  assert.equal(refresh.yes, false);
  assert.equal(refresh.limit, undefined);

  const serve = parseCliArgs([
    "recs",
    "serve",
    "--port",
    "4311",
    "--home",
    "/x/h",
  ]);
  assert.equal(serve.command, "recs");
  assert.equal(serve.recsAction, "serve");
  assert.equal(serve.port, 4311);
  assert.equal(serve.home, "/x/h");
  assert.equal(serve.existing, false);
  assert.equal(serve.help, false);

  const defaultServe = parseCliArgs(["recs", "serve"]);
  assert.equal(defaultServe.recsAction, "serve");
  assert.equal(defaultServe.port, undefined);

  const commandHelp = parseCliArgs(["recs", "--help"]);
  assert.equal(commandHelp.command, "recs");
  assert.equal(commandHelp.help, true);
  assert.equal(commandHelp.recsAction, undefined);
  const actionHelp = parseCliArgs(["recs", "serve", "--help"]);
  assert.equal(actionHelp.recsAction, "serve");
  assert.equal(actionHelp.help, true);
  assert.equal(parseCliArgs(["recs", "refresh", "-h"]).recsAction, "refresh");

  const push = parseCliArgs([
    "recs",
    "push",
    "--server",
    "https://example.test",
    "--token",
    "msr_x",
  ]);
  assert.equal(push.command, "recs");
  assert.equal(push.recsAction, "push");
  assert.equal(push.server, "https://example.test");
  assert.equal(push.token, "msr_x");
  assert.equal(push.home, undefined);
  const pushHelp = parseCliArgs(["recs", "push", "-h"]);
  assert.equal(pushHelp.recsAction, "push");
  assert.equal(pushHelp.help, true);
});

test("parseCliArgs rejects invalid recs combinations and ports", () => {
  for (const argv of [
    ["recs"],
    ["recs", "bogus"],
    ["recs", "refresh", "--yes"],
    ["recs", "refresh", "--limit", "2"],
    ["recs", "refresh", "--port", "5000"],
    ["recs", "refresh", "extra"],
    ["recs", "serve", "--yes"],
    ["recs", "serve", "--limit", "2"],
    ["recs", "serve", "--verbose"],
    ["recs", "serve", "--existing"],
    ["recs", "serve", "--config", "config.json"],
    ["recs", "serve", "extra"],
    ["recs", "serve", "--port", "0"],
    ["recs", "serve", "--port", "65536"],
    ["recs", "serve", "--port", "abc"],
    ["recs", "serve", "--port", "-1"],
    ["recs", "serve", "--port", "4310.5"],
    ["recs", "push", "--yes"],
    ["recs", "push", "--limit", "1"],
    ["recs", "push", "--verbose"],
    ["recs", "push", "--existing"],
    ["recs", "push", "--config", "config.json"],
    ["recs", "push", "--port", "4000"],
    ["recs", "push", "extra"],
    ["recs", "serve", "--token", "msr_x"],
    ["recs", "refresh", "--server", "https://example.test"],
    ["check", "--port", "5000"],
    ["sync", "--port", "5000"],
    ["login", "--port", "5000"],
  ]) {
    assert.throws(() => parseCliArgs(argv), UsageError, JSON.stringify(argv));
  }
});

test("usage documents recs commands, port and data file", () => {
  const help = usage();
  for (const token of [
    "recs refresh",
    "recs serve",
    "recs push",
    "--server",
    "--token",
    "MOVIESYNC_RECS_TOKEN",
    "https://movies.alexjust.xyz",
    "--port <n>",
    "4310",
    "recs.sqlite3",
    "127.0.0.1",
  ]) {
    assert.ok(help.includes(token), token);
  }
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port =
        address !== null && typeof address === "object" ? address.port : 0;
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

function waitForExit(
  child: ChildProcess,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

async function waitUntil(
  condition: () => boolean,
  timeoutMs: number,
  describe: () => string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting: ${describe()}`);
}

test("moviesync recs serve starts without config or Chrome and serves UI + API", {
  timeout: 30000,
}, async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "moviesync-recs-cli-"));
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ["src/cli.ts", "recs", "serve", "--home", home, "--port", String(port)],
    {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        MOVIESYNC_CONFIG: path.join(home, "missing-config.json"),
      },
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const url = `http://127.0.0.1:${port}/`;
  let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  try {
    await waitUntil(
      () => stdout.includes(url),
      15000,
      () => `stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`,
    );
    assert.match(stdout, /Press Ctrl-C to stop/);

    const metaRes = await fetch(`${url}api/meta`);
    assert.equal(metaRes.status, 200);
    const meta = (await metaRes.json()) as {
      totalRecommendations: number;
      lastRefreshAt: string | null;
      sourceStatuses: unknown[];
    };
    assert.equal(meta.totalRecommendations, 0);
    assert.equal(meta.lastRefreshAt, null);
    assert.deepEqual(meta.sourceStatuses, []);

    const htmlRes = await fetch(url);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Moviesync/);
    const scriptRes = await fetch(`${url}app.js`);
    assert.equal(scriptRes.status, 200);

    assert.equal(existsSync(path.join(home, "recs.sqlite3")), true);
    assert.equal(existsSync(path.join(home, "state.sqlite3")), false);
    assert.equal(existsSync(path.join(home, "chrome.json")), false);
  } finally {
    const exitPromise = waitForExit(child);
    child.kill("SIGTERM");
    exit = await Promise.race([
      exitPromise,
      new Promise<undefined>((resolve) =>
        setTimeout(() => resolve(undefined), 8000),
      ),
    ]);
    if (exit === undefined) {
      child.kill("SIGKILL");
      await exitPromise;
    }
    rmSync(home, { recursive: true, force: true });
  }
  assert.equal(exit?.code, 0, `stderr=${stderr}`);
  assert.equal(exit?.signal, null);
});

test("moviesync recs serve exits 1 with a clear message when the port is taken", {
  timeout: 15000,
}, async () => {
  const port = await freePort();
  const blocker = net.createServer();
  await new Promise<void>((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(port, "127.0.0.1", () => resolve());
  });
  const home = mkdtempSync(path.join(os.tmpdir(), "moviesync-recs-cli-"));
  try {
    const child = spawn(
      process.execPath,
      ["src/cli.ts", "recs", "serve", "--home", home, "--port", String(port)],
      { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const result = await waitForExit(child);
    assert.equal(result.code, 1);
    assert.match(stderr, /Port \d+ is already in use; try --port <other>/);
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  }
});
