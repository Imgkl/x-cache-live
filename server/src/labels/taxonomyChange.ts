/**
 * Reviewable taxonomy change. Nothing changes until Apply:
 *  1. Preview (a job): re-asks the classifier with the NEW folder list. Plans up to v3 only re-file the posts in the
 *     converted folders (Luna letter + Jev + kNN vote); the v4 "kinds" plan re-files EVERY post with the judge (JSON
 *     answer with runner-up) against the filing guide, with Jev grading the pick and answering the new tag questions.
 *  2. Review: proposals grouped by target folder, per-post override.
 *  3. Apply (one transaction): taxonomy.yaml backed up, taxonomy_version++, folders deactivated / merged / renamed /
 *     re-described / added, posts tagged and moved (or sent to To sort), new tags added to Jev's yes/no questions.
 *     Posts the owner filed by hand keep their folder in a relabel (merges still move them).
 *  4. Roll back restores the exact previous state (another version bump; versions only go forward).
 */
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "../context.js";
import type { RunHandle, JobResult } from "../jobs/runner.js";
import { buildTaxonomy, loadTaxonomy, type FolderRow, type Taxonomy } from "../taxonomy.js";
import { loadIndex, knn, fromBlob, type KnnIndex } from "../classify/knn.js";
import { decide } from "../classify/luna.js";
import { jev as runJev, JEV_TAGS, type JevTag } from "../classify/jev.js";
import { judge, judgeOpts, pickExamples, type JudgeExample } from "../classify/judge.js";
import { scores } from "../classify/policy.js";
import { stopsRun } from "../providers/http.js";
import { endOnProviderError } from "../jobs/sync.js";
import { bumpTaxonomy } from "../jobs/suggest.js";
import { toApiItem, type ItemRow } from "../api/serialize.js";
import { HttpError, nowIso, pool } from "../util.js";
import { CURRENT_PLAN, PLANS, convertedSlugs, goneSlugs, mergedInto, planTags, type Plan } from "./plan.js";
import { NO_TAG, SEED_ALIAS, deriveLabel, normalizeTags, renameTag } from "../tags/folderTags.js";

/** Luna decision (~1,500 input tokens) + Jev (~2,700 input tokens) per post, today's prices. */
export const PREVIEW_PER_POST = 0.0003;
/** Jev's probability for the judge's folder at or above this = filed silently; below = filed with the Unsure mark. */
export const RELABEL_SURE_P = 0.7;

export type Proposal = {
  id: string; from: string; tags: string[];
  target: string | null; agree: "all" | "two" | "none";
  votes: { luna: string | null; jev: string | null; knn: string | null };
  jev_p: number | null; knn_share: number | null; suggested: string | null; error?: string;
  /** v4 relabel extras */
  runner_up?: string | null; reason?: string | null; sure?: boolean; yours?: boolean;
};

const activeRows = (ctx: Ctx) => ctx.db.prepare("SELECT * FROM folders WHERE active=1 ORDER BY position").all() as FolderRow[];

/** Plans apply in order: the oldest one whose folders still exist is the default; once all are applied, the newest. */
export function defaultPlan(ctx: Ctx): Plan {
  const active = new Set(activeRows(ctx).map((f) => f.slug));
  const plans = Object.values(PLANS).reverse(); // PLANS lists newest first
  for (const p of plans) if ([...goneSlugs(p)].some((s) => active.has(s))) return p;
  return plans[plans.length - 1];
}
export function planById(id: string | undefined | null): Plan {
  if (!id) throw new HttpError(400, "bad_plan", "No plan given");
  const p = PLANS[id];
  if (!p) throw new HttpError(400, "bad_plan", `Unknown plan ${id}`);
  return p;
}

/** The folder list after the plan, in letter order: kept folders (renamed, re-described), then added ones. */
export function proposedFolders(ctx: Ctx, plan: Plan = CURRENT_PLAN) {
  const gone = goneSlugs(plan);
  const kept = activeRows(ctx).filter((f) => !gone.has(f.slug)).map((f) => {
    const d = plan.describe[f.slug];
    const r = plan.rename?.[f.slug];
    return { slug: f.slug, name: r?.name ?? f.name, description: d?.description ?? f.description, typical: d?.typical ?? f.typical, not_for: d?.not_for ?? f.not_for ?? "" };
  });
  const added = plan.add.filter((a) => !kept.some((k) => k.slug === a.slug));
  return [...kept, ...added.map((a) => ({ slug: a.slug, name: a.name, description: a.description, typical: a.typical, not_for: a.not_for }))];
}

export function proposedTaxonomy(ctx: Ctx, plan: Plan = CURRENT_PLAN): Taxonomy {
  return buildTaxonomy(ctx.settings.get("taxonomy_version") + 1, proposedFolders(ctx, plan));
}

/** The tag a post gets for leaving `slug` under this plan (converted or merged folder), else null. */
const tagFor = (plan: Plan, slug: string | null | undefined) =>
  plan.convert.find((c) => c.slug === slug)?.tag ?? (plan.merge ?? []).find((m) => m.slug === slug)?.tag ?? null;

