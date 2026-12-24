/**
 * Review labels: seed posts where the classifier layers agree with each other but not with the folder the Oct 7
 * keyword sorter gave them. Candidates come from the latest accuracy test's per-post answers (data/eval/<ts>/items.json).
 * Every action is recorded in label_reviews so it can be undone (single action or a whole bulk batch).
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Ctx } from "../context.js";
import { toApiItem, type ItemRow } from "../api/serialize.js";
import { addMovedTag, removeTag } from "../tags/folderTags.js";
import { HttpError, nowIso } from "../util.js";
import { CURRENT_PLAN, convertedSlugs } from "./plan.js";

export type EvalItemRec = {
  id: string; truth: string; label?: "user" | "seed";
  knn: Record<string, { top: string | null; share: number; vote_share: Record<string, number> }>;
  luna: { choice: string; p: number | null } | null;
  jev: { agree: boolean; choice: string | null; p: number; mean_prob: Record<string, number>; pass1: { choice: string }; pass2: { choice: string } } | null;
  error?: string;
};

/** 1 = Luna + Jev (both passes) + similar posts agree; 2 = Luna + Jev agree, similar posts differ; 3 = Luna alone, Jev leaning to it. */
export type Tier = 1 | 2 | 3;
export type Candidate = {
  id: string; tier: Tier; current: string; suggested: string;
  agree: { luna: boolean; jev: boolean; jev_pass1: boolean; jev_pass2: boolean; knn: boolean };
  jev_p: number; jev_p_current: number; knn_top: string | null; knn_share_suggested: number; luna_p: number | null;
};

export const TIER3_MIN_JEV = 0.3;

/** Pure: rank one eval record. Returns null when the layers don't agree on a different folder. */
export function candidateFor(r: EvalItemRec, current: string): Omit<Candidate, "id" | "current"> | null {
  if (r.error || !r.luna || !r.jev) return null;
  const L = r.luna.choice;
  if (!L || L === "other" || L === current) return null;
  const j1 = r.jev.pass1.choice, j2 = r.jev.pass2.choice;
  const k = r.knn["10"] ?? r.knn[10 as unknown as string] ?? Object.values(r.knn)[0];
  const K = k?.top ?? null;
  const jevP = r.jev.mean_prob?.[L] ?? 0;
  const jevCur = r.jev.mean_prob?.[current] ?? 0;
  const agree = { luna: true, jev: j1 === L && j2 === L, jev_pass1: j1 === L, jev_pass2: j2 === L, knn: K === L };
  let tier: Tier | null = null;
  if (agree.jev && agree.knn) tier = 1;
  else if (agree.jev) tier = 2;
  else if ((agree.jev_pass1 || agree.jev_pass2 || jevP >= TIER3_MIN_JEV) && jevP > jevCur) tier = 3;
  if (!tier) return null;
  return { tier, suggested: L, agree, jev_p: round3(jevP), jev_p_current: round3(jevCur), knn_top: K, knn_share_suggested: round3(k?.vote_share?.[L] ?? 0), luna_p: r.luna.p };
}
const round3 = (x: number) => Math.round(x * 1000) / 1000;

function latestRecords(ctx: Ctx): { dir: string; at: string; recs: EvalItemRec[] } | { missing: "no_eval" | "no_records"; dir?: string; at?: string } {
  const le = ctx.settings.get("latest_eval");
  if (!le) return { missing: "no_eval" };
  const f = path.join(ctx.paths.eval, le.dir, "items.json");
  if (!fs.existsSync(f)) return { missing: "no_records", dir: le.dir, at: le.at };
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  return { dir: le.dir, at: le.at, recs: (j.items ?? j) as EvalItemRec[] };
}

/** Folders a pending (not yet applied) taxonomy change would remove: don't suggest moving posts INTO them. */
function pendingRemoved(ctx: Ctx): Set<string> {
  const applied = ctx.db.prepare("SELECT 1 FROM taxonomy_changes WHERE status='applied'").get();
  if (applied) return new Set();
  const active = new Set((ctx.db.prepare("SELECT slug FROM folders WHERE active=1").all() as { slug: string }[]).map((r) => r.slug));
  return new Set([...convertedSlugs(CURRENT_PLAN)].filter((s) => active.has(s)));
}

