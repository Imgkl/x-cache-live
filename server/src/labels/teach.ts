/**
 * Teach (#teach): the fuzzy posts, picked to cover every unclear boundary, one tap each. Sources:
 *  - posts filed with the Unsure mark (current folder vs the judge's runner-up);
 *  - posts the owner filed by hand where the last relabel's judge disagreed (owner's folder vs the judge's pick).
 * The set is built once (settings.teach_set), round-robin over boundaries so each gets a few examples, and stays until
 * regenerated. An answer is recorded like a Review labels action (label_reviews, batch "teach-…"), so Undo works.
 */
import type { Ctx } from "../context.js";
import { toApiItem, type ItemRow } from "../api/serialize.js";
import { HttpError, nowIso } from "../util.js";
import { recordReview } from "./review.js";
import { mergedInto, type Plan } from "./plan.js";

export type TeachItem = { id: string; current: string; alt: string; reason: string | null; source: "unsure" | "judge_vs_you"; pair: string };
export type TeachSet = { created_at: string; items: TeachItem[] };

const pairKey = (a: string, b: string) => [a, b].sort().join("|");

/** Reasons the judge gave in the last applied relabel, by post id. */
function relabelProposals(ctx: Ctx): { plan: Plan | null; byId: Map<string, { from: string; target: string | null; reason: string | null; yours: boolean }> } {
  const r = ctx.db.prepare("SELECT plan_json, proposals_json FROM taxonomy_changes WHERE status='applied' AND json_extract(plan_json,'$.relabel')='all' ORDER BY id DESC LIMIT 1").get() as { plan_json: string; proposals_json: string } | undefined;
  if (!r) return { plan: null, byId: new Map() };
  const props = JSON.parse(r.proposals_json) as { id: string; from: string; target: string | null; reason?: string | null; yours?: boolean }[];
  return { plan: JSON.parse(r.plan_json) as Plan, byId: new Map(props.map((p) => [p.id, { from: p.from, target: p.target, reason: p.reason ?? null, yours: !!p.yours }])) };
}

/** Every fuzzy post right now, before picking. */
export function fuzzyPosts(ctx: Ctx): TeachItem[] {
  const active = new Set((ctx.db.prepare("SELECT slug FROM folders WHERE active=1").all() as { slug: string }[]).map((r) => r.slug));
  const { plan, byId } = relabelProposals(ctx);
  const answered = new Set((ctx.db.prepare("SELECT item_id FROM label_reviews WHERE batch LIKE 'teach-%' AND undone_at IS NULL").all() as { item_id: string }[]).map((r) => r.item_id));
  const out = new Map<string, TeachItem>();
  const reasonFor = (id: string, decisionId: number | null) => {
    const p = byId.get(id);
    if (p?.reason) return p.reason;
    if (!decisionId) return null;
    const d = ctx.db.prepare("SELECT luna_json FROM decisions WHERE id=?").get(decisionId) as { luna_json: string | null } | undefined;
    try { return d?.luna_json ? (JSON.parse(d.luna_json).reason ?? null) : null; } catch { return null; }
  };
  // 1. Unsure posts
  const uns = ctx.db.prepare("SELECT id, folder_slug, suggested_slug, current_decision_id FROM items WHERE unsure=1 AND status='active' AND state!='to_sort' AND folder_slug IS NOT NULL AND suggested_slug IS NOT NULL").all() as { id: string; folder_slug: string; suggested_slug: string; current_decision_id: number | null }[];
  for (const r of uns) {
    if (answered.has(r.id) || !active.has(r.folder_slug) || !active.has(r.suggested_slug) || r.folder_slug === r.suggested_slug) continue;
    out.set(r.id, { id: r.id, current: r.folder_slug, alt: r.suggested_slug, reason: reasonFor(r.id, r.current_decision_id), source: "unsure", pair: pairKey(r.folder_slug, r.suggested_slug) });
  }
  // 2. the owner's hand-filed posts the judge disagreed with
  if (plan) {
    for (const [id, p] of byId) {
      if (!p.yours || !p.target || answered.has(id) || out.has(id)) continue;
      const row = ctx.db.prepare("SELECT folder_slug, label_source, status, state FROM items WHERE id=?").get(id) as { folder_slug: string | null; label_source: string | null; status: string; state: string } | undefined;
      if (!row || row.status !== "active" || row.state === "to_sort" || !row.folder_slug || row.label_source !== "user") continue;
      const cur = row.folder_slug;
      if (cur !== mergedInto(plan, p.from) || cur === p.target || !active.has(p.target)) continue; // moved since, or now agrees
      out.set(id, { id, current: cur, alt: p.target, reason: p.reason, source: "judge_vs_you", pair: pairKey(cur, p.target) });
    }
  }
  return [...out.values()];
}

