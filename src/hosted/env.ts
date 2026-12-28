import type { D1Database } from "./d1.ts";

export interface HostedEnv {
  DB: D1Database;
  APP_ORIGIN: string;
  CLERK_ACCOUNTS_URL: string;
  CLERK_FRONTEND_API: string;
  CLERK_PUBLISHABLE_KEY: string;
  CLERK_SECRET_KEY: string;
  CLERK_JWT_KEY?: string;
  CLERK_WEBHOOK_SIGNING_SECRET?: string;
}
