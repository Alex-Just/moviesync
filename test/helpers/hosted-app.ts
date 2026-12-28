import { createHostedApp } from "../../src/hosted/app.ts";
import type { AuthService, AuthUser } from "../../src/hosted/auth.ts";
import type { HostedEnv } from "../../src/hosted/env.ts";
import { createTestDb, type TestDb } from "./d1-sqlite.ts";

export const HOSTED_ORIGIN = "https://movies.alexjust.xyz";

export const DEFAULT_USERS: Record<string, AuthUser> = {
  user_alice: {
    id: "user_alice",
    email: "alice@example.test",
    name: "Alice Example",
  },
  user_bob: {
    id: "user_bob",
    email: "bob@example.test",
    name: "Bob Example",
  },
};

export function createFakeAuth(
  users: Record<string, AuthUser> = DEFAULT_USERS,
): AuthService {
  return {
    async authenticate(request) {
      const header = request.headers.get("authorization") ?? "";
      const match = /^Bearer\s+(.+)$/i.exec(header.trim());
      if (!match) return null;
      const token = match[1]!.trim();
      const userId = token.startsWith("user_") ? token : `user_${token}`;
      return users[userId] ? { userId } : null;
    },
    async getUser(userId) {
      return users[userId] ?? { id: userId };
    },
    async verifyWebhook(request) {
      const signature = request.headers.get("x-test-webhook-signature") ?? "";
      if (!signature.startsWith("valid:")) return null;
      const [, type, userId] = signature.split(":");
      if (!type) return null;
      await request.text().catch(() => "");
      const event: { type: string; userId?: string } = { type };
      if (userId) event.userId = userId;
      return event;
    },
  };
}

export interface HostedTestApp {
  app: ReturnType<typeof createHostedApp>;
  db: TestDb;
  sql: TestDb["sql"];
  auth: AuthService;
  env: HostedEnv;
  close(): void;
}

export function createHostedTestApp(
  options: { users?: Record<string, AuthUser>; now?: () => Date } = {},
): HostedTestApp {
  const db = createTestDb();
  const env: HostedEnv = {
    DB: db.db,
    APP_ORIGIN: HOSTED_ORIGIN,
    CLERK_ACCOUNTS_URL: "https://accounts.movies.alexjust.xyz",
    CLERK_FRONTEND_API: "https://clerk.movies.alexjust.xyz",
    CLERK_PUBLISHABLE_KEY: "pk_test_example",
    CLERK_SECRET_KEY: "sk_test_example",
    CLERK_JWT_KEY: "jwt-key-placeholder",
    CLERK_WEBHOOK_SIGNING_SECRET: "whsec_test_example",
  };
  const auth = createFakeAuth(options.users ?? DEFAULT_USERS);
  const app = createHostedApp({
    authFor: () => auth,
    ...(options.now ? { now: options.now } : {}),
  });
  return {
    app,
    db,
    sql: db.sql,
    auth,
    env,
    close: () => db.close(),
  };
}

export function hostedRequest(
  app: HostedTestApp["app"],
  env: HostedEnv,
  pathname: string,
  init: RequestInit = {},
): Promise<Response> {
  return Promise.resolve(
    app.fetch(new Request(`${HOSTED_ORIGIN}${pathname}`, init), env),
  );
}

export async function createSyncTokenViaApi(
  ctx: HostedTestApp,
  userToken = "alice",
): Promise<{ token: string; id: string }> {
  const res = await hostedRequest(ctx.app, ctx.env, "/api/me/tokens", {
    method: "POST",
    headers: clerkHeaders(userToken),
    body: JSON.stringify({
      label: "Sync test",
      consent: true,
      consentVersion: 1,
    }),
  });
  if (res.status !== 200) {
    throw new Error(`Failed to create sync token: HTTP ${res.status}`);
  }
  const payload = (await res.json()) as {
    token: string;
    item: { id: string };
  };
  return { token: payload.token, id: payload.item.id };
}

export function clerkHeaders(
  userToken: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    authorization: `Bearer ${userToken}`,
    "content-type": "application/json",
    origin: HOSTED_ORIGIN,
    "sec-fetch-site": "same-origin",
    ...extra,
  };
}
