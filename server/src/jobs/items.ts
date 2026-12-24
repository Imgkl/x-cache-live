/** Unbookmark (§9.5), Re-classify / Retry (§9.6), and user filing actions (§11.6). */
import type { Ctx } from "../context.js";
import type { RunHandle, JobResult } from "./runner.js";
import { deleteBookmark } from "../x/client.js";
import { ProviderError, stopsRun } from "../providers/http.js";
import { classify, classifyContext, saveDecision } from "../classify/pipeline.js";
import { endOnProviderError } from "./sync.js";
import { itemById, type ItemRow } from "../api/serialize.js";
import { readRules, writeRules } from "../classify/rules.js";
import { nowIso, HttpError } from "../util.js";
import { AI_PER_POST } from "../classify/cost.js";

export async function runUnbookmark(ctx: Ctx, run: RunHandle, id: string): Promise<JobResult> {
  const row = ctx.db.prepare("SELECT id, status FROM items WHERE id=?").get(id) as { id: string; status: string } | undefined;
  if (!row) return { status: "failed", error: "Item not found" };
  run.progress(0, 1, "Removing the bookmark on X");
  try {
    await deleteBookmark(ctx, run.id, id);
  } catch (e) {
    if (e instanceof ProviderError && (e.kind === "rate" || stopsRun(e))) return endOnProviderError(ctx, run, e, { item: id });
    return { status: "failed", stats: { item: id }, error: e instanceof ProviderError ? e.message : String(e) };
  }
  ctx.db.prepare("UPDATE items SET status='archived', archived_at=? WHERE id=?").run(nowIso(), id);
  ctx.settings.touch();
  ctx.bus.emit("item.updated", { item: itemById(ctx, id), archived: true });
  run.progress(1, 1, "Done");
  return { status: "ok", stats: { item: id, unbookmarked: 1 } };
}

export type ReclassifyParams = { item_ids?: string[]; folder?: string; scope?: "to_sort" | "all_sync" | "unlabelled"; dry?: boolean; retry?: boolean };

export function reclassifyTargets(ctx: Ctx, p: ReclassifyParams): string[] {
  if (p.item_ids?.length) return p.item_ids.filter((id) => ctx.db.prepare("SELECT 1 FROM items WHERE id=? AND status!='archived'").get(id));
  if (p.scope === "to_sort") return (ctx.db.prepare("SELECT id FROM items WHERE state='to_sort' AND status!='archived' ORDER BY save_seq DESC").all() as { id: string }[]).map((r) => r.id);
  if (p.scope === "all_sync") return (ctx.db.prepare("SELECT id FROM items WHERE source='sync' AND status!='archived' ORDER BY save_seq DESC").all() as { id: string }[]).map((r) => r.id);
  // every post the owner did not file by hand (seed, taxonomy, auto-filed): the re-file after Teach
  if (p.scope === "unlabelled") return (ctx.db.prepare("SELECT id FROM items WHERE status='active' AND (label_source IS NULL OR label_source!='user') ORDER BY save_seq DESC").all() as { id: string }[]).map((r) => r.id);
  // seed items only when listed explicitly (§9.6)
  if (p.folder) return (ctx.db.prepare("SELECT id FROM items WHERE folder_slug=? AND source='sync' AND status!='archived' ORDER BY save_seq DESC").all(p.folder) as { id: string }[]).map((r) => r.id);
  return [];
}

export const reclassifyEstimate = (n: number) => ({ items: n, usd: Math.round(n * AI_PER_POST * 1e6) / 1e6 });

