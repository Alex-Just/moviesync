import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createClerkAuth } from "../src/hosted/clerk.ts";
import type { HostedEnv } from "../src/hosted/env.ts";

process.env.CLERK_TELEMETRY_DISABLED = "1";

const ORIGIN = "https://movies.alexjust.xyz";
const FRONTEND = "https://clerk.example.test";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const JWT_KEY = publicKey.export({ type: "spki", format: "pem" }).toString();

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function makeEnv(overrides: Partial<HostedEnv> = {}): HostedEnv {
  const frontendHost = FRONTEND.replace(/^https:\/\//, "");
  return {
    DB: {} as HostedEnv["DB"],
    APP_ORIGIN: ORIGIN,
    CLERK_ACCOUNTS_URL: "https://accounts.example.test",
    CLERK_FRONTEND_API: FRONTEND,
    CLERK_PUBLISHABLE_KEY: `pk_test_${base64url(`${frontendHost}$`)}`,
    CLERK_SECRET_KEY: "sk_test_example",
    CLERK_JWT_KEY: JWT_KEY,
    ...overrides,
  };
}

function signSessionToken(
  headerOverrides: Record<string, unknown> = {},
  payloadOverrides: Record<string, unknown> = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = {
    alg: "RS256",
    typ: "JWT",
    cat: "cl_B7d4PD111AAA",
    ...headerOverrides,
  };
  const payload = {
    sub: "user_123",
    sid: "sess_123",
    iss: FRONTEND,
    azp: ORIGIN,
    iat: now,
    nbf: now,
    exp: now + 3600,
    ...payloadOverrides,
  };
  const input = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const signature = crypto
    .sign("RSA-SHA256", Buffer.from(input), privateKey)
    .toString("base64url");
  return `${input}.${signature}`;
}

function authRequest(token: string): Request {
  return new Request(`${ORIGIN}/api/me`, {
    headers: { authorization: `Bearer ${token}` },
  });
}

test("Clerk auth verifies production-style session JWTs and caches clients per env", async () => {
  const env = makeEnv();
  const auth = createClerkAuth(env);
  assert.equal(createClerkAuth(env), auth);

  assert.deepEqual(await auth.authenticate(authRequest(signSessionToken())), {
    userId: "user_123",
  });
  assert.equal(
    await auth.authenticate(
      authRequest(signSessionToken({}, { azp: "https://evil.example" })),
    ),
    null,
  );
  assert.equal(
    await auth.authenticate(
      authRequest(
        signSessionToken({}, { exp: Math.floor(Date.now() / 1000) - 7200 }),
      ),
    ),
    null,
  );
  assert.equal(
    await auth.authenticate(
      authRequest(signSessionToken({ cat: "cl_B7d4PD222AAA" })),
    ),
    null,
  );
  const tampered = signSessionToken();
  const last = tampered.at(-1) === "A" ? "B" : "A";
  assert.equal(
    await auth.authenticate(authRequest(`${tampered.slice(0, -1)}${last}`)),
    null,
  );
  assert.equal(
    await auth.authenticate(
      new Request(`${ORIGIN}/api/me`, {
        headers: { authorization: "Bearer bogus" },
      }),
    ),
    null,
  );
});

test("Clerk auth verifies Svix-signed webhooks and fails closed", async () => {
  const rawSecret = "test-webhook-secret";
  const signingSecret = `whsec_${Buffer.from(rawSecret).toString("base64")}`;
  const auth = createClerkAuth(
    makeEnv({ CLERK_WEBHOOK_SIGNING_SECRET: signingSecret }),
  );
  const body = JSON.stringify({
    type: "user.deleted",
    data: { id: "user_123" },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = crypto
    .createHmac("sha256", Buffer.from(rawSecret))
    .update(`msg_123.${timestamp}.${body}`)
    .digest("base64");
  const request = new Request(`${ORIGIN}/api/webhooks/clerk`, {
    method: "POST",
    headers: {
      "svix-id": "msg_123",
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${signature}`,
    },
    body,
  });
  assert.deepEqual(await auth.verifyWebhook(request), {
    type: "user.deleted",
    userId: "user_123",
  });

  const badSignature = new Request(`${ORIGIN}/api/webhooks/clerk`, {
    method: "POST",
    headers: {
      "svix-id": "msg_123",
      "svix-timestamp": timestamp,
      "svix-signature": "v1,AAAA",
    },
    body,
  });
  assert.equal(await auth.verifyWebhook(badSignature), null);

  const missingHeaders = new Request(`${ORIGIN}/api/webhooks/clerk`, {
    method: "POST",
    body,
  });
  assert.equal(await auth.verifyWebhook(missingHeaders), null);

  const noSecret = createClerkAuth(makeEnv());
  assert.equal(await noSecret.verifyWebhook(request), null);
});
