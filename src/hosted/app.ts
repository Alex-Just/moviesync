import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  parseActivePresetBody,
  parsePresetCreateBody,
  parsePresetUpdateBody,
} from "../recs/preset-validate.ts";
import { PRESET_LIMITS } from "../recs/presets.ts";
import {
  BadRequestError,
  parseRecommendationsQuery,
} from "../recs/query-params.ts";
import { SNAPSHOT_LIMITS } from "../recs/snapshot.ts";
import {
  SnapshotValidationError,
  parseCommitBody,
  parseCriteriaBody,
  parseSnapshotBatch,
  parseSnapshotManifest,
  parseTokenCreateBody,
} from "../recs/snapshot-validate.ts";
import type { AuthService } from "./auth.ts";
import type { HostedEnv } from "./env.ts";
import { HttpError } from "./errors.ts";
import {
  HOSTED_SECURITY_HEADERS,
  NO_STORE_HEADERS,
  assertJsonContentType,
  assertSameOriginJson,
  readBoundedJson,
  readBoundedText,
} from "./http.ts";
import {
  createSyncToken,
  getAccount,
  listSyncTokens,
  revokeSyncToken,
  saveCriteria,
  verifySyncToken,
  wipeUserData,
} from "./repo-accounts.ts";
import {
  assertHostedRecommendationQueryLimits,
  getActiveMeta,
  getActiveProfile,
  getActiveTitleDetail,
  listActiveSkipped,
  queryActiveRecommendations,
  skipActiveTitle,
  unskipActiveTitle,
} from "./repo-reads.ts";
import {
  applyPreset,
  clearActivePreset,
  createPreset,
  deletePreset,
  listPresets,
  updatePreset,
} from "./repo-presets.ts";
import { addUploadBatch, commitUpload, startUpload } from "./repo-sync.ts";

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

const PUBLIC_API_PATHS = new Set([
  "/api/config",
  "/api/health",
  "/api/webhooks/clerk",
]);

function assertValidCriteria(criteria: string): void {
  assertHostedRecommendationQueryLimits(
    parseRecommendationsQuery(new URLSearchParams(criteria)),
  );
}