export async function runReclassify(ctx: Ctx, run: RunHandle, p: ReclassifyParams): Promise<JobResult> {
  const ids = reclassifyTargets(ctx, p);
  const preview = p.dry !== false && !p.retry;
  const cc = classifyContext(ctx, run.id, preview);
  const changes: unknown[] = [];
  const stats: Record<string, number> = { items: ids.length, auto_filed: 0, rule_filed: 0, unsure: 0, to_sort: 0, errors: 0, moved: 0 };
  for (let i = 0; i < ids.length; i++) {
    const row = ctx.db.prepare("SELECT * FROM items WHERE id=?").get(ids[i]) as ItemRow & { text_block: string; model_images_json: string };
    run.progress(i, ids.length, `Classifying ${i + 1}/${ids.length}`);
    let rec;
    try {
      rec = await classify(ctx, cc, { id: row.id, item: JSON.parse(row.data_json), textBlock: row.text_block, modelImages: JSON.parse(row.model_images_json), caption: row.caption });
    } catch (e) { return endOnProviderError(ctx, run, e, { ...stats, changes }); }
    const o = rec.policy.outcome;
    stats[o === "auto_filed" ? "auto_filed" : o === "rule" ? "rule_filed" : o === "filed_unsure" ? "unsure" : "to_sort"]++;
    if (o === "error") stats.errors++;
    const from = row.state === "to_sort" ? "to-sort" : row.folder_slug;
    changes.push({ id: row.id, from, to: rec.policy.final, outcome: o, confidence: rec.policy.confidence, reasons: rec.policy.reasons, moves: (o === "auto_filed" || o === "rule" || o === "filed_unsure") && rec.policy.final !== row.folder_slug });
    if (!preview) {
      const before = row.folder_slug;
      ctx.db.transaction(() => saveDecision(ctx, row.id, rec, run.id, { apply: true, keepFolderUnlessConfident: !p.retry && row.state !== "to_sort" }))();
      const after = (ctx.db.prepare("SELECT folder_slug FROM items WHERE id=?").get(row.id) as { folder_slug: string | null }).folder_slug;
      if (after !== before) stats.moved++;
      ctx.settings.touch();
      ctx.bus.emit("item.updated", { item: itemById(ctx, row.id) });
    }
  }
  run.progress(ids.length, ids.length, "Done");
  return { status: stats.errors ? "partial" : "ok", stats, result: { mode: preview ? "preview" : "apply", changes } };
}

/** Apply ticked changes from a preview run: the user chose them, so they become confirmed. */
export function applyPreview(ctx: Ctx, runId: number, itemIds: string[]) {
  const run = ctx.db.prepare("SELECT result_json FROM runs WHERE id=? AND kind='reclassify'").get(runId) as { result_json: string } | undefined;
  if (!run?.result_json) throw new HttpError(404, "not_found", "Preview run not found");
  const changes = (JSON.parse(run.result_json).changes || []) as { id: string; to: string }[];
  const out = [];
  for (const c of changes) if (itemIds.includes(c.id) && c.to && c.to !== "other") out.push(fileItem(ctx, c.id, c.to));
  return out;
}

/** To sort / Move to: user files an item → state confirmed, corrections row, optional author/domain rule (§6, §11.6). */
export function fileItem(ctx: Ctx, id: string, slug: string, makeRule?: { type: "author" | "domain"; value: string }) {
  const row = ctx.db.prepare("SELECT * FROM items WHERE id=?").get(id) as ItemRow | undefined;
  if (!row) throw new HttpError(404, "not_found", "Item not found");
  if (!ctx.db.prepare("SELECT 1 FROM folders WHERE slug=? AND active=1").get(slug)) throw new HttpError(400, "bad_folder", `Unknown folder ${slug}`);
  let ruleId: string | null = null;
  if (makeRule?.value) {
    const doc = readRules(ctx.paths.rules);
    const v = makeRule.value.replace(/^@/, "").trim();
    ruleId = `${makeRule.type === "author" ? "a" : "d"}-${v.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    const existing = doc.rules.find((r) => r.id === ruleId);
    if (existing) { existing.folder = slug; existing.enabled = true; }
    else doc.rules.push({ id: ruleId, when: makeRule.type === "author" ? { author: v } : { domain: v }, folder: slug, enabled: true, note: "added from To sort" });
    writeRules(ctx.paths.rules, doc);
  }
  const now = nowIso();
  ctx.db.transaction(() => {
    const from = row.state === "to_sort" ? null : row.folder_slug;
    if (from !== slug || row.state === "to_sort" || ruleId) {
      ctx.db.prepare("INSERT INTO corrections (item_id, from_slug, to_slug, decision_id, made_rule_id, created_at) VALUES (?,?,?,?,?,?)")
        .run(id, row.state === "to_sort" ? row.suggested_slug : row.folder_slug, slug, row.current_decision_id, ruleId, now);
    }
    ctx.db.prepare("UPDATE items SET state='confirmed', label_source='user', folder_slug=?, suggested_slug=NULL, filed_at=?, is_new=0, unsure=0 WHERE id=?").run(slug, now, id);
  })();
  ctx.settings.touch();
  const item = itemById(ctx, id);
  ctx.bus.emit("item.updated", { item });
  return item;
}