/** Order the fuzzy posts boundary by boundary (biggest boundaries first), so one call is decided at a time. With n below
 *  the total, pick round-robin over boundaries instead, so every boundary still gets examples. */
export function pickTeachSet(all: TeachItem[], n: number): TeachItem[] {
  const groups = new Map<string, TeachItem[]>();
  for (const t of all) groups.set(t.pair, [...(groups.get(t.pair) ?? []), t]);
  const order = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).map(([k]) => k);
  if (n >= all.length) return order.flatMap((k) => groups.get(k)!);
  const picked: TeachItem[] = [];
  for (let round = 0; picked.length < n; round++) {
    let any = false;
    for (const k of order) { const g = groups.get(k)!; if (g[round]) { picked.push(g[round]); any = true; if (picked.length >= n) break; } }
    if (!any) break;
  }
  return picked;
}

/** Default: every fuzzy post. */
export function buildTeachSet(ctx: Ctx, n = 1000): TeachSet {
  const set: TeachSet = { created_at: nowIso(), items: pickTeachSet(fuzzyPosts(ctx), n) };
  ctx.settings.set("teach_set", set);
  return set;
}

export function teachList(ctx: Ctx, opts: { withItems?: boolean } = { withItems: true }) {
  let set = ctx.settings.get("teach_set");
  if (!set) set = buildTeachSet(ctx);
  const answered = new Set((ctx.db.prepare("SELECT item_id FROM label_reviews WHERE batch LIKE 'teach-%' AND undone_at IS NULL").all() as { item_id: string }[]).map((r) => r.item_id));
  const active = new Set((ctx.db.prepare("SELECT slug FROM folders WHERE active=1").all() as { slug: string }[]).map((r) => r.slug));
  // unbookmarked (or queued to be) posts leave the set: "not worth keeping" is an answer too
  const gone = new Set((ctx.db.prepare("SELECT id FROM items WHERE status!='active' OR unbookmark_queued_at IS NOT NULL").all() as { id: string }[]).map((r) => r.id));
  const remaining = set.items.filter((t) => !answered.has(t.id) && !gone.has(t.id) && active.has(t.current) && active.has(t.alt));
  const lastBatch = ctx.db.prepare("SELECT batch, COUNT(*) n, MAX(created_at) at FROM label_reviews WHERE batch LIKE 'teach-%' AND undone_at IS NULL GROUP BY batch ORDER BY MAX(id) DESC LIMIT 1").get() as { batch: string; n: number; at: string } | undefined;
  const pairs: Record<string, number> = {};
  for (const t of remaining) pairs[t.pair] = (pairs[t.pair] ?? 0) + 1;
  const rank = new Map<string, number>();
  if (opts.withItems !== false) (ctx.db.prepare("SELECT id FROM items WHERE status!='archived' ORDER BY save_seq DESC").all() as { id: string }[]).forEach((o, i) => rank.set(o.id, i));
  const items = opts.withItems === false ? [] : remaining.map((t) => {
    const row = ctx.db.prepare("SELECT * FROM items WHERE id=?").get(t.id) as ItemRow;
    return { ...t, item: toApiItem(row, rank.get(t.id) ?? 0) };
  });
  const fuzzyTotal = fuzzyPosts(ctx).length;
  const learned = ctx.settings.get("learned_rules") || [];
  const learnedAt = learned.reduce<string | null>((m, r) => (!m || r.at > m ? r.at : m), null);
  const refiled = ctx.db.prepare("SELECT MAX(finished_at) at FROM runs WHERE kind='reclassify' AND status IN ('ok','partial') AND json_extract(params_json,'$.scope')='unlabelled' AND json_extract(params_json,'$.dry')=0").get() as { at: string | null };
  const refileDue = !!learnedAt && (!refiled.at || refiled.at < learnedAt);
  return { refile_due: refileDue, learned_at: learnedAt, refiled_at: refiled.at, total: set.items.length, done: set.items.length - remaining.length, left: remaining.length, created_at: set.created_at, fuzzy_total: fuzzyTotal, pairs, undo: lastBatch ? { batch: lastBatch.batch, n: lastBatch.n, at: lastBatch.at } : null, items };
}

/** One answer: the chosen folder becomes the owner's label (state confirmed, label_source user), recorded for Undo. */
export function teachAnswer(ctx: Ctx, id: string, slug: string) {
  const set = ctx.settings.get("teach_set");
  const t = set?.items.find((x) => x.id === id);
  if (!t) throw new HttpError(404, "not_found", "Not in the teach set");
  const action = slug === t.current ? "keep" : slug === t.alt ? "accept" : "other";
  const batch = `teach-${id}`;
  ctx.db.transaction(() => recordReview(ctx, batch, null, id, action, slug, nowIso()))();
  ctx.db.prepare("UPDATE items SET unsure=0, suggested_slug=NULL WHERE id=?").run(id);
  ctx.settings.touch();
  return { batch, n: 1, ids: [id], action };
}
