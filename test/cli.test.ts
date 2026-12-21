import test from "node:test";
import assert from "node:assert/strict";
import { parseCliArgs, usage } from "../src/cli.ts";
import { UsageError } from "../src/errors.ts";

test("parseCliArgs parses sync flags and limit", () => {
  const args = parseCliArgs(["sync", "--limit", "5", "--yes", "--verbose"]);
  assert.equal(args.command, "sync");
  assert.equal(args.limit, 5);
  assert.equal(args.yes, true);
  assert.equal(args.verbose, true);
  assert.equal(args.help, false);
});

test("parseCliArgs defaults check flags and accepts config/home", () => {
  const check = parseCliArgs(["check"]);
  assert.equal(check.command, "check");
  assert.equal(check.yes, false);
  assert.equal(check.verbose, false);
  assert.equal(check.limit, undefined);
  assert.equal(check.help, false);

  const login = parseCliArgs([
    "login",
    "--config",
    "/x/c.json",
    "--home",
    "/x/h",
  ]);
  assert.equal(login.command, "login");
  assert.equal(login.config, "/x/c.json");
  assert.equal(login.home, "/x/h");
  assert.equal(login.existing, false);

  const existing = parseCliArgs(["check", "--existing"]);
  assert.equal(existing.command, "check");
  assert.equal(existing.existing, true);
});

test("parseCliArgs handles help without a command", () => {
  assert.equal(parseCliArgs(["--help"]).help, true);
  assert.equal(parseCliArgs(["-h"]).help, true);
  assert.equal(parseCliArgs(["sync", "--help"]).help, true);
});

test("parseCliArgs rejects unknown commands and invalid combinations", () => {
  for (const argv of [
    [],
    ["bogus"],
    ["sync", "--limit", "0"],
    ["sync", "--limit", "abc"],
    ["sync", "--limit", "-2"],
    ["check", "--yes"],
    ["login", "--yes"],
    ["login", "--limit", "2"],
    ["sync", "extra"],
    ["sync", "--unknown"],
  ]) {
    assert.throws(() => parseCliArgs(argv), UsageError, JSON.stringify(argv));
  }
});

test("usage lists the commands and flags", () => {
  const help = usage();
  for (const token of [
    "login",
    "check",
    "sync",
    "--yes",
    "--limit",
    "--verbose",
    "--config",
    "--home",
    "--existing",
    "--help",
  ]) {
    assert.ok(help.includes(token), token);
  }
});
