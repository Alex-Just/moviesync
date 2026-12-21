import test from "node:test";
import assert from "node:assert/strict";
import { isChallengeTitle } from "../src/browser.ts";

test("isChallengeTitle recognizes Cloudflare and IMDb human checks", () => {
  for (const title of [
    "Just a moment...",
    "Let's confirm you are human",
    "Verifying you are human. This may take a few seconds.",
    "Attention Required! | Cloudflare",
    "Security verification",
  ]) {
    assert.equal(isChallengeTitle(title), true, title);
  }
});

test("isChallengeTitle ignores ordinary titles", () => {
  for (const title of [
    "Letterboxd",
    "Your Ratings at Criticker",
    "Tu historial de puntuaciones",
    "",
  ]) {
    assert.equal(isChallengeTitle(title), false, title);
  }
});
