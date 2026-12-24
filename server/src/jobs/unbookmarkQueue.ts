/** Unbookmark requests made while another job runs wait in a queue (items.unbookmark_queued_at) and run right after it,
 *  one at a time. A queued post shows "Queued" on its card and can be cancelled. The queue survives a restart. */
import type { Ctx } from "../context.js";
import { HttpError, nowIso } from "../util.js";
import { itemById } from "../api/serialize.js";
import { runUnbookmark } from "./items.js";

export function queueUnbookmark(ctx: Ctx, id: string) {
  const r = ctx.db.prepare("UPDATE items SET unbookmark_queued_at=COALESCE(unbookmark_queued_at, ?) WHERE id=? AND status!='archived'").run(nowIso(), id);
  if (!r.changes) throw new HttpError(404, "not_found", "Item not found");
  ctx.bus.emit("item.updated", { item: itemById(ctx, id) });
  const position = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE unbookmark_queued_at IS NOT NULL AND unbookmark_queued_at <= (SELECT unbookmark_queued_at FROM items WHERE id=?)").get(id) as { n: number }).n;
  return { queued: true, position, waiting_for: ctx.runner.current?.kind ?? null };
}

export function cancelQueued(ctx: Ctx, id: string) {
  const r = ctx.db.prepare("UPDATE items SET unbookmark_queued_at=NULL WHERE id=? AND unbookmark_queued_at IS NOT NULL").run(id);
  if (!r.changes) throw new HttpError(404, "not_queued", "This post isn't queued");
  ctx.bus.emit("item.updated", { item: itemById(ctx, id) });
  return { cancelled: true };
}

/** Start the next queued unbookmark if nothing is running. Returns the run id (or null). */
export function drainUnbookmarks(ctx: Ctx): number | null {
  if (ctx.runner.current) return null;
  const next = ctx.db.prepare("SELECT id FROM items WHERE unbookmark_queued_at IS NOT NULL ORDER BY unbookmark_queued_at, id LIMIT 1").get() as { id: string } | undefined;
  if (!next) return null;
  ctx.db.prepare("UPDATE items SET unbookmark_queued_at=NULL WHERE id=?").run(next.id);
  const archived = ctx.db.prepare("SELECT 1 FROM items WHERE id=? AND status='archived'").get(next.id);
  if (archived) return drainUnbookmarks(ctx);
  try { return ctx.runner.start("unbookmark", "manual", { item: next.id, queued: true }, (run) => runUnbookmark(ctx, run, next.id)); }
  catch { ctx.db.prepare("UPDATE items SET unbookmark_queued_at=? WHERE id=?").run(nowIso(), next.id); return null; }
}

/** After every finished run, process the queue. */
export function installUnbookmarkQueue(ctx: Ctx) {
  const c = ctx as Ctx & { _ubq?: boolean };
  if (c._ubq) return;
  c._ubq = true;
  const safe = () => { try { if (ctx.db.open) drainUnbookmarks(ctx); } catch (e) { ctx.log.error("unbookmark queue", e); } };
  ctx.bus.on((e) => { if (e.type === "run.finished") setTimeout(safe, 0); });
  setTimeout(safe, 1500).unref?.();
}
