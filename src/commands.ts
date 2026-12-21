import type { ChromeSession } from "./browser.ts";
import type { AppPaths, Config } from "./config.ts";
import { InterruptedError, SiteError, type SiteErrorKind } from "./errors.ts";
import { applyPlan } from "./executor.ts";
import { planAdditions } from "./plan.ts";
import { formatApplyReport, formatCheckReport } from "./report.ts";
import { SITES, SITE_LABELS, type Site } from "./scales.ts";
import type { StateStore } from "./state.ts";
import type {
  IdentityResult,
  PlanResult,
  SiteAdapter,
  SiteSnapshot,
} from "./types.ts";

export interface CommandContext {
  session: ChromeSession;
  adapters: Record<Site, SiteAdapter>;
  store: StateStore;
  config: Config;
  paths: AppPaths;
  write: (line: string) => void;
  writeErr: (line: string) => void;
  confirm: (prompt: string) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  yes: boolean;
  limit?: number;
  verbose: boolean;
  signal?: AbortSignal;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new InterruptedError("Interrupted");
}

export async function preflightAll(ctx: CommandContext): Promise<void> {
  const failures: string[] = [];
  for (const site of SITES) {
    const label = SITE_LABELS[site];
    try {
      const result = await ctx.adapters[site].checkIdentity(
        ctx.session,
        ctx.config,
      );
      if (!result.ok) {
        const observed = result.observed
          ? ` (logged in as ${result.observed})`
          : "";
        const detail = result.detail ? ` — ${result.detail}` : "";
        failures.push(
          `${label}: ${result.reason ?? "not ready"}${observed}${detail}`,
        );
      }
    } catch (error) {
      failures.push(`${label}: ${errorMessage(error)}`);
    }
  }
  if (failures.length > 0) {
    throw new SiteError(
      "auth",
      `Account preflight failed:\n${failures.map((failure) => `  - ${failure}`).join("\n")}\nRun: moviesync login`,
    );
  }
}

export async function readAll(
  ctx: CommandContext,
): Promise<Record<Site, SiteSnapshot>> {
  throwIfAborted(ctx.signal);
  const snapshots = {} as Record<Site, SiteSnapshot>;
  for (const site of SITES) {
    throwIfAborted(ctx.signal);
    try {
      snapshots[site] = await ctx.adapters[site].read(
        ctx.session,
        ctx.config,
        ctx.store,
      );
    } catch (error) {
      const kind: SiteErrorKind =
        error instanceof SiteError ? error.kind : "unknown";
      throw new SiteError(
        kind,
        `Failed to read ${SITE_LABELS[site]}: ${errorMessage(error)}`,
      );
    }
  }
  return snapshots;
}

export async function makePlan(
  ctx: CommandContext,
  snapshots: Record<Site, SiteSnapshot>,
): Promise<PlanResult> {
  return planAdditions({
    snapshots,
    resolveTarget: (target, film) =>
      ctx.adapters[target].resolveTarget(
        ctx.session,
        film,
        ctx.store,
        ctx.config,
      ),
    limit: ctx.limit,
  });
}

export async function runCheck(ctx: CommandContext): Promise<number> {
  throwIfAborted(ctx.signal);
  await preflightAll(ctx);
  const snapshots = await readAll(ctx);
  const plan = await makePlan(ctx, snapshots);
  throwIfAborted(ctx.signal);
  ctx.write(
    formatCheckReport(plan, snapshots, {
      now: ctx.now(),
      verbose: ctx.verbose,
      limit: ctx.limit,
    }),
  );
  return 0;
}

export async function runSync(ctx: CommandContext): Promise<number> {
  throwIfAborted(ctx.signal);
  await preflightAll(ctx);
  const snapshots = await readAll(ctx);
  const plan = await makePlan(ctx, snapshots);
  throwIfAborted(ctx.signal);
  ctx.write(
    formatCheckReport(plan, snapshots, {
      now: ctx.now(),
      verbose: ctx.verbose,
      limit: ctx.limit,
    }),
  );

  if (plan.actions.length === 0) {
    ctx.write("Nothing to add.");
    return 0;
  }

  if (!ctx.yes) {
    const suffix =
      plan.actions.length < plan.allPlannedCount
        ? ` (of ${plan.allPlannedCount})`
        : "";
    const accepted = await ctx.confirm(
      `Apply ${plan.actions.length} addition(s)${suffix}? [y/N] `,
    );
    if (!accepted) {
      ctx.write("Cancelled. Nothing was changed.");
      return 0;
    }
  }

  throwIfAborted(ctx.signal);
  // The user may have switched accounts in the visible Chrome window while
  // reviewing the plan or answering the prompt; re-check before any run row exists.
  await preflightAll(ctx);
  throwIfAborted(ctx.signal);

  const runId = ctx.store.startRun("sync", plan.actions.length);
  const result = await applyPlan(
    {
      session: ctx.session,
      adapters: ctx.adapters,
      store: ctx.store,
      config: ctx.config,
      log: ctx.writeErr,
      sleep: ctx.sleep,
      signal: ctx.signal,
    },
    plan,
    runId,
  );
  ctx.store.finishRun(runId, {
    applied: result.verified + result.unverified,
    verified: result.verified,
    failed: result.failed + result.unverified,
    skipped: result.skippedAlreadyRated + result.notAttempted,
  });
  ctx.write(formatApplyReport(result, plan));
  if (result.interrupted) return 130;
  return result.failed === 0 &&
    result.unverified === 0 &&
    result.notAttempted === 0
    ? 0
    : 1;
}

export async function runLogin(
  ctx: CommandContext,
  opts: { pollMs?: number; maxPolls?: number } = {},
): Promise<number> {
  if (ctx.signal?.aborted) return 130;
  const pollMs = opts.pollMs ?? 2500;
  const maxPolls = opts.maxPolls ?? Number.POSITIVE_INFINITY;

  for (const site of SITES) {
    await ctx.session.newPage(ctx.adapters[site].loginUrl(ctx.config));
  }
  ctx.write(
    "Opened the moviesync Chrome window. Log in to all five sites there.",
  );

  const lastStatus = new Map<Site, string>();

  for (let poll = 1; poll <= maxPolls; poll += 1) {
    if (ctx.signal?.aborted) {
      ctx.writeErr("Login cancelled.");
      return 130;
    }
    let allOk = true;
    for (const site of SITES) {
      const label = SITE_LABELS[site];
      let result: IdentityResult;
      try {
        result = await ctx.adapters[site].checkIdentity(
          ctx.session,
          ctx.config,
        );
      } catch (error) {
        result = {
          ok: false,
          reason: "unreachable",
          detail: errorMessage(error),
        };
      }
      const key = result.ok
        ? `ok:${result.observed ?? ""}`
        : `fail:${result.reason ?? "not_logged_in"}:${result.observed ?? ""}`;
      if (lastStatus.get(site) !== key) {
        lastStatus.set(site, key);
        if (result.ok) {
          ctx.write(
            `${label}: logged in${result.observed ? ` as ${result.observed}` : ""}`,
          );
        } else {
          const observed = result.observed
            ? ` (logged in as ${result.observed})`
            : "";
          const detail = result.detail ? ` — ${result.detail}` : "";
          ctx.write(
            `${label}: ${result.reason ?? "not ready"}${observed}${detail}`,
          );
        }
      }
      if (!result.ok) allOk = false;
    }
    if (allOk) {
      ctx.write("All five sites are logged in.");
      return 0;
    }
    if (poll < maxPolls) await ctx.sleep(pollMs);
  }

  ctx.writeErr("Login was not completed. Run moviesync login again.");
  return 1;
}
