/**
 * Plain numbers for the Accuracy page under policy p2 (every post is filed; Jev's grade decides silent vs Unsure).
 * Computed from a report's per-post answers, so it works for every saved report, old or new, at today's gate.
 */
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "../context.js";

type Rec = { id: string; truth: string; label?: string; error?: string; luna: { choice: string; runner_up?: string | null } | null; jev: { mean_prob: Record<string, number> } | null };
export type Slice = { n: number; right_first: number; right_top2: number; silent: number; silent_right: number; unsure: number; unsure_right: number; right_no_action: number };

function slice(rows: Rec[], gate: number): Slice {
  const n = rows.length;
  if (!n) return { n: 0, right_first: 0, right_top2: 0, silent: 0, silent_right: 0, unsure: 0, unsure_right: 0, right_no_action: 0 };
  let first = 0, top2 = 0, s = 0, sr = 0, u = 0, ur = 0;
  for (const r of rows) {
    const c = r.luna!.choice, ok = c === r.truth;
    if (ok) first++;
    if (ok || (r.luna!.runner_up && r.luna!.runner_up === r.truth)) top2++;
    if ((r.jev!.mean_prob[c] ?? 0) >= gate) { s++; if (ok) sr++; } else { u++; if (ok) ur++; }
  }
  return { n, right_first: first / n, right_top2: top2 / n, silent: s / n, silent_right: s ? sr / s : 0, unsure: u / n, unsure_right: u ? ur / u : 0, right_no_action: sr / n };
}

export function evalSummary(ctx: Ctx, dir: string) {
  const f = path.join(ctx.paths.eval, dir, "items.json");
  if (!fs.existsSync(f)) return null;
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  const recs = ((j.items ?? j) as Rec[]).filter((r) => !r.error && r.luna && r.jev);
  const gate = ctx.settings.get("thresholds").jev_min_p;
  return { gate, engine: j.decision?.engine ?? "v1", all: slice(recs, gate), yours: slice(recs.filter((r) => r.label === "user"), gate) };
}

/** How often you moved a post the classifier filed on Refresh, over the last `days` days: the live accuracy number. */
export function moveRate(ctx: Ctx, days = 30) {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const filed = (ctx.db.prepare(`SELECT DISTINCT d.item_id id FROM decisions d JOIN runs r ON r.id=d.run_id
    WHERE r.kind IN ('refresh','fetch_all') AND d.created_at>=? AND d.outcome IN ('auto_filed','rule')`).all(since) as { id: string }[]).map((r) => r.id);
  if (!filed.length) return { days, filed: 0, moved: 0, rate: null as number | null };
  const set = new Set(filed);
  const moved = (ctx.db.prepare("SELECT DISTINCT item_id id FROM corrections WHERE created_at>=?").all(since) as { id: string }[]).filter((r) => set.has(r.id)).length;
  return { days, filed: filed.length, moved, rate: moved / filed.length };
}
