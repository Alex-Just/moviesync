import type { ApplyResult } from "./executor.ts";
import { SITES, SITE_LABELS, type Site } from "./scales.ts";
import type { PlanResult, SiteSnapshot, UnresolvedItem } from "./types.ts";

function plural(
  count: number,
  singular: string,
  pluralForm = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function formatUtc(now: Date): string {
  return `${now.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function itemLine(item: UnresolvedItem): string {
  const year = item.year !== undefined ? ` (${item.year})` : "";
  const target = item.target ?? item.site;
  return `  - ${item.title}${year} → ${SITE_LABELS[target]}: ${item.reason}`;
}

function differingLine(film: PlanResult["differingComplete"][number]): string {
  const year = film.year !== undefined ? ` (${film.year})` : "";
  const parts: string[] = [];
  for (const site of SITES) {
    const value = film.ratings[site];
    if (value !== undefined) parts.push(`${SITE_LABELS[site]} ${value}`);
  }
  return `  - ${film.title}${year}: ${parts.join(" · ")}`;
}

export function formatCheckReport(
  plan: PlanResult,
  snapshots: Record<Site, SiteSnapshot>,
  opts: { now: Date; verbose?: boolean; limit?: number },
): string {
  const lines: string[] = [];
  lines.push(`Moviesync — ${formatUtc(opts.now)}`);
  lines.push("");
  lines.push("Ratings read:");
  for (const site of SITES) {
    const snapshot = snapshots[site];
    const filmCount = snapshot.ratedRows.filter(
      (row) => row.kind === "film",
    ).length;
    const ratedTv = snapshot.ratedRows.filter(
      (row) => row.kind === "tv",
    ).length;
    const extras: string[] = [];
    if (snapshot.unresolved.length > 0)
      extras.push(`${snapshot.unresolved.length} unresolved`);
    const suffix = extras.length > 0 ? ` (${extras.join(", ")})` : "";
    const label = SITE_LABELS[site].padEnd(11);
    if (filmCount === 0 && ratedTv > 0) {
      lines.push(
        `  ${label} ${ratedTv.toLocaleString("en-US")} rated TV shows${suffix}`,
      );
    } else {
      const tvPart =
        ratedTv > 0 ? ` + ${ratedTv.toLocaleString("en-US")} TV` : "";
      lines.push(
        `  ${label} ${filmCount.toLocaleString("en-US")} rated films${tvPart}${suffix}`,
      );
    }
  }

  lines.push("");
  if (plan.allPlannedCount > 0) {
    lines.push(`Would add ${plural(plan.allPlannedCount, "rating")}:`);
    for (const site of SITES) {
      const count = plan.perTargetPlanned[site];
      if (count > 0) lines.push(`  → ${SITE_LABELS[site].padEnd(11)} ${count}`);
    }
    lines.push("");
    lines.push("Source of each added rating:");
    for (const site of SITES) {
      const count = plan.perSourcePlanned[site];
      if (count > 0) lines.push(`  ${SITE_LABELS[site]} ${count}`);
    }
  } else {
    lines.push("Would add 0 ratings.");
  }

  if (opts.limit !== undefined && plan.allPlannedCount > plan.actions.length) {
    lines.push("");
    lines.push(
      `This run would apply the first ${plan.actions.length} of ${plan.allPlannedCount}.`,
    );
  }

  lines.push("");
  lines.push(`Already rated everywhere: ${plural(plan.complete, "film")}`);
  if (plan.tvConsidered > 0) {
    lines.push(
      `TV shows already rated everywhere: ${plural(plan.tvComplete, "TV show")}`,
    );
  }
  lines.push(
    `Different ratings already present: ${plural(plan.differingComplete.length, "film")} (left alone, never overwritten)`,
  );
  if (plan.tvConsidered > 0) {
    lines.push(
      `Different TV ratings already present: ${plural(plan.differingTvComplete.length, "TV show")} (left alone, never overwritten)`,
    );
  }
  if (plan.alreadyRatedNative > 0) {
    lines.push(`Already rated via native match: ${plan.alreadyRatedNative}`);
  }
  const sourceUnresolved = SITES.flatMap((site) => snapshots[site].unresolved);
  const allUnresolved = [...plan.unresolved, ...sourceUnresolved];
  lines.push(`Unresolved / not found: ${allUnresolved.length}`);
  for (const item of allUnresolved) lines.push(itemLine(item));
  if (plan.conflicts.length > 0) {
    lines.push(`Conflicts: ${plan.conflicts.length}`);
    for (const item of plan.conflicts) lines.push(itemLine(item));
  }

  if (opts.verbose) {
    if (plan.actions.length > 0) {
      lines.push("");
      lines.push("Planned additions:");
      for (const action of plan.actions) {
        const year = action.year !== undefined ? ` (${action.year})` : "";
        const kindTag = action.kind === "tv" ? " [TV]" : "";
        lines.push(
          `  → ${SITE_LABELS[action.target]}  ${action.title}${year}${kindTag}: write ${action.targetValue} (from ${SITE_LABELS[action.source]}, ${action.normalized}/10)`,
        );
      }
    }
    if (plan.differingComplete.length > 0) {
      lines.push("");
      lines.push("Differing complete films (left alone):");
      for (const film of plan.differingComplete)
        lines.push(differingLine(film));
    }
    if (plan.differingTvComplete.length > 0) {
      lines.push("");
      lines.push("Differing complete TV (left alone):");
      for (const show of plan.differingTvComplete)
        lines.push(differingLine(show));
    }
  }

  return lines.join("\n");
}

export function formatApplyReport(
  result: ApplyResult,
  plan: PlanResult,
): string {
  const lines: string[] = [];
  lines.push(
    `Sync ${result.interrupted ? "interrupted" : "complete"} — ${result.applied} added, ${result.verified} verified, ${result.failed} failed, ${result.unverified} unverified, ${result.skippedAlreadyRated} skipped (already rated), ${result.notAttempted} not attempted.`,
  );
  if (plan.allPlannedCount > plan.actions.length) {
    lines.push(
      `Remaining after limit: ${plan.allPlannedCount - plan.actions.length} additional rating(s) were not part of this run.`,
    );
  }
  if (result.errors.length > 0) {
    lines.push("Errors:");
    for (const error of result.errors) lines.push(`  - ${error}`);
  }
  return lines.join("\n");
}
