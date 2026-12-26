import type { ChromeSession } from "./browser.ts";
import type { Config } from "./config.ts";
import { SiteError, type SiteErrorKind } from "./errors.ts";
import { isTargetRated, targetHasExpectedRating } from "./plan.ts";
import {
  expectedNormalizedAfterWrite,
  SITES,
  SITE_LABELS,
  type Site,
} from "./scales.ts";
import type { StateStore } from "./state.ts";
import type {
  AddAction,
  PlanResult,
  SiteAdapter,
  SiteSnapshot,
} from "./types.ts";

export interface ExecutorOptions {
  session: ChromeSession;
  adapters: Record<Site, SiteAdapter>;
  store: StateStore;
  config: Config;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  writeDelayMs?: number;
  random?: () => number;
  signal?: AbortSignal;
}

export interface ApplyResult {
  runId: number;
  planned: number;
  applied: number;
  verified: number;
  unverified: number;
  failed: number;
  skippedAlreadyRated: number;
  notAttempted: number;
  errors: string[];
  interrupted: boolean;
}

const STOP_KINDS = new Set<SiteErrorKind>([
  "auth",
  "challenge",
  "schema",
  "network",
  "rate_limit",
  "unknown",
]);
const DEFAULT_WRITE_DELAY_MS = 1200;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function applyPlan(
  opts: ExecutorOptions,
  plan: PlanResult,
  runId: number,
): Promise<ApplyResult> {
  const sleep = opts.sleep ?? defaultSleep;
  const random = opts.random ?? Math.random;
  const writeDelayMs = opts.writeDelayMs ?? DEFAULT_WRITE_DELAY_MS;
  const log = opts.log ?? (() => {});
  const aborted = (): boolean => opts.signal?.aborted === true;

  const result: ApplyResult = {
    runId,
    planned: plan.actions.length,
    applied: 0,
    verified: 0,
    unverified: 0,
    failed: 0,
    skippedAlreadyRated: 0,
    notAttempted: 0,
    errors: [],
    interrupted: false,
  };

  const skipRemaining = (
    runIdValue: number,
    actions: AddAction[],
    fromIndex: number,
    detail: string,
  ): void => {
    for (const rest of actions.slice(fromIndex)) {
      opts.store.insertAction(runIdValue, rest, "skipped", detail);
      result.notAttempted += 1;
    }
  };

  for (const site of SITES) {
    const actions = plan.actions.filter((action) => action.target === site);
    if (actions.length === 0) continue;
    const adapter = opts.adapters[site];
    const label = SITE_LABELS[site];

    if (aborted()) {
      result.interrupted = true;
      skipRemaining(runId, actions, 0, "not attempted: interrupted");
      continue;
    }

    log(`${label}: applying ${actions.length} addition(s)`);

    try {
      const identity = await adapter.checkIdentity(opts.session, opts.config);
      if (!identity.ok) {
        const observed = identity.observed
          ? ` (logged in as ${identity.observed})`
          : "";
        const detail = `identity check failed: ${identity.reason ?? "not logged in"}${observed}`;
        result.errors.push(
          `Identity check failed for ${label}: ${identity.reason ?? "not logged in"}${observed}`,
        );
        for (const action of actions) {
          opts.store.insertAction(runId, action, "skipped", detail);
          result.notAttempted += 1;
        }
        continue;
      }
    } catch (error) {
      const detail = `identity check failed: ${errorMessage(error)}`;
      result.errors.push(
        `Identity check failed for ${label}: ${errorMessage(error)}`,
      );
      for (const action of actions) {
        opts.store.insertAction(runId, action, "skipped", detail);
        result.notAttempted += 1;
      }
      continue;
    }

    let refreshed: SiteSnapshot;
    try {
      refreshed = await adapter.read(opts.session, opts.config, opts.store);
    } catch (error) {
      const detail = `target refresh failed: ${errorMessage(error)}`;
      result.errors.push(`Refresh failed for ${label}: ${errorMessage(error)}`);
      for (const action of actions) {
        opts.store.insertAction(runId, action, "skipped", detail);
        result.notAttempted += 1;
      }
      continue;
    }

    const pendingVerification: { action: AddAction; actionId: number }[] = [];

    for (let index = 0; index < actions.length; index += 1) {
      const action = actions[index]!;

      if (aborted()) {
        result.interrupted = true;
        skipRemaining(runId, actions, index, "not attempted: interrupted");
        break;
      }

      if (isTargetRated(refreshed, action.targetRef, action.imdbId)) {
        opts.store.insertAction(
          runId,
          action,
          "skipped",
          "already rated on target",
        );
        result.skippedAlreadyRated += 1;
        continue;
      }

      const actionId = opts.store.insertAction(runId, action, "pending");
      let outcome:
        | "written"
        | "skipped-during-retry"
        | "interrupted"
        | "failed" = "failed";
      let detail = "";
      let stopSite = false;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (aborted()) {
          outcome = "interrupted";
          detail = "interrupted before write";
          break;
        }
        try {
          await adapter.write(
            opts.session,
            action.targetRef,
            action.targetValue,
            opts.config,
          );
          result.applied += 1;
          pendingVerification.push({ action, actionId });
          outcome = "written";
          await sleep(writeDelayMs + Math.floor(random() * 250));
          break;
        } catch (error) {
          const kind: SiteErrorKind =
            error instanceof SiteError ? error.kind : "unknown";
          const message = errorMessage(error);

          if (kind === "rate_limit" && attempt === 0) {
            const wait =
              error instanceof SiteError ? (error.retryAfterMs ?? 5000) : 5000;
            await sleep(wait);
            if (aborted()) {
              outcome = "interrupted";
              detail = "interrupted before retry";
              break;
            }
            try {
              refreshed = await adapter.read(
                opts.session,
                opts.config,
                opts.store,
              );
            } catch (readError) {
              outcome = "failed";
              detail = `re-read after rate limit failed: ${errorMessage(readError)}`;
              stopSite = true;
              break;
            }
            if (aborted()) {
              outcome = "interrupted";
              detail = "interrupted before retry";
              break;
            }
            if (isTargetRated(refreshed, action.targetRef, action.imdbId)) {
              outcome = "skipped-during-retry";
              detail = "became rated during retry";
              break;
            }
            continue;
          }

          outcome = "failed";
          detail = message;
          stopSite = STOP_KINDS.has(kind);
          break;
        }
      }

      if (outcome === "written") continue;
      if (outcome === "skipped-during-retry") {
        opts.store.updateAction(actionId, "skipped", detail);
        result.skippedAlreadyRated += 1;
        continue;
      }
      if (outcome === "interrupted") {
        result.interrupted = true;
        opts.store.updateAction(actionId, "skipped", detail);
        result.notAttempted += 1;
        skipRemaining(runId, actions, index + 1, "not attempted: interrupted");
        break;
      }

      opts.store.updateAction(actionId, "failed", detail);
      result.failed += 1;
      result.errors.push(`${label} ${action.title}: ${detail}`);

      if (stopSite) {
        for (const rest of actions.slice(index + 1)) {
          opts.store.insertAction(
            runId,
            rest,
            "skipped",
            `not attempted after ${detail}`,
          );
          result.notAttempted += 1;
        }
        break;
      }
    }

    if (pendingVerification.length > 0) {
      try {
        const fresh = await adapter.read(opts.session, opts.config, opts.store);
        for (const { action, actionId } of pendingVerification) {
          const check = targetHasExpectedRating(
            fresh,
            action.targetRef,
            expectedNormalizedAfterWrite(action.target, action.normalized),
          );
          if (check.matches) {
            opts.store.updateAction(actionId, "verified");
            result.verified += 1;
          } else {
            const detail = check.rated
              ? `unexpected target rating: ${check.detail ?? "differs"}`
              : "rating not present after write";
            opts.store.updateAction(actionId, "unverified", detail);
            result.unverified += 1;
            result.errors.push(
              `Verification failed for ${action.title} on ${label}: ${detail}`,
            );
          }
        }
      } catch (error) {
        const detail = `verification read failed: ${errorMessage(error)}`;
        for (const { action, actionId } of pendingVerification) {
          opts.store.updateAction(actionId, "unverified", detail);
          result.unverified += 1;
          result.errors.push(
            `Verification failed for ${action.title} on ${label}: ${detail}`,
          );
        }
      }
    }
  }

  return result;
}
