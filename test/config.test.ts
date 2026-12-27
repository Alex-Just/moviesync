import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, resolvePaths } from "../src/config.ts";

const tmp = mkdtempSync(path.join(os.tmpdir(), "moviesync-config-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

test("loadConfig reads and validates the six handles", () => {
  const file = path.join(tmp, "config.json");
  writeFileSync(
    file,
    JSON.stringify({
      critickerUsername: "sample_criticker",
      imdbUserId: "ur12345678",
      kinopoiskUserId: "1234567",
      letterboxdUsername: "sample_user",
      movielensUsername: "sample_movielens",
      myshowsUsername: "sample_myshows",
    }),
  );
  const cfg = loadConfig(file);
  assert.equal(cfg.critickerUsername, "sample_criticker");
  assert.equal(cfg.imdbUserId, "ur12345678");
  assert.equal(cfg.kinopoiskUserId, "1234567");
  assert.equal(cfg.letterboxdUsername, "sample_user");
  assert.equal(cfg.movielensUsername, "sample_movielens");
  assert.equal(cfg.myshowsUsername, "sample_myshows");
});

test("loadConfig rejects malformed or incomplete files", () => {
  const bad = path.join(tmp, "bad.json");
  writeFileSync(bad, "{ not json");
  assert.throws(() => loadConfig(bad));
  for (const contents of [
    "[]",
    "{}",
    JSON.stringify({
      critickerUsername: "a",
      imdbUserId: "b",
      kinopoiskUserId: "abc",
      letterboxdUsername: "d",
      movielensUsername: "e",
      myshowsUsername: "f",
    }),
    JSON.stringify({
      critickerUsername: "a",
      imdbUserId: "b",
      kinopoiskUserId: "123",
      letterboxdUsername: "",
      movielensUsername: "e",
      myshowsUsername: "f",
    }),
    JSON.stringify({
      critickerUsername: 5,
      imdbUserId: "b",
      kinopoiskUserId: "123",
      letterboxdUsername: "d",
      movielensUsername: "e",
      myshowsUsername: "f",
    }),
    JSON.stringify({
      critickerUsername: "a",
      imdbUserId: "b",
      kinopoiskUserId: "123",
      letterboxdUsername: "d",
    }),
    JSON.stringify({
      critickerUsername: "a",
      imdbUserId: "b",
      kinopoiskUserId: "123",
      letterboxdUsername: "d",
      movielensUsername: "bad user",
      myshowsUsername: "f",
    }),
    JSON.stringify({
      critickerUsername: "a",
      imdbUserId: "b",
      kinopoiskUserId: "123",
      letterboxdUsername: "d",
      movielensUsername: "e",
      myshowsUsername: "bad user",
    }),
  ]) {
    writeFileSync(bad, contents);
    assert.throws(() => loadConfig(bad));
  }
});

test("resolvePaths derives data paths and honors overrides", () => {
  const home = path.join(tmp, "home");
  const paths = resolvePaths({
    home,
    env: { MOVIESYNC_CHROME_PATH: "/x/chrome" } as NodeJS.ProcessEnv,
  });
  assert.equal(paths.home, home);
  assert.equal(paths.profileDir, path.join(home, "chrome-profile"));
  assert.equal(paths.dbPath, path.join(home, "state.sqlite3"));
  assert.equal(paths.recsDbPath, path.join(home, "recs.sqlite3"));
  assert.equal(paths.lockPath, path.join(home, "sync.lock"));
  assert.equal(paths.runtimePath, path.join(home, "chrome.json"));
  assert.equal(paths.chromeLogPath, path.join(home, "chrome.log"));
  assert.equal(paths.chromePath, "/x/chrome");
  assert.equal(
    paths.configPath,
    path.resolve(import.meta.dirname, "..", "config.json"),
  );

  const defaultChrome = resolvePaths({ home, env: {} as NodeJS.ProcessEnv });
  assert.equal(
    defaultChrome.chromePath,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  );

  const custom = resolvePaths({
    home,
    config: "/x/my-config.json",
    env: {} as NodeJS.ProcessEnv,
  });
  assert.equal(custom.configPath, "/x/my-config.json");
});