export function labelCandidates(ctx: Ctx, opts: { withItems?: boolean } = { withItems: true }) {
  const confirmed = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE source='seed' AND label_source='user'").get() as { n: number }).n;
  const seedTotal = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE source='seed' AND status!='archived'").get() as { n: number }).n;
  const lastBatch = ctx.db.prepare("SELECT batch, COUNT(*) n, MAX(created_at) at, MIN(action) action FROM label_reviews WHERE undone_at IS NULL GROUP BY batch ORDER BY MAX(id) DESC LIMIT 1").get() as { batch: string; n: number; at: string; action: string } | undefined;
  const base = { confirmed, seed_total: seedTotal, undo: lastBatch ? { batch: lastBatch.batch, n: lastBatch.n, at: lastBatch.at } : null };
  const L = latestRecords(ctx);
  if ("missing" in L) return { available: false as const, reason: L.missing, eval: L.dir ? { dir: L.dir, at: L.at } : null, ...base, counts: { 1: 0, 2: 0, 3: 0, total: 0 }, skipped_pending: 0, cands: [] as Candidate[], items: [] };
  const active = new Set((ctx.db.prepare("SELECT slug FROM folders WHERE active=1").all() as { slug: string }[]).map((r) => r.slug));
  const removed = pendingRemoved(ctx);
  const rows = new Map((ctx.db.prepare("SELECT * FROM items WHERE source='seed' AND status!='archived'").all() as (ItemRow & { label_source: string | null })[]).map((r) => [r.id, r]));
  const out: Candidate[] = [];
  let skipped = 0;
  for (const r of L.recs) {
    const row = rows.get(r.id);
    // reviewed already, moved since the test, or no longer filed
    if (!row || row.label_source === "user" || row.state === "to_sort" || !row.folder_slug || row.folder_slug !== r.truth) continue;
    const c = candidateFor(r, row.folder_slug);
    if (!c || !active.has(c.suggested)) continue;
    if (removed.has(c.suggested)) { skipped++; continue; }
    out.push({ id: r.id, current: row.folder_slug, ...c });
  }
  out.sort((a, b) => a.tier - b.tier || b.jev_p - a.jev_p);
  const counts = { 1: 0, 2: 0, 3: 0, total: out.length } as Record<string, number>;
  for (const c of out) counts[c.tier]++;
  const rank = new Map<string, number>();
  if (opts.withItems !== false) {
    const order = ctx.db.prepare("SELECT id FROM items WHERE status!='archived' ORDER BY save_seq DESC").all() as { id: string }[];
    order.forEach((o, i) => rank.set(o.id, i));
  }
  const items = opts.withItems === false ? [] : out.map((c) => {
    const row = rows.get(c.id)!;
    return { ...c, item: toApiItem(row, rank.get(c.id) ?? 0) };
  });
  return { available: true as const, eval: { dir: L.dir, at: L.at }, ...base, counts, skipped_pending: skipped, cands: out, items };
}

type Row = { id: string; folder_slug: string | null; state: string; label_source: string | null; filed_at: string | null; current_decision_id: number | null; source: string };

