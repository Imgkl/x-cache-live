/**
 * Update 4: forward "taxonomy restore". The applied taxonomy change (topics-v2) removed Misc and turned Indie tools / apps
 * into a tag; memes then crowded Media / visual and indie launches scattered. This puts both folders back WITHOUT the
 * generic rollback (which would also undo Open source / Dev tips → tags, Dev tools / CLI and everything since):
 *  - the original folder rows are re-activated (same slugs), with sharper descriptions for Misc, Media / visual, Indie;
 *  - posts the change moved out of them (label_source='taxonomy', or sent to To sort and still waiting there) go back to
 *    their folder from before the change; anything you labelled yourself (label_source='user') is never touched;
 *  - every move is recorded in restore_moves (per-post Undo) and as a run in Activity; tags are only ever kept.
 * Runs once at start-up (settings.taxonomy_restore), no API calls. Without an applied change it only updates the
 * descriptions (the Taxonomy change screen no longer removes the two folders).
 */
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "../context.js";
import type { RestoreState } from "../settings.js";
import { bumpTaxonomy } from "../jobs/suggest.js";
import { HttpError, nowIso } from "../util.js";
import { RESTORED_DESCRIBE } from "./plan.js";
import { writeTaxonomyYaml, type FolderRow } from "../taxonomy.js";

export const RESTORED = ["misc", "indie-tools-apps"] as const;
type Snap = { id: string; folder_slug: string | null; state: string; suggested_slug: string | null; tags_json: string; label_source: string | null; filed_at: string | null };
type Cur = Snap & { status: string };

function describe(ctx: Ctx, onlyActive = true) {
  const changed: string[] = [];
  for (const [slug, d] of Object.entries(RESTORED_DESCRIBE)) {
    const f = ctx.db.prepare("SELECT description, typical, not_for, active FROM folders WHERE slug=?").get(slug) as { description: string; typical: string; not_for: string | null; active: number } | undefined;
    if (!f || (onlyActive && !f.active)) continue;
    if (f.description === d.description && (f.not_for ?? "") === d.not_for && f.typical === d.typical) continue;
    ctx.db.prepare("UPDATE folders SET description=?, typical=?, not_for=? WHERE slug=?").run(d.description, d.typical, d.not_for, slug);
    changed.push(slug);
  }
  return changed;
}

function backupYaml(ctx: Ctx, tag: string) {
  if (!fs.existsSync(ctx.paths.taxonomy)) return null;
  const v = ctx.settings.get("taxonomy_version");
  const f = path.join(path.dirname(ctx.paths.taxonomy), `taxonomy.v${v}-${tag}-${nowIso().replace(/[:.]/g, "-")}.yaml.bak`);
  fs.copyFileSync(ctx.paths.taxonomy, f);
  return path.basename(f);
}

