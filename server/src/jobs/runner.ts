/** Job runner: one job at a time (in-memory mutex), progress over SSE, a `runs` row per job (§3). */
import type { Ctx } from "../context.js";
import { nowIso, HttpError } from "../util.js";
import { ProviderError } from "../providers/http.js";

export type RunKind = "refresh" | "fetch_all" | "dry_run" | "reclassify" | "unbookmark" | "seed_setup" | "eval" | "test" | "suggest";
export type RunStatus = "ok" | "partial" | "failed" | "cancelled";
export type JobResult = { status?: RunStatus; stats?: Record<string, unknown>; result?: unknown; error?: string | null };

export class RunHandle {
  stats: Record<string, unknown> = {};
  warnings: string[] = [];
  constructor(private ctx: Ctx, public id: number, public kind: RunKind, public trigger: "manual" | "schedule") {}
  progress(done: number, total: number, stage: string) {
    this.ctx.runner.setProgress({ done, total, stage });
    this.ctx.bus.emit("run.progress", { run_id: this.id, kind: this.kind, done, total, stage });
  }
}

export class Runner {
  current: { id: number; kind: RunKind; progress: { done: number; total: number; stage: string } } | null = null;
  private waiters = new Map<number, Promise<void>>();
  constructor(private ctx: Ctx) {}

  get busy() { return !!this.current; }
  setProgress(p: { done: number; total: number; stage: string }) { if (this.current) this.current.progress = p; }

  createRun(kind: RunKind, trigger: "manual" | "schedule", params: unknown = {}): number {
    const r = this.ctx.db.prepare("INSERT INTO runs (kind, trigger, started_at, status, params_json) VALUES (?,?,?,?,?)")
      .run(kind, trigger, nowIso(), "running", JSON.stringify(params ?? {}));
    return Number(r.lastInsertRowid);
  }

  finishRun(id: number, res: JobResult & { status: RunStatus }) {
    this.ctx.db.prepare("UPDATE runs SET status=?, finished_at=?, stats_json=?, result_json=?, error=? WHERE id=?")
      .run(res.status, nowIso(), JSON.stringify(res.stats ?? {}), res.result === undefined ? null : JSON.stringify(res.result), res.error ?? null, id);
  }

  /** Start a job; throws HttpError(409) when another is running. Returns the run id immediately. */
  start(kind: RunKind, trigger: "manual" | "schedule", params: unknown, fn: (run: RunHandle) => Promise<JobResult>): number {
    if (this.current) throw Object.assign(new HttpError(409, "busy", `A ${this.current.kind} run is in progress`), { run_id: this.current.id });
    const id = this.createRun(kind, trigger, params);
    this.current = { id, kind, progress: { done: 0, total: 0, stage: "Starting" } };
    const handle = new RunHandle(this.ctx, id, kind, trigger);
    this.ctx.bus.emit("run.started", { run_id: id, kind, trigger });
    this.ctx.log.info(`run ${id} ${kind} started (${trigger})`);
    const p = (async () => {
      let out: JobResult & { status: RunStatus };
      try {
        const r = await fn(handle);
        out = { status: r.status ?? "ok", stats: { ...handle.stats, ...(r.stats || {}) }, result: r.result, error: r.error ?? null };
      } catch (e) {
        const msg = e instanceof ProviderError || e instanceof HttpError ? e.message : `Unexpected error: ${(e as Error)?.message || e}`;
        if (!(e instanceof ProviderError || e instanceof HttpError)) this.ctx.log.error(`run ${id} crashed`, e);
        out = { status: "failed", stats: handle.stats, error: msg };
      }
      if (handle.warnings.length) out.stats = { ...out.stats, warnings: handle.warnings };
      this.finishRun(id, out);
      this.current = null;
      const row = this.ctx.db.prepare("SELECT * FROM runs WHERE id=?").get(id);
      this.ctx.log.info(`run ${id} ${kind} finished: ${out.status}${out.error ? " · " + out.error : ""}`);
      this.ctx.bus.emit("run.finished", { run: row });
    })();
    this.waiters.set(id, p);
    p.finally(() => setTimeout(() => this.waiters.delete(id), 60000));
    return id;
  }

  /** For tests and the scheduler: resolves when the run has finished. */
  async wait(id: number) { await this.waiters.get(id); }
}