async function loadTitleDetailWithRetry(
  db: HostedEnv["DB"],
  userId: string,
  id: string,
) {
  try {
    return await getActiveTitleDetail(db, userId, id);
  } catch (error) {
    console.error(
      `[hosted] title detail retry: ${error instanceof Error ? error.message : String(error)}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    return getActiveTitleDetail(db, userId, id);
  }
}

export function createHostedApp(options: HostedAppOptions) {
  const app = new Hono<HostedBindings>();
  const authFor = options.authFor;
  const nowIso = (): string =>
    (options.now ? options.now() : new Date()).toISOString();

  app.use("*", async (c, next) => {
    await next();
    applyHeaders(c.res);
  });

  const requireClerk = async (c: HostedContext, next: () => Promise<void>) => {
    const auth = authFor(c.env);
    c.set("auth", auth);
    const user = await auth.authenticate(c.req.raw);
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    c.set("userId", user.userId);
    await next();
  };
  const decodeTitleId = (pathname: string, suffix: string): string | null => {
    const prefix = "/api/titles/";
    if (!pathname.startsWith(prefix)) return null;
    const raw = suffix
      ? pathname.endsWith(suffix)
        ? pathname.slice(prefix.length, -suffix.length)
        : null
      : pathname.slice(prefix.length);
    if (raw === null || raw === "" || raw.includes("/")) return null;
    try {
      const id = decodeURIComponent(raw);
      if (id === "" || id.length > 300) {
        throw new BadRequestError("Invalid title id");
      }
      return id;
    } catch (error) {
      if (error instanceof BadRequestError) throw error;
      throw new BadRequestError("Invalid title id");
    }
  };

  const requireSyncToken = async (
    c: HostedContext,
    next: () => Promise<void>,
  ) => {
    const header = c.req.header("authorization") ?? "";
    const match = /^Bearer\s+(msr_[A-Za-z0-9_-]+)$/i.exec(header.trim());
    if (!match) {
      c.header("www-authenticate", "Bearer");
      return c.json({ error: "Unauthorized" }, 401);
    }
    const touch = c.req.method === "POST" && c.req.path === "/api/sync/start";
    const verified = await verifySyncToken(
      c.env.DB,
      match[1]!,
      nowIso(),
      touch,
    );
    if (!verified) {
      c.header("www-authenticate", "Bearer");
      return c.json({ error: "Unauthorized" }, 401);
    }
    c.set("userId", verified.userId);
    await next();
  };

  app.use("/api/*", async (c, next) => {
    const pathname = c.req.path;
    if (PUBLIC_API_PATHS.has(pathname)) {
      await next();
      return;
    }
    if (pathname === "/api/sync" || pathname.startsWith("/api/sync/")) {
      return requireSyncToken(c, next);
    }
    return requireClerk(c, next);
  });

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

  app.post("/api/webhooks/clerk", async (c) => {
    const raw = await readBoundedText(c.req.raw, 128 * 1024);
    const verifyRequest = new Request(
      `${c.env.APP_ORIGIN}/api/webhooks/clerk`,
      {
        method: "POST",
        headers: c.req.raw.headers,
        body: raw,
      },
    );
    const event = await authFor(c.env).verifyWebhook(verifyRequest);
    if (!event) throw new HttpError(400, "Invalid webhook");
    if (event.type === "user.deleted" && event.userId) {
      await wipeUserData(c.env.DB, event.userId);
    }
    return c.json({ received: true });
  });
  app.all("/api/webhooks/clerk", (c) => methodNotAllowed(c, "POST"));

  app.get("/api/me", async (c) => {
    const userId = c.get("userId");
    const [user, account, presets] = await Promise.all([
      c.get("auth").getUser(userId),
      getAccount(c.env.DB, userId),
      listPresets(c.env.DB, userId),
    ]);
    return c.json({
      user,
      criteria: account?.criteria ?? "",
      activePresetId: account?.activePresetId ?? null,
      presets,
      hasSnapshot: account?.activeUploadId != null,
      lastSyncAt: account?.lastSyncAt ?? null,
      syncConsentAt: account?.syncConsentAt ?? null,
      consentVersion: account?.consentVersion ?? null,
      requiredConsentVersion: SNAPSHOT_LIMITS.consentVersion,
    });
  });
  app.all("/api/me", (c) => methodNotAllowed(c, "GET"));

  app.put("/api/me/criteria", async (c) => {
    await assertSameOriginJson(c.req.raw, c.env.APP_ORIGIN);
    const body = await readBoundedJson(
      c.req.raw,
      SNAPSHOT_LIMITS.maxCriteriaLength + 1024,
    );
    const criteria = parseCriteriaBody(body);
    assertValidCriteria(criteria);
    await saveCriteria(c.env.DB, c.get("userId"), criteria, nowIso());
    return c.json({ criteria });
  });
  app.all("/api/me/criteria", (c) => methodNotAllowed(c, "PUT"));

  app.get("/api/me/presets", async (c) => {
    const userId = c.get("userId");
    const [presets, account] = await Promise.all([
      listPresets(c.env.DB, userId),
      getAccount(c.env.DB, userId),
    ]);
    return c.json({
      presets,
      activePresetId: account?.activePresetId ?? null,
    });
  });
  app.post("/api/me/presets", async (c) => {
    await assertSameOriginJson(c.req.raw, c.env.APP_ORIGIN);
    const body = await readBoundedJson(c.req.raw, 8192);
    const parsed = parsePresetCreateBody(body);
    assertValidCriteria(parsed.criteria);
    const preset = await createPreset(
      c.env.DB,
      c.get("userId"),
      parsed,
      nowIso(),
    );
    return c.json({ preset });
  });
  app.all("/api/me/presets", (c) => methodNotAllowed(c, "GET, POST"));

  app.put("/api/me/presets/:id", async (c) => {
    await assertSameOriginJson(c.req.raw, c.env.APP_ORIGIN);
    const id = c.req.param("id");
    if (!id || id.length > PRESET_LIMITS.maxPresetIdLength) {
      throw new HttpError(404, "Preset not found");
    }
    const body = await readBoundedJson(c.req.raw, 8192);
    const parsed = parsePresetUpdateBody(body);
    if (parsed.criteria !== undefined) {
      assertValidCriteria(parsed.criteria);
    }
    const preset = await updatePreset(
      c.env.DB,
      c.get("userId"),
      id,
      parsed,
      nowIso(),
    );
    if (!preset) throw new HttpError(404, "Preset not found");
    return c.json({ preset });
  });
  app.delete("/api/me/presets/:id", async (c) => {
    await assertSameOriginJson(c.req.raw, c.env.APP_ORIGIN);
    const id = c.req.param("id");
    if (!id || id.length > PRESET_LIMITS.maxPresetIdLength) {
      throw new HttpError(404, "Preset not found");
    }
    const result = await deletePreset(c.env.DB, c.get("userId"), id, nowIso());
    if (!result.deleted) throw new HttpError(404, "Preset not found");
    return c.json({
      deleted: true,
      activePresetId: result.activePresetId,
    });
  });
  app.all("/api/me/presets/:id", (c) => methodNotAllowed(c, "PUT, DELETE"));

  app.put("/api/me/active-preset", async (c) => {
    await assertSameOriginJson(c.req.raw, c.env.APP_ORIGIN);
    const body = await readBoundedJson(c.req.raw, 4096);
    const { presetId } = parseActivePresetBody(body);
    const result =
      presetId === null
        ? await clearActivePreset(c.env.DB, c.get("userId"), nowIso())
        : await applyPreset(c.env.DB, c.get("userId"), presetId, nowIso());
    return c.json(result);
  });
  app.all("/api/me/active-preset", (c) => methodNotAllowed(c, "PUT"));

  app.get("/api/me/tokens", async (c) => {
    const tokens = await listSyncTokens(c.env.DB, c.get("userId"));
    return c.json({ tokens });
  });
  app.post("/api/me/tokens", async (c) => {
    await assertSameOriginJson(c.req.raw, c.env.APP_ORIGIN);
    const body = await readBoundedJson(c.req.raw, 8192);
    const parsed = parseTokenCreateBody(body);
    const userId = c.get("userId");
    const account = await getAccount(c.env.DB, userId);
    const needsConsent =
      account?.syncConsentAt == null ||
      account?.consentVersion !== SNAPSHOT_LIMITS.consentVersion;
    if (
      needsConsent &&
      !(
        parsed.consent &&
        parsed.consentVersion === SNAPSHOT_LIMITS.consentVersion
      )
    ) {
      throw new HttpError(400, "Sync consent is required");
    }
    const result = await createSyncToken(
      c.env.DB,
      userId,
      parsed.label,
      needsConsent ? SNAPSHOT_LIMITS.consentVersion : null,
      nowIso(),
    );
    return c.json(result);
  });
  app.all("/api/me/tokens", (c) => methodNotAllowed(c, "GET, POST"));

  app.delete("/api/me/tokens/:id", async (c) => {
    await assertSameOriginJson(c.req.raw, c.env.APP_ORIGIN);
    const id = c.req.param("id");
    if (!id || id.length > 200) throw new HttpError(404, "Token not found");
    const revoked = await revokeSyncToken(c.env.DB, c.get("userId"), id);
    if (!revoked) throw new HttpError(404, "Token not found");
    return c.json({ revoked: true });
  });
  app.all("/api/me/tokens/:id", (c) => methodNotAllowed(c, "DELETE"));

  app.delete("/api/me/data", async (c) => {
    await assertSameOriginJson(c.req.raw, c.env.APP_ORIGIN);
    await wipeUserData(c.env.DB, c.get("userId"));
    return c.json({ deleted: true });
  });
  app.all("/api/me/data", (c) => methodNotAllowed(c, "DELETE"));

  app.get("/api/recommendations", async (c) => {
    const query = parseRecommendationsQuery(new URL(c.req.url).searchParams);
    return c.json(
      await queryActiveRecommendations(c.env.DB, c.get("userId"), query),
    );
  });
  app.all("/api/recommendations", (c) => methodNotAllowed(c, "GET"));

  app.get("/api/titles/:id", async (c) => {
    const id = decodeTitleId(new URL(c.req.url).pathname, "");
    if (id === null) return c.json({ error: "Title not found" }, 404);
    const detail = await loadTitleDetailWithRetry(
      c.env.DB,
      c.get("userId"),
      id,
    );
    if (!detail) return c.json({ error: "Title not found" }, 404);
    return c.json(detail);
  });
  app.all("/api/titles/:id", (c) => methodNotAllowed(c, "GET"));

  app.get("/api/skipped", async (c) => {
    const items = await listActiveSkipped(c.env.DB, c.get("userId"));
    return c.json({ total: items.length, items });
  });
  app.all("/api/skipped", (c) => methodNotAllowed(c, "GET"));

  app.get("/api/profile", async (c) =>
    c.json(await getActiveProfile(c.env.DB, c.get("userId"))),
  );
  app.all("/api/profile", (c) => methodNotAllowed(c, "GET"));

  app.get("/api/meta", async (c) =>
    c.json(await getActiveMeta(c.env.DB, c.get("userId"))),
  );
  app.all("/api/meta", (c) => methodNotAllowed(c, "GET"));

  app.post("/api/titles/:id/skip", async (c) => {
    await assertSameOriginJson(c.req.raw, c.env.APP_ORIGIN);
    const id = decodeTitleId(new URL(c.req.url).pathname, "/skip");
    if (id === null) throw new BadRequestError("Invalid title id");
    const skippedAt = await skipActiveTitle(
      c.env.DB,
      c.get("userId"),
      id,
      nowIso(),
    );
    if (skippedAt === null) {
      throw new HttpError(404, "Recommendation not found");
    }
    return c.json({ titleId: id, skipped: true, skippedAt });
  });
  app.delete("/api/titles/:id/skip", async (c) => {
    await assertSameOriginJson(c.req.raw, c.env.APP_ORIGIN);
    const id = decodeTitleId(new URL(c.req.url).pathname, "/skip");
    if (id === null) throw new BadRequestError("Invalid title id");
    const unskipped = await unskipActiveTitle(c.env.DB, c.get("userId"), id);
    if (!unskipped) {
      throw new HttpError(404, "Recommendation not found");
    }
    return c.json({ titleId: id, skipped: false });
  });
  app.all("/api/titles/:id/skip", (c) => methodNotAllowed(c, "POST, DELETE"));

  app.post("/api/sync/start", async (c) => {
    assertJsonContentType(c.req.raw);
    const body = await readBoundedJson(
      c.req.raw,
      SNAPSHOT_LIMITS.maxStartBodyBytes,
    );
    const manifest = parseSnapshotManifest(body);
    const result = await startUpload(
      c.env.DB,
      c.get("userId"),
      manifest,
      nowIso(),
    );
    return c.json({ uploadId: result.uploadId, limits: SNAPSHOT_LIMITS });
  });
  app.all("/api/sync/start", (c) => methodNotAllowed(c, "POST"));

  app.post("/api/sync/:uploadId/batches", async (c) => {
    assertJsonContentType(c.req.raw);
    const body = await readBoundedJson(
      c.req.raw,
      SNAPSHOT_LIMITS.maxBatchBodyBytes,
    );
    const batch = parseSnapshotBatch(body);
    const uploadId = c.req.param("uploadId");
    if (!uploadId || uploadId.length > 100) {
      throw new HttpError(404, "Upload not found");
    }
    await addUploadBatch(c.env.DB, c.get("userId"), uploadId, batch, nowIso());
    return c.json({ ok: true, kind: batch.kind, count: batch.items.length });
  });
  app.all("/api/sync/:uploadId/batches", (c) => methodNotAllowed(c, "POST"));

  app.post("/api/sync/:uploadId/commit", async (c) => {
    assertJsonContentType(c.req.raw);
    const body = await readBoundedJson(
      c.req.raw,
      SNAPSHOT_LIMITS.maxCommitBodyBytes,
    );
    parseCommitBody(body);
    const uploadId = c.req.param("uploadId");
    if (!uploadId || uploadId.length > 100) {
      throw new HttpError(404, "Upload not found");
    }
    const result = await commitUpload(
      c.env.DB,
      c.get("userId"),
      uploadId,
      nowIso(),
    );
    return c.json({ ok: true, ...result });
  });
  app.all("/api/sync/:uploadId/commit", (c) => methodNotAllowed(c, "POST"));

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