/** The one-time start-up step. Returns what it did (null when it already ran). */
export function restoreTaxonomy(ctx: Ctx): RestoreState | null {
  if (ctx.settings.get("taxonomy_restore")) return null;
  const now = nowIso();
  // previews made with the old plan would remove the folders again: discard them (Preview again uses the new plan)
  ctx.db.prepare("UPDATE taxonomy_changes SET status='discarded' WHERE status='preview' AND json_extract(plan_json,'$.id')='topics-v2'").run();
  const change = ctx.db.prepare("SELECT id, snapshot_json, plan_json FROM taxonomy_changes WHERE status='applied' AND json_extract(plan_json,'$.id')='topics-v2' ORDER BY id DESC LIMIT 1").get() as { id: number; snapshot_json: string; plan_json: string } | undefined;
  const inactive = RESTORED.filter((s) => (ctx.db.prepare("SELECT active FROM folders WHERE slug=?").get(s) as { active: number } | undefined)?.active === 0);

  if (!change || !inactive.length) {
    // nothing was removed: only the sharper descriptions
    const st: RestoreState = { status: "skipped", at: now, reason: change ? "folders already active" : "no taxonomy change applied", dismissed: true };
    ctx.db.transaction(() => {
      const backup = backupYaml(ctx, "describe");
      const d = describe(ctx);
      const fresh = (ctx.db.prepare("SELECT COUNT(*) n FROM runs").get() as { n: number }).n === 0;
      if (d.length && fresh) {
        // brand-new install: nothing was ever classified under the old wording, so no version bump
        writeTaxonomyYaml(ctx.db, ctx.paths.taxonomy, ctx.settings.get("taxonomy_version"));
        if (backup) fs.rmSync(path.join(path.dirname(ctx.paths.taxonomy), backup), { force: true });
        Object.assign(st, { described: d });
      } else if (d.length) { const from = ctx.settings.get("taxonomy_version"); bumpTaxonomy(ctx); Object.assign(st, { described: d, from_version: from, to_version: ctx.settings.get("taxonomy_version"), backup }); }
      else if (backup) fs.rmSync(path.join(path.dirname(ctx.paths.taxonomy), backup), { force: true });
      ctx.settings.set("taxonomy_restore", st);
    })();
    return st;
  }

  const snap = JSON.parse(change.snapshot_json || "{}") as { items?: Snap[]; folders?: FolderRow[] };
  const before = new Map((snap.items ?? []).map((i) => [i.id, i]));
  const fromVersion = ctx.settings.get("taxonomy_version");
  const backup = backupYaml(ctx, "restore");
  const st: RestoreState = { status: "applied", at: now, change_id: change.id, misc: 0, indie: 0, kept_user: 0, from_version: fromVersion, backup };
  ctx.db.transaction(() => {
    st.pre = { folders: ctx.db.prepare("SELECT * FROM folders").all(), converted_tags: ctx.settings.get("converted_tags"), tag_order: ctx.settings.get("tag_order") };
    // 1. folders back (same rows, same slugs) + descriptions; Indie is a folder again, not a converted tag
    for (const slug of inactive) {
      const was = snap.folders?.find((f) => f.slug === slug);
      ctx.db.prepare("UPDATE folders SET active=1, position=COALESCE(?, position) WHERE slug=?").run(was?.position ?? null, slug);
    }
    st.described = describe(ctx);
    ctx.settings.set("converted_tags", (ctx.settings.get("converted_tags") || []).filter((c) => !inactive.includes(c.from as (typeof RESTORED)[number])));
    // 2. posts the change moved out of them go back
    const rec = ctx.db.prepare("INSERT INTO restore_moves (item_id, to_slug, prev_folder, prev_state, prev_label_source, prev_filed_at, prev_suggested, created_at) VALUES (?,?,?,?,?,?,?,?)");
    for (const b of before.values()) {
      if (!b.folder_slug || !inactive.includes(b.folder_slug as (typeof RESTORED)[number])) continue;
      const cur = ctx.db.prepare("SELECT id, folder_slug, state, suggested_slug, tags_json, label_source, filed_at, status FROM items WHERE id=?").get(b.id) as Cur | undefined;
      if (!cur || cur.status === "archived") continue;
      if (cur.label_source === "user") { st.kept_user!++; continue; } // yours: never touched
      if (cur.folder_slug === b.folder_slug) continue;
      const byChange = cur.label_source === "taxonomy" || (cur.state === "to_sort" && !cur.folder_slug);
      if (!byChange) continue;
      rec.run(cur.id, b.folder_slug, cur.folder_slug, cur.state, cur.label_source, cur.filed_at, cur.suggested_slug, now);
      ctx.db.prepare("UPDATE items SET folder_slug=?, state=?, label_source=?, filed_at=?, suggested_slug=NULL WHERE id=?")
        .run(b.folder_slug, b.state === "to_sort" ? "filed" : b.state, b.label_source === "taxonomy" ? null : b.label_source, b.filed_at ?? now, cur.id);
      if (b.folder_slug === "misc") st.misc!++; else st.indie!++;
    }
    bumpTaxonomy(ctx);
    st.to_version = ctx.settings.get("taxonomy_version");
    st.user_labels = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE label_source='user'").get() as { n: number }).n;
    // 3. an Activity entry listing every moved post (no API calls, so no cost)
    const runId = ctx.runner.createRun("reclassify", "manual", { purpose: "taxonomy_restore", change_id: change.id });
    ctx.runner.finishRun(runId, { status: "ok", stats: { misc: st.misc, indie: st.indie, kept_user: st.kept_user, user_labels: st.user_labels, from_version: fromVersion, to_version: st.to_version } });
    st.run_id = runId;
    ctx.settings.set("taxonomy_restore", st);
  })();
  ctx.settings.touch();
  return st;
}