/** One review action inside a transaction. Returns the label_reviews id. */
export function recordReview(ctx: Ctx, batch: string, evalDir: string | null, id: string, action: "accept" | "keep" | "other", slug: string, now: string) { return applyOne(ctx, batch, evalDir, id, action, slug, now); }
function applyOne(ctx: Ctx, batch: string, evalDir: string | null, id: string, action: "accept" | "keep" | "other", slug: string, now: string) {
  const row = ctx.db.prepare("SELECT id, folder_slug, state, label_source, filed_at, current_decision_id, source FROM items WHERE id=?").get(id) as Row | undefined;
  if (!row) throw new HttpError(404, "not_found", "Item not found");
  if (!ctx.db.prepare("SELECT 1 FROM folders WHERE slug=? AND active=1").get(slug)) throw new HttpError(400, "bad_folder", `Unknown folder ${slug}`);
  let correctionId: number | null = null;
  if (row.folder_slug !== slug) {
    const c = ctx.db.prepare("INSERT INTO corrections (item_id, from_slug, to_slug, decision_id, made_rule_id, created_at) VALUES (?,?,?,?,?,?)")
      .run(id, row.folder_slug, slug, row.current_decision_id, null, now);
    correctionId = Number(c.lastInsertRowid);
  }
  // moved away: keep the old folder as a tag (e.g. SwiftUI .glassEffect moved out of Animation still shows under "Animation")
  const added = addMovedTag(ctx, id, row.folder_slug, slug);
  const r = ctx.db.prepare(`INSERT INTO label_reviews (batch, item_id, eval_dir, action, from_slug, to_slug, prev_state, prev_label_source, prev_filed_at, correction_id, created_at, added_tag)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(batch, id, evalDir, action, row.folder_slug, slug, row.state, row.label_source, row.filed_at, correctionId, now, added);
  ctx.db.prepare("UPDATE items SET folder_slug=?, state='confirmed', label_source='user', suggested_slug=NULL, filed_at=? WHERE id=?").run(slug, now, id);
  return Number(r.lastInsertRowid);
}

const newBatch = () => "b-" + crypto.randomBytes(5).toString("hex");

export function reviewLabel(ctx: Ctx, id: string, action: "accept" | "keep" | "other", slug?: string) {
  const row = ctx.db.prepare("SELECT folder_slug FROM items WHERE id=?").get(id) as { folder_slug: string | null } | undefined;
  if (!row) throw new HttpError(404, "not_found", "Item not found");
  let to = slug;
  if (action === "keep") to = row.folder_slug ?? undefined;
  if (action === "accept" && !to) {
    to = labelCandidates(ctx, { withItems: false }).cands.find((x) => x.id === id)?.suggested;
    if (!to) throw new HttpError(400, "no_suggestion", "No suggestion for this post");
  }
  if (!to) throw new HttpError(400, "invalid", "Pick a folder");
  const batch = newBatch();
  const le = ctx.settings.get("latest_eval");
  ctx.db.transaction(() => applyOne(ctx, batch, le?.dir ?? null, id, action, to!, nowIso()))();
  ctx.settings.touch();
  return { batch, n: 1, ids: [id] };
}

/** "Accept all where all three agree" (tier 1), or every candidate of the given tiers. */
export function bulkAccept(ctx: Ctx, tiers: Tier[] = [1]) {
  const c = labelCandidates(ctx, { withItems: false });
  if (!c.available) throw new HttpError(400, "no_records", "Run the accuracy test first");
  const list = c.cands.filter((x) => tiers.includes(x.tier));
  if (!list.length) throw new HttpError(400, "nothing", "Nothing to accept");
  const batch = newBatch();
  const now = nowIso();
  ctx.db.transaction(() => { for (const x of list) applyOne(ctx, batch, c.eval?.dir ?? null, x.id, "accept", x.suggested, now); })();
  ctx.settings.touch();
  return { batch, n: list.length, ids: list.map((x) => x.id) };
}

/** Undo the most recent action/batch (or a given batch): restores folder, state and label source. */
export function undoLabels(ctx: Ctx, batch?: string) {
  const b = batch ?? (ctx.db.prepare("SELECT batch FROM label_reviews WHERE undone_at IS NULL ORDER BY id DESC LIMIT 1").get() as { batch: string } | undefined)?.batch;
  if (!b) throw new HttpError(400, "nothing", "Nothing to undo");
  const rows = ctx.db.prepare("SELECT * FROM label_reviews WHERE batch=? AND undone_at IS NULL ORDER BY id DESC").all(b) as
    { id: number; item_id: string; from_slug: string | null; prev_state: string; prev_label_source: string | null; prev_filed_at: string | null; correction_id: number | null; added_tag: string | null }[];
  if (!rows.length) throw new HttpError(404, "not_found", "That action was already undone");
  const now = nowIso();
  ctx.db.transaction(() => {
    for (const r of rows) {
      ctx.db.prepare("UPDATE items SET folder_slug=?, state=?, label_source=?, filed_at=? WHERE id=?").run(r.from_slug, r.prev_state, r.prev_label_source, r.prev_filed_at, r.item_id);
      if (r.correction_id) ctx.db.prepare("DELETE FROM corrections WHERE id=?").run(r.correction_id);
      if (r.added_tag) removeTag(ctx, r.item_id, r.added_tag);
      ctx.db.prepare("UPDATE label_reviews SET undone_at=? WHERE id=?").run(now, r.id);
    }
  })();
  ctx.settings.touch();
  return { batch: b, n: rows.length, ids: rows.map((r) => r.item_id) };
}
