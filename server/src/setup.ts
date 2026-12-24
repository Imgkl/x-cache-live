/** First-time setup: what a new install still has to do, and the folder choice made before any post is in. */
import fs from "node:fs";
import type { Ctx } from "./context.js";
import type { FolderRow } from "./taxonomy.js";
import { bumpTaxonomy, insertFolder } from "./jobs/suggest.js";
import { stripLearned, writeLearnedSection } from "./labels/learn.js";
import { HttpError } from "./util.js";

const postCount = (ctx: Ctx) => (ctx.db.prepare("SELECT COUNT(*) n FROM items").get() as { n: number }).n;

/** The last time bookmarks were brought in, as the import card needs it. */
function lastImport(ctx: Ctx) {
  const r = ctx.db.prepare("SELECT id, status, error, started_at, params_json, stats_json FROM runs WHERE kind='fetch_all' ORDER BY id DESC LIMIT 1").get() as
    { id: number; status: string; error: string | null; started_at: string; params_json: string; stats_json: string } | undefined;
  if (!r) return null;
  const params = JSON.parse(r.params_json || "{}"), stats = JSON.parse(r.stats_json || "{}");
  // out of reads at X before anything was saved counts as "partial" elsewhere; here it means it still has to happen
  const status = stats.rate_limited_until ? "failed" : r.status;
  return { run_id: r.id, status, error: r.error, started_at: r.started_at, limit: (params.limit ?? null) as number | null, more: stats.more === true };
}

/** null once setup is done (and for every library that never needed it). `front`: the setup page takes the place of the empty wall. */
export function setupStatus(ctx: Ctx) {
  const s = ctx.settings.get("setup");
  if (!s) return null;
  const last = lastImport(ctx), posts = postCount(ctx);
  const importing = !!last && ["running", "ok", "partial"].includes(last.status);
  return { ...s, import: last, front: !s.skipped && !posts && !importing };
}

const open = (ctx: Ctx) => {
  const s = ctx.settings.get("setup");
  if (!s) throw new HttpError(409, "setup_done", "Setup is already done. Change this in Settings");
  return s;
};
export function skipSetup(ctx: Ctx) { ctx.settings.set("setup", { ...open(ctx), skipped: true }); }
/** Bringing bookmarks in is carrying on with setup: if it fails before the first post, the setup page is where to fix it. */
export function resumeSetup(ctx: Ctx) { const s = ctx.settings.get("setup"); if (s?.skipped) ctx.settings.set("setup", { ...s, skipped: false }); }
export function closeSetup(ctx: Ctx) { ctx.settings.set("setup", null); }

/** Every folder to choose from: the shipped ones, also when switched off, and the ones added here. */
export function setupFolders(ctx: Ctx) {
  const rows = ctx.db.prepare("SELECT * FROM folders ORDER BY slug='misc', position").all() as FolderRow[];
  return rows.map((r) => ({ slug: r.slug, name: r.name, description: r.description, typical: r.typical, on: r.active === 1, added: r.origin !== "seed", fixed: r.slug === "misc" }));
}

/** Saves the choice in one go. Only while there are no posts: later a folder can hold some, and that's a taxonomy change. */
export function chooseFolders(ctx: Ctx, keep: string[], add: { name: string; description: string }[]) {
  const s = open(ctx);
  if (postCount(ctx)) throw new HttpError(409, "has_posts", "There are posts already. Change folders in Settings");
  if (ctx.runner.busy) throw new HttpError(409, "busy", "Bookmarks are coming in. Change folders in Settings when that’s done");
  const on = new Set([...keep, "misc"]);
  const all = setupFolders(ctx);
  if (!add.length && !all.some((f) => on.has(f.slug) && !f.fixed)) throw new HttpError(400, "too_few", "Keep or add at least one folder besides Misc");
  const changed = add.length > 0 || all.some((f) => f.on !== on.has(f.slug));
  if (changed) {
    ctx.db.transaction(() => {
      const set = ctx.db.prepare("UPDATE folders SET active=? WHERE slug=?");
      for (const f of all) {
        if (f.added && !on.has(f.slug)) ctx.db.prepare("DELETE FROM folders WHERE slug=?").run(f.slug);
        else set.run(on.has(f.slug) ? 1 : 0, f.slug);
      }
      for (const f of add) insertFolder(ctx, f, "manual");
    })();
    bumpTaxonomy(ctx);
    noteInGuide(ctx, setupFolders(ctx));
    ctx.bus.emit("data.changed", { reason: "folders" });
  }
  ctx.settings.set("setup", { ...s, folders: true });
  return setupFolders(ctx);
}

const CHANGES = "## Changes to the folders above";
/**
 * The shipped filing guide names the shipped folders and wins over folder descriptions, so the choice made here has to be in it:
 * otherwise posts for an added folder keep going where the guide would have sent them, and switched-off ones are still asked for.
 */
function noteInGuide(ctx: Ctx, list: ReturnType<typeof setupFolders>) {
  let text = "";
  try { text = stripLearned(fs.readFileSync(ctx.paths.guide, "utf8")); } catch { return; }
  const i = text.indexOf(CHANGES);
  const parts = [(i >= 0 ? text.slice(0, i) : text).trimEnd()];
  const added = list.filter((f) => f.on && f.added), off = list.filter((f) => !f.on);
  if (added.length || off.length) parts.push(CHANGES);
  if (added.length) parts.push(`The owner added these. Something real about one of them goes there, also when a rule above would send it to another folder or to Misc:\n${added.map((f) => `\n- **${f.name}**: ${f.description}`).join("")}`);
  if (off.length) parts.push(`These don't exist here: ${off.map((f) => f.name).join(", ")}. Something about one of them goes to the closest folder that does exist, and to Misc when none is close.`);
  fs.writeFileSync(ctx.paths.guide, parts.join("\n\n") + "\n");
  if (ctx.settings.get("learned_rules").length) writeLearnedSection(ctx);
}
