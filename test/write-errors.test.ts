import test from "node:test";
import assert from "node:assert/strict";
import type { SiteError } from "../src/errors.ts";
import {
  classifyNonJsonWrite,
  classifyWriteHttp,
} from "../src/sites/write-errors.ts";

function kindOf(error: SiteError | undefined): string | undefined {
  return error?.kind;
}

test("classifyWriteHttp lets 2xx through and classifies failures as stop/retry errors", () => {
  assert.equal(
    classifyWriteHttp({ status: 200, text: '{"result":true}' }, "Site"),
    undefined,
  );
  assert.equal(
    kindOf(classifyWriteHttp({ status: 500, text: "oops" }, "Site")),
    "network",
  );
  assert.equal(
    kindOf(
      classifyWriteHttp({ status: 503, text: "<html>down</html>" }, "Site"),
    ),
    "network",
  );
  assert.equal(
    kindOf(classifyWriteHttp({ status: 429, text: "slow" }, "Site")),
    "rate_limit",
  );
  assert.equal(
    kindOf(classifyWriteHttp({ status: 401, text: "login required" }, "Site")),
    "auth",
  );
  assert.equal(
    kindOf(
      classifyWriteHttp({ status: 403, text: "Just a moment..." }, "Site"),
    ),
    "challenge",
  );
  assert.equal(
    kindOf(classifyWriteHttp({ status: 403, text: "forbidden" }, "Site")),
    "auth",
  );
  assert.equal(
    kindOf(classifyWriteHttp({ status: 400, text: "bad request" }, "Site")),
    "rejected",
  );
});

test("classifyNonJsonWrite distinguishes challenge, login and generic HTML failures", () => {
  const challenge = classifyNonJsonWrite(
    { status: 200, text: "<html>Just a moment...</html>" },
    "Site",
  );
  assert.equal(challenge.kind, "challenge");

  const loginByText = classifyNonJsonWrite(
    { status: 200, text: '<html><form action="/login">Sign in</form></html>' },
    "Site",
  );
  assert.equal(loginByText.kind, "auth");

  const loginByUrl = classifyNonJsonWrite(
    {
      status: 200,
      text: "<html>anything</html>",
      url: "https://www.imdb.com/ap/signin",
    },
    "Site",
  );
  assert.equal(loginByUrl.kind, "auth");

  const generic = classifyNonJsonWrite(
    { status: 200, text: "<html><body>Maintenance</body></html>" },
    "Site",
  );
  assert.equal(generic.kind, "schema");
});
