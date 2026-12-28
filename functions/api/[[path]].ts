import { createHostedApp } from "../../src/hosted/app.ts";
import { createClerkAuth } from "../../src/hosted/clerk.ts";
import type { HostedEnv } from "../../src/hosted/env.ts";

interface PagesFunctionContext {
  request: Request;
  env: HostedEnv;
}

const app = createHostedApp({ authFor: createClerkAuth });

export function onRequest(
  context: PagesFunctionContext,
): Response | Promise<Response> {
  return app.fetch(context.request, context.env);
}