/** Jev's yes/no questions for the proposed taxonomy: topic tags of the proposed folders, the plan's tags, the existing
 *  converted tags, then the fixed tags not already covered. */
export function proposedTagQuestions(ctx: Ctx, plan: Plan): JevTag[] {
  const out: JevTag[] = [];
  const labels = new Set<string>();
  const tagLabelCol = new Map((ctx.db.prepare("SELECT slug, tag_label, tag_enabled FROM folders").all() as { slug: string; tag_label: string | null; tag_enabled: number }[]).map((r) => [r.slug, r]));
  for (const f of proposedFolders(ctx, plan)) {
    if (NO_TAG.has(f.slug)) continue;
    const col = tagLabelCol.get(f.slug);
    if (col && col.tag_enabled === 0) continue;
    const label = plan.rename?.[f.slug]?.tag_label ?? col?.tag_label?.trim() ?? deriveLabel(f.slug, f.name);
    if (labels.has(label)) continue;
    out.push([`ft_${f.slug.replace(/[^a-z0-9]+/g, "_")}`, label, [f.description, f.typical ? `Typical: ${f.typical}.` : ""].filter(Boolean).join(" "), "topic"]);
    labels.add(label);
  }
  for (const t of [...planTags(plan), ...(ctx.settings.get("converted_tags") || [])]) {
    const label = plan.rename_tags?.[t.label] ?? t.label;
    if (labels.has(label)) continue;
    out.push([t.key, label, t.criteria]);
    labels.add(label);
  }
  const slugOfLabel = new Map<string, string>();
  for (const m of plan.merge ?? []) slugOfLabel.set(m.slug, m.tag);
  const replaced = new Set([...planTags(plan), ...(ctx.settings.get("converted_tags") || [])].flatMap((t) => (t as { replaces?: string[] }).replaces ?? []));
  const covered = (label: string) => labels.has(label) || replaced.has(label) || (plan.rename_tags?.[label] != null && labels.has(plan.rename_tags[label])) || (SEED_ALIAS[label] != null && (slugOfLabel.has(SEED_ALIAS[label]) || labels.has(plan.rename?.[SEED_ALIAS[label]]?.tag_label ?? "")));
  for (const [k, l] of JEV_TAGS) if (!covered(l)) { out.push([k, l]); labels.add(l); }
  return out;
}

function affectedIds(ctx: Ctx, plan: Plan) {
  if (plan.relabel === "all") {
    return (ctx.db.prepare("SELECT id FROM items WHERE status!='archived' ORDER BY save_seq DESC").all() as { id: string }[]).map((r) => r.id);
  }
  const gone = [...convertedSlugs(plan)];
  if (!gone.length) return [];
  return (ctx.db.prepare(`SELECT id FROM items WHERE status!='archived' AND state!='to_sort' AND folder_slug IN (${gone.map(() => "?").join(",")}) ORDER BY save_seq DESC`)
    .all(...gone) as { id: string }[]).map((r) => r.id);
}

