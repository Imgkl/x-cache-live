/** Why a button is disabled, in words (update 4). Shown as the tooltip and as small text next to the button. Pure (unit-tested). */
export type Running = { kind: string; stage?: string } | null | undefined;

const JOB: Record<string, string> = {
  refresh: "Refresh", fetch_all: "Fetch all", dry_run: "the dry run", reclassify: "Re-classify", unbookmark: "the unbookmark",
  seed_setup: "Prepare seed", eval: "the accuracy test", test: "the key check", suggest: "folder suggestions",
};

export function jobName(r: NonNullable<Running>) {
  if (r.kind === "reclassify" && r.stage) {
    if (/^Re-tagging|Nothing new to ask/.test(r.stage)) return "Re-tag library";
    if (/^Proposing/.test(r.stage)) return "the taxonomy preview";
  }
  return JOB[r.kind] ?? "the current job";
}

/** The first reason that applies, most actionable first; null when the button can be used. */
export function disabledReason(o: { running?: Running; needsX?: boolean; xConnected?: boolean; needsSeed?: boolean; seedDone?: boolean; extra?: string | null }): string | null {
  if (o.needsX && !o.xConnected) return "Connect X in Settings";
  if (o.needsSeed && !o.seedDone) return "Prepare seed first (Settings › Classifier)";
  if (o.running) return `Waiting for ${jobName(o.running)} to finish`;
  return o.extra ?? null;
}

/** Same, read off the live app state ({progress, status}). */
export function reasonFor(live: { progress?: { kind: string; stage?: string } | null; status?: { keys: { x_connected: boolean }; seed_setup: { done: boolean } } | null }, o: { needsX?: boolean; needsSeed?: boolean; extra?: string | null } = {}) {
  return disabledReason({ running: live.progress ?? null, needsX: o.needsX, xConnected: !!live.status?.keys.x_connected, needsSeed: o.needsSeed, seedDone: !!live.status?.seed_setup.done, extra: o.extra });
}
