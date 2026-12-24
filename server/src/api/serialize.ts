/** Item rows → v3 `Item` JSON (+ live extras), shared by /api/data, SSE and the review tray. */
import type { Ctx } from "../context.js";

export type ItemRow = {
  id: string; source: string; status: string; state: string; folder_slug: string | null; suggested_slug: string | null; save_seq: number;
  ingested_at: string; fetched_at: string | null; is_new: number; data_json: string; tags_json: string; caption: string | null;
  current_decision_id: number | null; full_text: string | null; removed_detected_at: string | null; archived_at: string | null; filed_at: string | null;
  label_source?: string | null; unbookmark_queued_at?: string | null; unsure?: number;
};
export type DecisionRow = { id: number; outcome: string; confidence: number | null; final_slug: string | null; reasons_json: string };

export const NEW_TTL_MS = 48 * 3600 * 1000;

export function compactDecision(d: DecisionRow | undefined) {
  if (!d) return null;
  return { id: d.id, outcome: d.outcome, confidence: d.confidence, final: d.final_slug, reasons: JSON.parse(d.reasons_json) as string[], top3: [] as { slug: string; p: number }[] };
}

export function toApiItem(row: ItemRow, saved: number, decision?: DecisionRow, keepTags?: Set<string>) {
  const data = JSON.parse(row.data_json);
  let tags: string[] = JSON.parse(row.tags_json);
  if (keepTags) tags = tags.filter((t) => keepTags.has(t));
  const isNew = row.is_new === 1 && Date.now() - Date.parse(row.ingested_at) < NEW_TTL_MS;
  const decisionOut = compactDecision(decision);
  if (row.unsure === 1 && decisionOut) decisionOut.outcome = "filed_unsure";
  return {
    ...data,
    saved,
    folder: row.state === "to_sort" ? "to-sort" : row.folder_slug,
    tags,
    state: row.state,
    isNew,
    ingestedAt: row.ingested_at,
    removedOnX: row.status === "removed_on_x",
    decision: decisionOut,
    seq: row.save_seq,
    source: row.source,
    suggested: row.suggested_slug,
    caption: row.caption,
    fullText: row.full_text,
    labelSource: row.label_source ?? null,
    unsure: row.unsure === 1,
    ...(row.unbookmark_queued_at ? { unbookmarkQueued: true } : {}),
  };
}

export function itemById(ctx: Ctx, id: string) {
  const row = ctx.db.prepare("SELECT * FROM items WHERE id=?").get(id) as ItemRow | undefined;
  if (!row) return null;
  const rank = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE status!='archived' AND save_seq > ?").get(row.save_seq) as { n: number }).n;
  const d = row.current_decision_id ? (ctx.db.prepare("SELECT * FROM decisions WHERE id=?").get(row.current_decision_id) as DecisionRow) : undefined;
  return toApiItem(row, rank, d);
}