/** What the change would do, with live counts (GET /api/taxonomy/change). */
export function planSummary(ctx: Ctx, plan: Plan = CURRENT_PLAN) {
  const rows = ctx.db.prepare("SELECT * FROM folders").all() as FolderRow[];
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  const count = (slug: string) => (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE folder_slug=? AND status!='archived' AND state!='to_sort'").get(slug) as { n: number }).n;
  const movedOut = (slug: string) => (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE orig_folder_slug=? AND (folder_slug IS NULL OR folder_slug!=?) AND status!='archived'").get(slug, slug) as { n: number }).n;
  const isActive = (slug: string) => bySlug.get(slug)?.active === 1;
  const convert = plan.convert.filter((c) => bySlug.has(c.slug)).map((c) => ({ ...c, name: bySlug.get(c.slug)!.name, active: isActive(c.slug), posts: count(c.slug), already_moved: movedOut(c.slug) }));
  const dissolve = plan.dissolve.filter((d) => bySlug.has(d.slug)).map((d) => ({ ...d, name: bySlug.get(d.slug)!.name, active: isActive(d.slug), posts: count(d.slug) }));
  const merge = (plan.merge ?? []).filter((m) => bySlug.has(m.slug)).map((m) => ({ ...m, name: bySlug.get(m.slug)!.name, into_name: plan.rename?.[m.into]?.name ?? bySlug.get(m.into)?.name ?? m.into, active: isActive(m.slug), posts: count(m.slug) }));
  const rename = Object.entries(plan.rename ?? {}).filter(([s]) => isActive(s)).map(([slug, r]) => ({ slug, from: bySlug.get(slug)!.name, to: r.name, tag: r.tag_label }));
  const add = plan.add.map((a) => ({ ...a, exists: isActive(a.slug) }));
  const describe = Object.entries(plan.describe).filter(([s]) => isActive(s) && !goneSlugs(plan).has(s)).map(([slug, d]) => {
    const f = bySlug.get(slug)!;
    return { slug, name: plan.rename?.[slug]?.name ?? f.name, before: { description: f.description, typical: f.typical, not_for: f.not_for ?? "" }, after: d, changed: f.description !== d.description || (f.not_for ?? "") !== d.not_for || f.typical !== d.typical };
  });
  const affected = affectedIds(ctx, plan).length;
  const yours = plan.relabel ? (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE status!='archived' AND label_source='user'").get() as { n: number }).n : 0;
  const applicable = convert.some((c) => c.active) || dissolve.some((d) => d.active) || merge.some((m) => m.active);
  return {
    id: plan.id, applicable, affected, yours, relabel: plan.relabel ?? null, estimate_usd: Math.round(affected * PREVIEW_PER_POST * 1e4) / 1e4,
    convert, dissolve, merge, rename, add, kind_tags: plan.kind_tags ?? [], describe,
    keep: Object.entries(plan.keep_note).filter(([s]) => isActive(s)).map(([slug, note]) => ({ slug, name: plan.rename?.[slug]?.name ?? bySlug.get(slug)!.name, note })),
    folders_after: proposedFolders(ctx, plan).map((f) => ({ slug: f.slug, name: f.name })),
    taxonomy_version: ctx.settings.get("taxonomy_version"),
  };
}

/** Combine the three layers for one post (plans up to v3). Pure. */
export function proposalFrom(votes: Proposal["votes"], score: Record<string, number>, valid: Set<string>): Pick<Proposal, "target" | "agree" | "suggested"> {
  const v = (x: string | null) => (x && x !== "other" && valid.has(x) ? x : null);
  const L = v(votes.luna), J = v(votes.jev), K = v(votes.knn);
  const ranked = Object.entries(score).filter(([s]) => valid.has(s)).sort((a, b) => b[1] - a[1]);
  const suggested = ranked[0]?.[0] ?? L ?? J ?? K;
  if (L && L === J && J === K) return { target: L, agree: "all", suggested: L };
  for (const [a, b] of [[L, J], [L, K], [J, K]] as const) if (a && a === b) return { target: a, agree: "two", suggested: a };
  return { target: null, agree: "none", suggested: suggested ?? null };
}

/** The repo's default guide (config/guide.md) installed into data/config when a plan relabels; the old one is kept as a backup. */
function installGuide(ctx: Ctx, tag: string): string | null {
  const src = path.join(ctx.cfg.configDefaultsDir, "guide.md");
  if (!fs.existsSync(src)) return null;
  let backup: string | null = null;
  if (fs.existsSync(ctx.paths.guide)) {
    backup = path.join(path.dirname(ctx.paths.guide), `guide.${tag}-${nowIso().replace(/[:.]/g, "-")}.md.bak`);
    fs.copyFileSync(ctx.paths.guide, backup);
  }
  fs.copyFileSync(src, ctx.paths.guide);
  return backup ? path.basename(backup) : null;
}

export async function runTaxonomyPreview(ctx: Ctx, run: RunHandle, plan: Plan = CURRENT_PLAN): Promise<JobResult> {
  const ids = affectedIds(ctx, plan);
  if (!ids.length) return { status: "failed", error: "No posts are in the folders this change converts" };
  const tax = proposedTaxonomy(ctx, plan);
  const valid = new Set(tax.folders.map((f) => f.slug));
  const gone = goneSlugs(plan);
  const relabel = plan.relabel === "all";
  // the preview already reads the new guide; the backup it makes is what a rollback restores
  const guideBackup = relabel ? installGuide(ctx, "preview") : null;
  // similar posts. Up to v3: everything outside the converted folders. v4 relabel: only posts the owner filed by hand
  // (the keyword labels are what the relabel replaces), with merged folders mapped to their target.
  const full = loadIndex(ctx);
  const idx: KnnIndex = { ids: [], slugs: [], vecs: [], dim: full.dim };
  const userIds = relabel ? new Set((ctx.db.prepare("SELECT id FROM items WHERE label_source='user'").all() as { id: string }[]).map((r) => r.id)) : null;
  full.ids.forEach((id, i) => {
    const slug = mergedInto(plan, full.slugs[i])!;
    if (!valid.has(slug)) return;
    if (userIds && !userIds.has(id)) return;
    idx.ids.push(id); idx.slugs.push(slug); idx.vecs.push(full.vecs[i]);
  });
  if (!idx.ids.length) full.ids.forEach((id, i) => { const slug = mergedInto(plan, full.slugs[i])!; if (valid.has(slug)) { idx.ids.push(id); idx.slugs.push(slug); idx.vecs.push(full.vecs[i]); } });
  const T = ctx.settings.get("thresholds");
  const mode = ctx.settings.effectivePolicyMode();
  const name = (s: string | null | undefined) => { const m = mergedInto(plan, s); return m === "other" ? "Other" : m ? tax.folders.find((f) => f.slug === m)?.name ?? m : "none"; };
  const tagQs = proposedTagQuestions(ctx, plan);
  const jo = relabel ? judgeOpts(ctx, { guide: true, images: false, user_examples: true, author: false }) : null;
  const proposals: Proposal[] = [];
  let done = 0, fatal: unknown = null;
  run.stats = { posts: ids.length, plan: plan.id };
  await pool(ids, ctx.cfg.concurrency, async (id) => {
    if (fatal) return;
    const r = ctx.db.prepare("SELECT i.id, i.folder_slug, i.state, i.label_source, i.text_block, i.caption, e.vector FROM items i LEFT JOIN embeddings e ON e.item_id=i.id WHERE i.id=?").get(id) as
      { id: string; folder_slug: string | null; state: string; label_source: string | null; text_block: string; caption: string | null; vector: Buffer | null };
    const k = r.vector ? knn(idx, fromBlob(r.vector), T.knn_k, new Set([id])) : null;
    const pool15 = r.vector ? knn(idx, fromBlob(r.vector), Math.max(15, T.knn_k), new Set([id])).neighbours : [];
    const examples: JudgeExample[] = pickExamples(ctx, pool15.map((n) => n.id), T.examples_n, true, name);
    const [d, j] = await Promise.allSettled([
      jo ? judge(ctx, tax, examples, r.text_block, r.caption, [], null, jo, run.id) : decide(ctx, tax, examples, r.text_block, r.caption, run.id, mode === "logprobs"),
      runJev(ctx, tax, id, r.text_block, r.caption, run.id, tagQs),
    ]);
    for (const x of [d, j]) if (x.status === "rejected" && stopsRun(x.reason)) fatal = x.reason;
    const luna = d.status === "fulfilled" ? d.value : null;
    const jv = j.status === "fulfilled" ? j.value : null;
    const votes = { luna: luna?.choice ?? null, jev: jv?.agree ? jv.pass1.choice : null, knn: k?.top ?? null };
    const errs = [d.status === "rejected" ? `Luna: ${(d.reason as Error).message}` : "", j.status === "rejected" ? `Jev: ${(j.reason as Error).message}` : ""].filter(Boolean).join("; ");
    const from = r.folder_slug ?? "to-sort";
    const leaveTag = tagFor(plan, r.folder_slug);
    let p: Pick<Proposal, "target" | "agree" | "suggested"> & Partial<Proposal>;
    if (jo) {
      // v4: the judge decides; Jev grades the pick and the runner-up is the fallback
      const choice = luna && luna.choice !== "other" && valid.has(luna.choice) ? luna.choice : null;
      const jp = choice && jv ? jv.mean_prob[choice] ?? 0 : null;
      const ru = luna?.runner_up && valid.has(luna.runner_up) ? luna.runner_up : null;
      const sure = jp != null && jp >= RELABEL_SURE_P;
      const agree: Proposal["agree"] = choice && jv ? (jv.choice === choice && k?.top === choice ? "all" : jv.choice === choice || k?.top === choice ? "two" : "none") : "none";
      p = { target: choice, agree, suggested: ru ?? choice, runner_up: ru, reason: luna?.reason ?? null, sure, yours: r.label_source === "user", jev_p: jp == null ? null : Math.round(jp * 1000) / 1000 };
    } else {
      const sc = scores({ mode, knn: k, luna, jev: jv });
      p = { ...proposalFrom(votes, sc, valid), jev_p: jv ? Math.round((jv.mean_prob[votes.luna ?? ""] ?? jv.p) * 1000) / 1000 : null };
    }
    const planTagLabels = new Set(planTags(plan).map((t) => t.label));
    const jevTags = (jv?.tag_labels ?? []).filter((t) => planTagLabels.has(t));
    proposals.push({ id, from, tags: [...new Set([...(leaveTag ? [leaveTag] : []), ...jevTags])], ...p, votes,
      jev_p: p.jev_p ?? null,
      knn_share: k ? Math.round((k.vote_share[p.target ?? p.suggested ?? ""] ?? 0) * 1000) / 1000 : null, ...(errs ? { error: errs } : {}) } as Proposal);
    run.progress(++done, ids.length, `Proposing folders ${done}/${ids.length}`);
  });
  if (fatal) return endOnProviderError(ctx, run, fatal, { done });
  const order = new Map(ids.map((id, i) => [id, i]));
  proposals.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  ctx.db.transaction(() => {
    ctx.db.prepare("UPDATE taxonomy_changes SET status='discarded' WHERE status='preview'").run();
    ctx.db.prepare("INSERT INTO taxonomy_changes (run_id, created_at, status, from_version, plan_json, proposals_json, result_json) VALUES (?,?,?,?,?,?,?)")
      .run(run.id, nowIso(), "preview", ctx.settings.get("taxonomy_version"), JSON.stringify(plan), JSON.stringify(proposals), guideBackup ? JSON.stringify({ guide_backup: guideBackup }) : null);
  })();
  const stats = {
    posts: ids.length, all_three: proposals.filter((p) => p.agree === "all").length, two_of_three: proposals.filter((p) => p.agree === "two").length,
    to_sort: proposals.filter((p) => !p.target).length, errors: proposals.filter((p) => p.error).length,
    ...(relabel ? { moves: proposals.filter((p) => p.target && p.target !== mergedInto(plan, p.from)).length, unsure: proposals.filter((p) => p.target && !p.sure).length, yours_differ: proposals.filter((p) => p.yours && p.target && p.target !== mergedInto(plan, p.from)).length } : {}),
  };
  return { status: stats.errors ? "partial" : "ok", stats };
}

type ChangeRow = { id: number; run_id: number | null; created_at: string; status: string; from_version: number; to_version: number | null; plan_json: string; proposals_json: string; overrides_json: string; snapshot_json: string | null; backup_file: string | null; applied_at: string | null; rolled_back_at: string | null; result_json: string | null };

const getChange = (ctx: Ctx, id: number) => {
  const r = ctx.db.prepare("SELECT * FROM taxonomy_changes WHERE id=?").get(id) as ChangeRow | undefined;
  if (!r) throw new HttpError(404, "not_found", "Taxonomy change not found");
  return r;
};

/** Latest preview or applied change with its proposals (and item cards), for the review screen. */
export function latestChange(ctx: Ctx) {
  const r = ctx.db.prepare("SELECT * FROM taxonomy_changes WHERE status IN ('preview','applied','rolled_back') ORDER BY id DESC LIMIT 1").get() as ChangeRow | undefined;
  if (!r) return null;
  const plan = JSON.parse(r.plan_json) as Plan;
  const proposals = JSON.parse(r.proposals_json) as Proposal[];
  const overrides = JSON.parse(r.overrides_json) as Record<string, string>;
  const rows = new Map<string, ItemRow>();
  const st = ctx.db.prepare("SELECT * FROM items WHERE id=?");
  for (const p of proposals) { const row = st.get(p.id) as ItemRow | undefined; if (row) rows.set(p.id, row); }
  const stale = r.status === "preview" && r.from_version !== ctx.settings.get("taxonomy_version");
  return {
    id: r.id, plan: plan.id, relabel: plan.relabel ?? null, status: r.status, created_at: r.created_at, applied_at: r.applied_at, rolled_back_at: r.rolled_back_at, from_version: r.from_version, to_version: r.to_version,
    stale, result: r.result_json ? JSON.parse(r.result_json) : null, overrides, backup: r.backup_file ? path.basename(r.backup_file) : null,
    proposals: proposals.filter((p) => rows.has(p.id)).map((p) => {
      const row = rows.get(p.id)!;
      const final = p.id in overrides ? (overrides[p.id] === "to_sort" ? null : overrides[p.id]) : p.target;
      // moved by you since the preview (e.g. in Review labels): keep your folder, still add the tag
      const movedSince = r.status === "preview" && (row.folder_slug ?? "to-sort") !== p.from;
      return { ...p, final: movedSince ? row.folder_slug : final, moved_since: movedSince, item: toApiItem(row, 0) };
    }),
  };
}

export function setOverrides(ctx: Ctx, id: number, patch: Record<string, string | null>) {
  const r = getChange(ctx, id);
  if (r.status !== "preview") throw new HttpError(400, "not_preview", "Only a preview can be changed");
  const plan = JSON.parse(r.plan_json) as Plan;
  const valid = new Set(proposedFolders(ctx, plan).map((f) => f.slug));
  const ids = new Set((JSON.parse(r.proposals_json) as Proposal[]).map((p) => p.id));
  const o = JSON.parse(r.overrides_json) as Record<string, string>;
  for (const [itemId, slug] of Object.entries(patch)) {
    if (!ids.has(itemId)) throw new HttpError(400, "bad_item", `Post ${itemId} isn't part of this change`);
    if (slug === null) delete o[itemId];
    else if (slug === "to_sort" || valid.has(slug)) o[itemId] = slug;
    else throw new HttpError(400, "bad_folder", `Unknown folder ${slug}`);
  }
  ctx.db.prepare("UPDATE taxonomy_changes SET overrides_json=? WHERE id=?").run(JSON.stringify(o), id);
  return o;
}

export function discardChange(ctx: Ctx, id: number) {
  const r = getChange(ctx, id);
  if (r.status !== "preview") throw new HttpError(400, "not_preview", "Only a preview can be discarded");
  ctx.db.prepare("UPDATE taxonomy_changes SET status='discarded' WHERE id=?").run(id);
}

type ItemSnap = { id: string; folder_slug: string | null; state: string; suggested_slug: string | null; tags_json: string; label_source: string | null; filed_at: string | null; unsure: number };
type Snapshot = { folders: FolderRow[]; items: ItemSnap[]; settings: { converted_tags: unknown; tag_order: string[]; guide_backup?: string | null }; added: string[] };

export function applyChange(ctx: Ctx, id: number, opts: { anyPlan?: boolean } = {}) {
  const r = getChange(ctx, id);
  if (r.status !== "preview") throw new HttpError(400, "not_preview", r.status === "applied" ? "This change is already applied" : "This preview was discarded; run Preview again");
  if (r.from_version !== ctx.settings.get("taxonomy_version")) throw new HttpError(409, "stale", "Folders changed since this preview. Run the preview again");
  const plan = JSON.parse(r.plan_json) as Plan;
  if (!PLANS[plan.id] && !opts.anyPlan) throw new HttpError(409, "stale", "This preview was made with an older plan. Run the preview again");
  const proposals = JSON.parse(r.proposals_json) as Proposal[];
  const overrides = JSON.parse(r.overrides_json) as Record<string, string>;
  const gone = goneSlugs(plan);
  const relabel = plan.relabel === "all";
  const newList = proposedFolders(ctx, plan);
  const valid = new Set(newList.map((f) => f.slug));
  const now = nowIso();
  const fromVersion = ctx.settings.get("taxonomy_version");

  // back up the current taxonomy.yaml (kept next to it)
  let backup: string | null = null;
  if (fs.existsSync(ctx.paths.taxonomy)) {
    backup = path.join(path.dirname(ctx.paths.taxonomy), `taxonomy.v${fromVersion}-${now.replace(/[:.]/g, "-")}.yaml.bak`);
    fs.copyFileSync(ctx.paths.taxonomy, backup);
  }

  const touched = new Map<string, ItemSnap>();
  const snapItem = (itemId: string) => {
    if (touched.has(itemId)) return;
    const s = ctx.db.prepare("SELECT id, folder_slug, state, suggested_slug, tags_json, label_source, filed_at, unsure FROM items WHERE id=?").get(itemId) as ItemSnap | undefined;
    if (s) touched.set(itemId, s);
  };
  const addTag = (itemId: string, tag: string) => {
    const cur = JSON.parse((ctx.db.prepare("SELECT tags_json FROM items WHERE id=?").get(itemId) as { tags_json: string }).tags_json) as string[];
    if (cur.includes(tag)) return false;
    ctx.db.prepare("UPDATE items SET tags_json=? WHERE id=?").run(JSON.stringify([tag, ...cur]), itemId);
    return true;
  };
  const result = { moved: 0, merged: 0, to_sort: 0, tagged: 0, kept_yours: 0, overrides: 0, unsure: 0, folders_removed: [] as string[], folders_added: [] as string[], folders_renamed: [] as string[], tags_added: planTags(plan).map((t) => t.label), tags_renamed: 0, guide_installed: false };

  ctx.db.transaction(() => {
    const folderSnap = ctx.db.prepare("SELECT * FROM folders").all() as FolderRow[];
    const settingsSnap: Snapshot["settings"] = { converted_tags: ctx.settings.get("converted_tags"), tag_order: ctx.settings.get("tag_order") };
    // 1. folders: re-describe and rename kept, deactivate converted / dissolved / merged, add new
    for (const f of activeRows(ctx)) {
      if (gone.has(f.slug)) { ctx.db.prepare("UPDATE folders SET active=0 WHERE slug=?").run(f.slug); result.folders_removed.push(f.slug); continue; }
      const d = plan.describe[f.slug];
      if (d) ctx.db.prepare("UPDATE folders SET description=?, typical=?, not_for=? WHERE slug=?").run(d.description, d.typical, d.not_for, f.slug);
      const rn = plan.rename?.[f.slug];
      if (rn) { ctx.db.prepare("UPDATE folders SET name=?, tag_label=? WHERE slug=?").run(rn.name, rn.tag_label, f.slug); result.folders_renamed.push(f.slug); }
    }
    let pos = ((ctx.db.prepare("SELECT MAX(position) m FROM folders").get() as { m: number | null }).m ?? -1) + 1;
    const nFolders = (ctx.db.prepare("SELECT COUNT(*) n FROM folders").get() as { n: number }).n;
    for (const a of plan.add) {
      const ex = ctx.db.prepare("SELECT active FROM folders WHERE slug=?").get(a.slug) as { active: number } | undefined;
      if (ex?.active) continue;
      if (ex) ctx.db.prepare("UPDATE folders SET active=1, name=?, description=?, typical=?, not_for=?, position=? WHERE slug=?").run(a.name, a.description, a.typical, a.not_for, pos++, a.slug);
      else ctx.db.prepare("INSERT INTO folders (slug, name, description, typical, not_for, position, design, hue, covers_json, active, created_at, origin) VALUES (?,?,?,?,?,?,0,?,'[]',1,?,'taxonomy')")
        .run(a.slug, a.name, a.description, a.typical, a.not_for, pos++, (nFolders * 47) % 360, now);
      result.folders_added.push(a.slug);
    }
    // 2. merged folders: every post moves as it is (labels kept) and gets the merge tag
    for (const m of plan.merge ?? []) {
      const rows = ctx.db.prepare("SELECT id FROM items WHERE status!='archived' AND folder_slug=?").all(m.slug) as { id: string }[];
      for (const x of rows) { snapItem(x.id); ctx.db.prepare("UPDATE items SET folder_slug=? WHERE id=?").run(m.into, x.id); if (addTag(x.id, m.tag)) result.tagged++; result.merged++; }
      ctx.db.prepare("UPDATE items SET suggested_slug=? WHERE suggested_slug=?").run(m.into, m.slug);
    }
    // 3. the proposals: tag, then move (converted-folder posts always; relabel moves everything the owner didn't file by hand)
    const proposalIds = new Set(proposals.map((p) => p.id));
    for (const p of proposals) {
      const row = ctx.db.prepare("SELECT folder_slug, state, status, label_source, unsure FROM items WHERE id=?").get(p.id) as { folder_slug: string | null; state: string; status: string; label_source: string | null; unsure: number } | undefined;
      if (!row || row.status === "archived") continue;
      snapItem(p.id);
      for (const tag of p.tags) if (addTag(p.id, tag)) result.tagged++;
      const fromNow = mergedInto(plan, p.from === "to-sort" ? null : p.from);          // where the post is after step 2
      const movedSince = (row.folder_slug ?? null) !== (fromNow ?? null) && !(row.state === "to_sort" && p.from === "to-sort");
      if (movedSince) { result.kept_yours++; continue; }                                 // you moved it since the preview
      const ov = overrides[p.id];
      const target = ov ? (ov === "to_sort" ? null : ov) : p.target;
      const wasGone = p.from !== "to-sort" && gone.has(p.from) && !(plan.merge ?? []).some((m) => m.slug === p.from);
      if (relabel && !ov && row.label_source === "user" && !wasGone) { result.kept_yours++; continue; } // hand-filed: keep, the eval surfaces disagreements
      if (target && valid.has(target)) {
        if (ov) { ctx.db.prepare("UPDATE items SET folder_slug=?, state='confirmed', label_source='user', suggested_slug=NULL, filed_at=?, unsure=0 WHERE id=?").run(target, now, p.id); result.overrides++; result.moved++; }
        else if (target !== row.folder_slug || row.state === "to_sort" || wasGone) {
          const unsure = relabel && p.sure === false ? 1 : 0;
          ctx.db.prepare("UPDATE items SET folder_slug=?, state='filed', label_source='taxonomy', suggested_slug=?, filed_at=?, unsure=? WHERE id=?")
            .run(target, unsure && p.runner_up && p.runner_up !== target ? p.runner_up : null, now, unsure, p.id);
          result.moved++; if (unsure) result.unsure++;
        } else if (relabel && p.sure === false && row.unsure !== 1 && row.label_source !== "user") {
          // stays put, but the judge was not sure: mark it so the Unsure chip shows the runner-up
          ctx.db.prepare("UPDATE items SET unsure=1, suggested_slug=? WHERE id=?").run(p.runner_up && p.runner_up !== target ? p.runner_up : null, p.id); result.unsure++;
        }
      } else if (!relabel || wasGone || ov) {
        ctx.db.prepare("UPDATE items SET folder_slug=NULL, state='to_sort', suggested_slug=? WHERE id=?").run(p.suggested && valid.has(p.suggested) ? p.suggested : null, p.id);
        result.to_sort++;
      }
    }
    // 4. posts not in the preview that still sit in a removed folder (e.g. synced after it) → To sort; moved earlier from a converted folder → tag
    const goneList = [...gone];
    if (goneList.length) {
      const stragglers = ctx.db.prepare(`SELECT id, folder_slug FROM items WHERE status!='archived' AND folder_slug IN (${goneList.map(() => "?").join(",")})`).all(...goneList) as { id: string; folder_slug: string }[];
      for (const s of stragglers) {
        if (proposalIds.has(s.id)) continue;
        snapItem(s.id);
        const tag = tagFor(plan, s.folder_slug); if (tag && addTag(s.id, tag)) result.tagged++;
        ctx.db.prepare("UPDATE items SET folder_slug=NULL, state='to_sort', suggested_slug=NULL WHERE id=?").run(s.id);
        result.to_sort++;
      }
      for (const c of plan.convert) {
        const moved = ctx.db.prepare("SELECT id FROM items WHERE orig_folder_slug=? AND status!='archived' AND (folder_slug IS NULL OR folder_slug!=?)").all(c.slug, c.slug) as { id: string }[];
        for (const m of moved) { snapItem(m.id); if (addTag(m.id, c.tag)) result.tagged++; }
      }
      ctx.db.prepare(`UPDATE items SET suggested_slug=NULL WHERE state='to_sort' AND suggested_slug IN (${goneList.map(() => "?").join(",")})`).run(...goneList);
    }
    // 5. covers for added folders: first pictures of the posts moved in
    for (const slug of result.folders_added) {
      const rows = ctx.db.prepare("SELECT data_json FROM items WHERE folder_slug=? AND status!='archived' ORDER BY save_seq DESC LIMIT 30").all(slug) as { data_json: string }[];
      const covers = rows.map((x) => { const d = JSON.parse(x.data_json); return d.media?.find((m: { src?: string }) => m.src)?.src ?? d.card?.image ?? null; }).filter(Boolean).slice(0, 3);
      ctx.db.prepare("UPDATE folders SET covers_json=? WHERE slug=?").run(JSON.stringify(covers), slug);
    }
    // 6. tags: Jev's yes/no questions + chip order; renamed tags on existing posts
    const ct = ctx.settings.get("converted_tags") || [];
    const add = planTags(plan).filter((c) => !ct.some((x) => x.key === c.key));
    ctx.settings.set("converted_tags", [...ct, ...add]);
    const order = ctx.settings.get("tag_order") || [];
    const lead = planTags(plan).map((c) => c.label);
    ctx.settings.set("tag_order", [...lead, ...order.map((t) => plan.rename_tags?.[t] ?? t).filter((t) => !lead.includes(t))]);
    for (const [from, to] of Object.entries(plan.rename_tags ?? {})) {
      const ids = (ctx.db.prepare("SELECT id FROM items WHERE tags_json LIKE ?").all(`%${JSON.stringify(from).slice(1, -1)}%`) as { id: string }[]).map((x) => x.id);
      for (const x of ids) snapItem(x);
      result.tags_renamed += renameTag(ctx, from, to);
    }
    // 7. seed tags that now have a folder tag get its name; version++ and taxonomy.yaml rewritten
    normalizeTags(ctx, snapItem);
    if (relabel) {
      const fromPreview = r.result_json ? (JSON.parse(r.result_json) as { guide_backup?: string | null }).guide_backup ?? null : null;
      const fresh = installGuide(ctx, "apply");
      settingsSnap.guide_backup = fromPreview && fs.existsSync(path.join(path.dirname(ctx.paths.guide), fromPreview)) ? fromPreview : fresh;
      result.guide_installed = true;
    }
    bumpTaxonomy(ctx);
    const snapshot: Snapshot = { folders: folderSnap, items: [...touched.values()], settings: settingsSnap, added: result.folders_added };
    ctx.db.prepare("UPDATE taxonomy_changes SET status='applied', applied_at=?, to_version=?, snapshot_json=?, backup_file=?, result_json=? WHERE id=?")
      .run(now, ctx.settings.get("taxonomy_version"), JSON.stringify(snapshot), backup ? path.basename(backup) : null, JSON.stringify(result), id);
  })();
  ctx.settings.touch();
  return { ...result, taxonomy_version: ctx.settings.get("taxonomy_version"), backup: backup ? path.basename(backup) : null };
}

export function rollbackChange(ctx: Ctx, id: number) {
  const r = getChange(ctx, id);
  if (r.status !== "applied") throw new HttpError(400, "not_applied", "Only an applied change can be rolled back");
  const rs = ctx.settings.get("taxonomy_restore");
  if (rs?.status === "applied" && rs.change_id === id) throw new HttpError(409, "restored", "Misc and Indie tools were restored after this change. Undo the restore in Activity first");
  const later = ctx.db.prepare("SELECT 1 FROM taxonomy_changes WHERE status='applied' AND id>?").get(id);
  if (later) throw new HttpError(409, "not_latest", "Roll back the newer change first");
  const snap = JSON.parse(r.snapshot_json!) as Snapshot;
  ctx.db.transaction(() => {
    const before = new Map(snap.folders.map((f) => [f.slug, f]));
    for (const slug of snap.added) {
      // posts filed into an added folder after Apply (refresh) wait in To sort; then the folder goes back to how it was
      if (!before.has(slug)) ctx.db.prepare("UPDATE items SET folder_slug=NULL, state='to_sort', suggested_slug=NULL WHERE folder_slug=? AND id NOT IN (SELECT value FROM json_each(?))").run(slug, JSON.stringify(snap.items.map((i) => i.id)));
    }
    for (const it of snap.items) {
      ctx.db.prepare("UPDATE items SET folder_slug=?, state=?, suggested_slug=?, tags_json=?, label_source=?, filed_at=?, unsure=? WHERE id=?").run(it.folder_slug, it.state, it.suggested_slug, it.tags_json, it.label_source, it.filed_at, it.unsure ?? 0, it.id);
    }
    for (const f of snap.folders) {
      ctx.db.prepare("UPDATE folders SET name=?, description=?, typical=?, not_for=?, position=?, active=?, covers_json=?, tag_label=? WHERE slug=?").run(f.name, f.description, f.typical, f.not_for ?? "", f.position, f.active, f.covers_json, (f as FolderRow & { tag_label?: string | null }).tag_label ?? null, f.slug);
    }
    for (const slug of snap.added) if (!before.has(slug)) ctx.db.prepare("UPDATE folders SET active=0 WHERE slug=?").run(slug);
    ctx.settings.set("converted_tags", (snap.settings.converted_tags ?? []) as never);
    ctx.settings.set("tag_order", snap.settings.tag_order ?? []);
    if (snap.settings.guide_backup) {
      const b = path.join(path.dirname(ctx.paths.guide), snap.settings.guide_backup);
      if (fs.existsSync(b)) fs.copyFileSync(b, ctx.paths.guide);
    }
    bumpTaxonomy(ctx);
    ctx.db.prepare("UPDATE taxonomy_changes SET status='rolled_back', rolled_back_at=? WHERE id=?").run(nowIso(), id);
  })();
  ctx.settings.touch();
  return { taxonomy_version: ctx.settings.get("taxonomy_version"), restored: snap.items.length };
}

export { loadTaxonomy };
