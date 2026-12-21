import test from "node:test";
import assert from "node:assert/strict";
import { parseCsv } from "../src/csv.ts";

test("parseCsv handles quotes, commas, newlines and doubled quotes", () => {
  assert.deepEqual(parseCsv('a,"b,c","line1\nline2","say ""hi"""\r\n1,2,3,4'), [
    ["a", "b,c", "line1\nline2", 'say "hi"'],
    ["1", "2", "3", "4"],
  ]);
});

test("parseCsv strips a BOM and supports LF-only and trailing newlines", () => {
  assert.deepEqual(parseCsv("\uFEFFa,b\n1,2\n"), [
    ["a", "b"],
    ["1", "2"],
  ]);
});

test("parseCsv rejects an unterminated quoted field", () => {
  assert.throws(() => parseCsv('a,"unterminated'));
});
