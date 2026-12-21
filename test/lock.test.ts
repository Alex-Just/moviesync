import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { acquireRunLock } from "../src/lock.ts";
import { SiteError } from "../src/errors.ts";

const tmp = mkdtempSync(path.join(os.tmpdir(), "moviesync-lock-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

test("acquireRunLock creates the lock and blocks a second live holder", () => {
  const home = path.join(tmp, "home-a");
  const lock = acquireRunLock(home);
  assert.equal(lock.path, path.join(home, "sync.lock"));
  assert.equal(existsSync(lock.path), true);
  const content = JSON.parse(readFileSync(lock.path, "utf8")) as {
    pid: number;
    startedAt: string;
  };
  assert.equal(content.pid, process.pid);
  assert.ok(content.startedAt.length > 0);

  assert.throws(
    () => acquireRunLock(home),
    (error: unknown) => {
      assert.ok(error instanceof SiteError);
      assert.equal(error.kind, "rejected");
      assert.match(error.message, new RegExp(`pid ${process.pid}`));
      return true;
    },
  );
  lock.release();
  assert.equal(existsSync(lock.path), false);
  lock.release();
});

test("acquireRunLock replaces a stale lock whose process is gone", () => {
  const home = path.join(tmp, "home-b");
  const lockPath = path.join(home, "sync.lock");
  mkdirSync(home, { recursive: true });
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: 999_999_999, startedAt: "2020-01-01T00:00:00.000Z" }),
  );
  const lock = acquireRunLock(home);
  const content = JSON.parse(readFileSync(lock.path, "utf8")) as {
    pid: number;
  };
  assert.equal(content.pid, process.pid);
  lock.release();
});

test("acquireRunLock replaces a corrupt lock file", () => {
  const home = path.join(tmp, "home-c");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "sync.lock"), "not json");
  const lock = acquireRunLock(home);
  assert.equal(lock.pid, process.pid);
  lock.release();
});
