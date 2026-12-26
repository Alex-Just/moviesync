import test from "node:test";
import assert from "node:assert/strict";
import type { ChromeSession } from "../src/browser.ts";
import type { Config } from "../src/config.ts";
import { createKinopoiskAdapter } from "../src/sites/kinopoisk.ts";

const CONFIG: Config = {
  critickerUsername: "sample_criticker",
  imdbUserId: "ur12345678",
  kinopoiskUserId: "1234567",
  letterboxdUsername: "sample_user",
  movielensUsername: "sample_movielens",
  myshowsUsername: "sample_myshows",
};

function headerHtml(uid: string): string {
  return `<html><body><div class="prefix header-v4__user-bar suffix"><a href="/user/${uid}/movies/planned-to-watch/">watchlist</a></div></body></html>`;
}

function fakeSession(
  htmls: string[],
  url = "https://www.kinopoisk.ru/mykp/folders/3575/",
): { session: ChromeSession; navigations: number } {
  let navigations = 0;
  let index = 0;
  const session = {
    pageFor: async () => {
      const html = htmls[Math.min(index, htmls.length - 1)]!;
      index += 1;
      navigations += 1;
      return {
        url: () => url,
        title: async () => "Кинопоиск — Все фильмы планеты",
        waitForTimeout: async () => {},
        waitForLoadState: async () => {},
        content: async () => html,
      };
    },
  } as unknown as ChromeSession;
  return {
    session,
    get navigations() {
      return navigations;
    },
  };
}

test("Kinopoisk identity retries when the hydrated account header is not ready yet", async () => {
  const fake = fakeSession([
    "<html><body><div>loading profile…</div></body></html>",
    headerHtml("1234567"),
  ]);
  const result = await createKinopoiskAdapter().checkIdentity(
    fake.session,
    CONFIG,
  );
  assert.deepEqual(result, { ok: true, observed: "1234567" });
  assert.equal(fake.navigations, 2);
});

test("Kinopoisk identity fails closed on a persistent unreadable header and on a wrong account", async () => {
  const missing = fakeSession([
    "<html><body><div>loading profile…</div></body></html>",
  ]);
  const missingResult = await createKinopoiskAdapter().checkIdentity(
    missing.session,
    CONFIG,
  );
  assert.deepEqual(missingResult, { ok: false, reason: "unreadable" });
  assert.equal(missing.navigations, 3);

  const wrong = fakeSession([headerHtml("999")]);
  const wrongResult = await createKinopoiskAdapter().checkIdentity(
    wrong.session,
    CONFIG,
  );
  assert.deepEqual(wrongResult, {
    ok: false,
    reason: "wrong_account",
    observed: "999",
  });
  assert.equal(wrong.navigations, 1);
});
