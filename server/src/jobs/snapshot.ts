/** A consistent copy of the live database at data/backup/xcache.db, for whatever backs up data/. Copying xcache.db itself
 *  while the app writes to it (WAL) can give a broken file. Refreshed hourly, only when something changed. */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { Ctx } from "../context.js";

const mtime = (f: string) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

/** Copy, check, then swap in; a failed copy never replaces the last good one. Returns false when nothing changed. */
export async function snapshot(ctx: Ctx): Promise<boolean> {
  const live = path.join(ctx.cfg.dataDir, "xcache.db"), dir = path.join(ctx.cfg.dataDir, "backup"), out = path.join(dir, "xcache.db"), tmp = out + ".tmp";
  if (mtime(out) >= Math.max(mtime(live), mtime(live + "-wal"))) return false;
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(tmp, { force: true });
  const from = new Date();
  await ctx.db.backup(tmp);
  const copy = new Database(tmp);
  try {
    copy.pragma("journal_mode = DELETE"); // one self-contained file, no -wal next to it
    const r = copy.pragma("integrity_check", { simple: true });
    if (r !== "ok") throw new Error(`integrity check: ${r}`);
  } finally { copy.close(); }
  fs.utimesSync(tmp, from, from); // dated by its start, so a write that landed during the copy counts as newer
  fs.renameSync(tmp, out);
  return true;
}

export function startSnapshots(ctx: Ctx, everyMs = 3600_000) {
  const run = () => { snapshot(ctx).catch((e) => ctx.log.error("database snapshot failed", e)); };
  const first = setTimeout(run, 10_000), timer = setInterval(run, everyMs);
  first.unref(); timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
