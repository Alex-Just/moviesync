import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { BadRequestError } from "../recs/query-params.ts";
import { SnapshotValidationError } from "../recs/snapshot-validate.ts";
import type { AuthService } from "./auth.ts";
import type { HostedEnv } from "./env.ts";
import { HttpError } from "./errors.ts";
import { HOSTED_SECURITY_HEADERS, NO_STORE_HEADERS } from "./http.ts";

export interface HostedAppOptions {
  authFor: (env: HostedEnv) => AuthService;
  now?: () => Date;
}

type HostedBindings = {
  Bindings: HostedEnv;
  Variables: { userId: string; auth: AuthService };
};

type HostedContext = Context<HostedBindings>;

function applyHeaders(response: Response): Response {
  for (const [name, value] of Object.entries(HOSTED_SECURITY_HEADERS)) {
    response.headers.set(name, value);
  }
  for (const [name, value] of Object.entries(NO_STORE_HEADERS)) {
    response.headers.set(name, value);
  }
  return response;
}

function methodNotAllowed(c: HostedContext, allow: string): Response {
  c.header("allow", allow);
  return c.json({ error: "Method not allowed" }, 405);
}

export function createHostedApp(options: HostedAppOptions) {
  const app = new Hono<HostedBindings>();
  const authFor = options.authFor;

  app.use("*", async (c, next) => {
    await next();
    applyHeaders(c.res);
  });

  const attachAuth = async (
    c: HostedContext,
    next: () => Promise<void>,
  ): Promise<void> => {
    c.set("auth", authFor(c.env));
    await next();
  };
  app.use("/api/me", attachAuth);
  app.use("/api/me/*", attachAuth);

  app.get("/api/config", (c) =>
    c.json({
      hosted: true,
      accountsUrl: c.env.CLERK_ACCOUNTS_URL,
      clerkFrontendApi: c.env.CLERK_FRONTEND_API,
      clerkPublishableKey: c.env.CLERK_PUBLISHABLE_KEY,
    }),
  );
  app.all("/api/config", (c) => methodNotAllowed(c, "GET"));

  app.get("/api/health", (c) => c.json({ ok: true }));
  app.all("/api/health", (c) => methodNotAllowed(c, "GET"));

  app.notFound((c) => {
    return applyHeaders(c.json({ error: "Not found" }, 404));
  });

  app.onError((error, c) => {
    let status = 500;
    let message = "Internal server error";
    if (error instanceof HttpError) {
      status = error.status;
      message = error.message;
    } else if (
      error instanceof BadRequestError ||
      error instanceof SnapshotValidationError
    ) {
      status = 400;
      message = error.message;
    } else {
      console.error(
        `[hosted] request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return applyHeaders(
      c.json({ error: message }, status as ContentfulStatusCode),
    );
  });

  return app;
}