const moveRow = (ctx: Ctx, id: number) => ctx.db.prepare("SELECT * FROM restore_moves WHERE id=?").get(id) as
  { id: number; item_id: string; to_slug: string; prev_folder: string | null; prev_state: string; prev_label_source: string | null; prev_filed_at: string | null; prev_suggested: string | null; undone_at: string | null } | undefined;

/** Put one post back where the taxonomy change had left it (only if nothing changed it since the restore). */
export function undoMove(ctx: Ctx, id: number) {
  const m = moveRow(ctx, id);
  if (!m) throw new HttpError(404, "not_found", "No such restore move");
  if (m.undone_at) throw new HttpError(400, "undone", "Already undone");
  const cur = ctx.db.prepare("SELECT folder_slug, label_source FROM items WHERE id=?").get(m.item_id) as { folder_slug: string | null; label_source: string | null } | undefined;
  if (!cur) throw new HttpError(404, "not_found", "Post not found");
  if (cur.folder_slug !== m.to_slug || cur.label_source === "user") throw new HttpError(409, "moved_since", "You moved this post since the restore; it stays where you put it");
  ctx.db.transaction(() => {
    ctx.db.prepare("UPDATE items SET folder_slug=?, state=?, label_source=?, filed_at=?, suggested_slug=? WHERE id=?").run(m.prev_folder, m.prev_state, m.prev_label_source, m.prev_filed_at, m.prev_suggested, m.item_id);
    ctx.db.prepare("UPDATE restore_moves SET undone_at=? WHERE id=?").run(nowIso(), id);
  })();
  ctx.settings.touch();
  return m.item_id;
}

/** Undo the whole restore: every move that's still as the restore left it, then the folder list as it was. */
export function undoRestore(ctx: Ctx) {
  const st = ctx.settings.get("taxonomy_restore");
  if (!st || st.status !== "applied" || !st.pre) throw new HttpError(400, "not_applied", "Nothing to undo");
  let undone = 0, kept = 0;
  const keptFolders: string[] = [];
  ctx.db.transaction(() => {
    for (const m of ctx.db.prepare("SELECT id FROM restore_moves WHERE undone_at IS NULL").all() as { id: number }[]) {
      try { undoMove(ctx, m.id); undone++; } catch { kept++; }
    }
    const pre = st.pre!.folders as FolderRow[];
    for (const slug of RESTORED) {
      const f = pre.find((x) => x.slug === slug);
      if (!f || f.active) continue;
      // a folder you've filed posts into yourself since stays: your labels are never undone
      const mine = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE folder_slug=? AND label_source='user' AND status!='archived'").get(slug) as { n: number }).n;
      if (mine) { keptFolders.push(slug); continue; }
      // other posts filed into it since (new posts) wait in To sort; nothing is deleted
      ctx.db.prepare("UPDATE items SET folder_slug=NULL, state='to_sort', suggested_slug=NULL WHERE folder_slug=? AND status!='archived'").run(slug);
      ctx.db.prepare("UPDATE folders SET active=0 WHERE slug=?").run(slug);
    }
    for (const f of pre) if (!keptFolders.includes(f.slug)) ctx.db.prepare("UPDATE folders SET description=?, typical=?, not_for=? WHERE slug=?").run(f.description, f.typical, f.not_for ?? "", f.slug);
    ctx.settings.set("converted_tags", (st.pre!.converted_tags as any) ?? []);
    bumpTaxonomy(ctx);
    ctx.settings.set("taxonomy_restore", { ...st, status: "undone", dismissed: true });
  })();
  ctx.settings.touch();
  return { undone, kept_yours: kept, kept_folders: keptFolders, taxonomy_version: ctx.settings.get("taxonomy_version") };
}

export function restoreInfo(ctx: Ctx) {
  const st = ctx.settings.get("taxonomy_restore");
  const moves = ctx.db.prepare("SELECT * FROM restore_moves ORDER BY id").all();
  const { pre, ...pub } = st ?? ({} as RestoreState);
  return { state: st ? pub : null, moves };
}
