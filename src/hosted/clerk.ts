import { createClerkClient } from "@clerk/backend";
import { verifyWebhook } from "@clerk/backend/webhooks";
import type { AuthService, AuthUser, WebhookEvent } from "./auth.ts";
import type { HostedEnv } from "./env.ts";

const clerkAuthCache = new WeakMap<HostedEnv, AuthService>();

export function createClerkAuth(env: HostedEnv): AuthService {
  const cached = clerkAuthCache.get(env);
  if (cached) return cached;
  const auth = buildClerkAuth(env);
  clerkAuthCache.set(env, auth);
  return auth;
}

function buildClerkAuth(env: HostedEnv): AuthService {
  const client = createClerkClient({
    secretKey: env.CLERK_SECRET_KEY,
    publishableKey: env.CLERK_PUBLISHABLE_KEY,
    ...(env.CLERK_JWT_KEY ? { jwtKey: env.CLERK_JWT_KEY } : {}),
  });

  return {
    async authenticate(request) {
      try {
        const state = await client.authenticateRequest(request, {
          acceptsToken: "session_token",
          authorizedParties: [env.APP_ORIGIN],
        });
        if (!state.isAuthenticated) return null;
        const auth = state.toAuth() as { userId?: unknown };
        return typeof auth.userId === "string" && auth.userId !== ""
          ? { userId: auth.userId }
          : null;
      } catch {
        return null;
      }
    },

    async getUser(userId): Promise<AuthUser> {
      try {
        const user = await client.users.getUser(userId);
        const primary =
          user.emailAddresses.find(
            (address) => address.id === user.primaryEmailAddressId,
          ) ?? user.emailAddresses[0];
        const out: AuthUser = { id: userId };
        if (primary?.emailAddress) out.email = primary.emailAddress;
        const name =
          [user.firstName, user.lastName].filter(Boolean).join(" ").trim() ||
          user.username ||
          "";
        if (name !== "") out.name = name;
        return out;
      } catch {
        return { id: userId };
      }
    },

    async verifyWebhook(request): Promise<WebhookEvent | null> {
      if (!env.CLERK_WEBHOOK_SIGNING_SECRET) return null;
      try {
        const event = await verifyWebhook(request, {
          signingSecret: env.CLERK_WEBHOOK_SIGNING_SECRET,
        });
        const raw = event as unknown as {
          type?: unknown;
          data?: { id?: unknown };
        };
        if (typeof raw.type !== "string") return null;
        const out: WebhookEvent = { type: raw.type };
        if (typeof raw.data?.id === "string" && raw.data.id !== "") {
          out.userId = raw.data.id;
        }
        return out;
      } catch {
        return null;
      }
    },
  };
}
