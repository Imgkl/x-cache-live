/** Scheduled Refresh (§9.4): off by default; every N minutes while X is connected and under the monthly budget.
 *  The clock counts from the last Refresh of any kind, so a manual Refresh also pushes the next scheduled one back. */
import type { Ctx } from "../context.js";
import { runSync } from "./sync.js";

export const SCHEDULE_MINUTES = [0, 10, 30, 60, 360, 720, 1440] as const;

export function monthCost(ctx: Ctx, now = new Date()): number {
  const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const r = ctx.db.prepare("SELECT COALESCE(SUM(cost_usd),0) c FROM api_calls WHERE created_at >= ?").get(start) as { c: number };
  return Math.round(r.c * 1e6) / 1e6;
}

/** The interval in minutes: schedule_minutes, or the older schedule_hours setting. */
export function scheduleMinutes(ctx: Ctx): number {
  const m = ctx.settings.get("schedule_minutes");
  if (m != null) return Number(m) || 0;
  return (Number(ctx.settings.get("schedule_hours")) || 0) * 60;
}

/** The monthly cost model: a Refresh that finds nothing costs one X read; each new bookmark costs its X reads plus filing.
 *  So the interval only changes the small polling part; what you save drives the rest, whatever the interval. */
export const EMPTY_POLL_USD = 0.01; // a Refresh always reads one page of 10 bookmarks, billed per bookmark
export function costModel(ctx: Ctx) {
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const r = ctx.db.prepare(`SELECT COALESCE(SUM(cost_x + cost_openai + cost_gemini + cost_typesafe),0) c, COALESCE(SUM(json_extract(stats_json,'$.new')),0) n FROM runs
    WHERE kind='refresh' AND status IN ('ok','partial') AND started_at >= ?`).get(since) as { c: number; n: number };
  const perNew = r.n ? r.c / r.n : 0.0025;
  const newPerMonth = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE source='sync' AND ingested_at >= ?").get(since) as { n: number }).n;
  return { empty_poll: EMPTY_POLL_USD, per_new: Math.round(perNew * 1e5) / 1e5, new_per_month: newPerMonth, new_cost_month: Math.round(newPerMonth * perNew * 100) / 100 };
}

export type SchedulerState = {
  enabled: boolean; minutes: number; hours: number; next_at: string | null; last_at: string | null;
  paused: null | "budget" | "x_not_connected" | "rate_limited"; budget: number; month_cost: number; cost: ReturnType<typeof costModel>;
};

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private lastAttempt = 0;
  constructor(private ctx: Ctx, private tickMs = 60_000) {}
  start() { if (!this.timer) { this.timer = setInterval(() => void this.tick(), this.tickMs); this.timer.unref?.(); } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  state(now = Date.now()): SchedulerState {
    const minutes = scheduleMinutes(this.ctx);
    const budget = Number(this.ctx.settings.get("budget_monthly_usd")) || 0;
    const mc = monthCost(this.ctx);
    const last = this.ctx.settings.get("last_refresh_at");
    const rl = this.ctx.settings.get("rate_limited_until");
    let paused: SchedulerState["paused"] = null;
    if (minutes > 0) {
      if (budget > 0 && mc >= budget) paused = "budget";
      else if (!this.ctx.secrets.tokens()) paused = "x_not_connected";
      else if (rl && Date.parse(rl) > now) paused = "rate_limited";
    }
    const every = minutes * 60_000;
    // after a failed attempt, wait the interval or 15 min, whichever is shorter
    const retry = this.lastAttempt ? this.lastAttempt + Math.min(15 * 60_000, every) : 0;
    const next = minutes > 0 ? Math.max(last ? Date.parse(last) + every : now, retry, rl ? Date.parse(rl) : 0) : null;
    return { enabled: minutes > 0, minutes, hours: minutes / 60, next_at: next ? new Date(next).toISOString() : null, last_at: last ?? null, paused, budget, month_cost: mc, cost: costModel(this.ctx) };
  }

  /** Returns the started run id, or null. */
  async tick(now = Date.now()): Promise<number | null> {
    const s = this.state(now);
    if (!s.enabled || s.paused || this.ctx.runner.busy) return null;
    if (s.next_at && Date.parse(s.next_at) > now) return null;
    this.lastAttempt = now;
    try {
      return this.ctx.runner.start("refresh", "schedule", { mode: "refresh" }, (run) => runSync(this.ctx, run, "refresh", false));
    } catch { return null; }
  }
}
