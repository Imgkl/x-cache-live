/** classify(item): rules → Gemini kNN → Luna caption + decision → Jev → policy (§11). */
import { folderTagLabel } from "../tags/folderTags.js";
import type { Ctx } from "../context.js";
import { loadTaxonomy, type Taxonomy } from "../taxonomy.js";
import { readRules, matchRule } from "./rules.js";
import { embedItem, GEMINI_MODEL, type EmbedVariant } from "./gemini.js";
import { knn, loadIndex, toBlob, fromBlob, type KnnIndex, type KnnResult } from "./knn.js";
import { caption as lunaCaption, decide, LUNA, type LunaDecision } from "./luna.js";
import { jev as runJev, type JevResult } from "./jev.js";
import { decidePolicy, decidePolicyV2, type PolicyOut } from "./policy.js";
import { judge, judgeOpts, pickExamples, authorHistory, type JudgeOpts, type JudgeExample } from "./judge.js";
import { modelImagesB64 } from "../enrich/media.js";
import { ProviderError, providerName, stopsRun } from "../providers/http.js";
import type { ModelImage, StoredItem } from "../types.js";
import { nowIso, round7, sha256 } from "../util.js";

export type ClassifyCtx = {
  tax: Taxonomy;
  index: KnnIndex;
  rules: ReturnType<typeof readRules>["rules"];
  mode: "logprobs" | "nologprobs";
  runId: number | null;
  dry: boolean;
  mediaCache?: string;
  /** eval: leave-one-out */
  excludeSelf?: boolean;
  /** eval: skip rules (measure the models) */
  noRules?: boolean;
  variant?: EmbedVariant;
  /** decision v2 (judge) options; null/undefined = v1 one-letter decision */
  judge?: JudgeOpts | null;
};

export function classifyContext(ctx: Ctx, runId: number | null, dry: boolean, extra: Partial<ClassifyCtx> = {}): ClassifyCtx {
  return {
    tax: loadTaxonomy(ctx.db, ctx.settings.get("taxonomy_version")),
    index: loadIndex(ctx),
    rules: readRules(ctx.paths.rules).rules,
    mode: ctx.settings.effectivePolicyMode(),
    judge: ctx.settings.get("decision_engine") === "v2" ? judgeOpts(ctx) : null,
    runId, dry, ...extra,
  };
}

export type ClassifyInput = { id: string; item: StoredItem; textBlock: string; modelImages: ModelImage[]; caption?: string | null };
export type DecisionRecord = {
  rule: { matched: true; rule_id: string; folder: string } | null;
  knn: KnnResult | null; luna: (LunaDecision & { caption?: string | null }) | null; jev: JevResult | null;
  policy: PolicyOut; caption: string | null; caption_model: string | null; embedding: Float32Array | null; embeddingHash: string | null;
  cost: number; errors: string[]; models: Record<string, string>; tag_labels: string[];
};

const layerErr = (layer: string, e: unknown) => {
  if (e instanceof ProviderError) return e.status ? `${layer} unavailable (HTTP ${e.status})` : `${layer} unavailable (${e.message})`;
  return `${layer} unavailable (${(e as Error)?.message || e})`;
};
/** 401/403 and an empty balance abort the run (§11); a missing key is an error outcome for that item. */
const isFatal = (e: unknown) => stopsRun(e) && e.status != null;

export async function classify(ctx: Ctx, cc: ClassifyCtx, inp: ClassifyInput): Promise<DecisionRecord> {
  const name = (s: string | null | undefined) => (s === "other" ? "Other" : s ? cc.tax.folders.find((f) => f.slug === s)?.name ?? s : "none");
  const errors: string[] = [];
  let cost = 0;
  const activeSlugs = new Set(cc.tax.folders.map((f) => f.slug));
  const rule = cc.noRules ? null : matchRule(cc.rules, inp.item, inp.textBlock, activeSlugs);
  const models: Record<string, string> = { gemini: GEMINI_MODEL };

  // model images (≤6 JPEG), shared by Gemini and Luna
  const images = inp.modelImages.length ? await modelImagesB64(ctx, inp.modelImages, cc.runId, cc.mediaCache) : [];
  const hash = sha256(inp.textBlock + "\n" + inp.modelImages.map((m) => m.url).join("\n") + "\n" + (cc.variant || "plain"));

  // L1 Gemini (reuse a stored embedding with the same input hash)
  const l1 = (async () => {
    const row = ctx.db.prepare("SELECT vector, input_hash FROM embeddings WHERE item_id=?").get(inp.id) as { vector: Buffer; input_hash: string } | undefined;
    if (row && row.input_hash === hash) return fromBlob(row.vector);
    const e = await embedItem(ctx, inp.textBlock, images, cc.runId, cc.variant);
    cost += e.cost;
    return e.vector;
  })();

  if (rule) {
    let embedding: Float32Array | null = null;
    try { embedding = await l1; } catch (e) { if (isFatal(e)) throw e; /* rule still files it */ }
    const policy = decidePolicy({ mode: cc.mode, rule }, thresholds(ctx), name);
    return { rule: { matched: true, rule_id: rule.id, folder: rule.folder }, knn: null, luna: null, jev: null, policy, caption: inp.caption ?? null, caption_model: null,
      embedding, embeddingHash: hash, cost: round7(cost), errors, models, tag_labels: [] };
  }

  // L2a caption (only with images; reuse the stored one)
  const l2a = (async (): Promise<{ caption: string | null; model: string | null }> => {
    if (inp.caption) return { caption: inp.caption, model: null };
    if (!images.length) return { caption: null, model: null };
    const c = await lunaCaption(ctx, inp.textBlock, images, cc.runId);
    cost += c.cost;
    return { caption: c.caption, model: c.model };
  })();

  const [r1, r2] = await Promise.allSettled([l1, l2a]);
  let embedding: Float32Array | null = null, knnRes: KnnResult | null = null;
  if (r1.status === "fulfilled") {
    embedding = r1.value;
    knnRes = knn(cc.index, embedding, thresholds(ctx).knn_k, cc.excludeSelf ? new Set([inp.id]) : new Set([inp.id]));
  } else { if (isFatal(r1.reason)) throw r1.reason; errors.push(layerErr("Gemini", r1.reason)); }
  let cap: string | null = null, capModel: string | null = null;
  if (r2.status === "fulfilled") { cap = r2.value.caption; capModel = r2.value.model; }
  else { if (isFatal(r2.reason)) throw r2.reason; errors.push(layerErr("Luna (caption)", r2.reason)); }

  // L2b decision (needs examples from L1 + the caption) and L3 Jev (needs the caption) in parallel
  const T = thresholds(ctx);
  const jo = cc.judge ?? null;
  // examples: the nearest labelled posts. The judge draws from a wider pool so the owner's confirmed labels can come first.
  const exPool = jo && embedding ? knn(cc.index, embedding, Math.max(15, T.knn_k), new Set([inp.id])).neighbours : (knnRes?.neighbours || []);
  const examples: JudgeExample[] = pickExamples(ctx, exPool.map((n) => n.id), jo?.examples_n ?? T.examples_n, !!jo?.user_examples, name);

  const captionFailed = r2.status === "rejected";
  const [d, j] = await Promise.allSettled([
    captionFailed ? Promise.reject(new Error("skipped: caption failed"))
      : jo ? judge(ctx, cc.tax, examples, inp.textBlock, cap, images, jo.author ? authorHistory(ctx, inp.item.author?.handle, inp.id) : null, jo, cc.runId)
      : decide(ctx, cc.tax, examples, inp.textBlock, cap, cc.runId, cc.mode === "logprobs"),
    runJev(ctx, cc.tax, inp.id, inp.textBlock, cap, cc.runId),
  ]);
  let luna: LunaDecision | null = null, jevRes: JevResult | null = null;
  if (d.status === "fulfilled") { luna = d.value; cost += luna.cost; models.luna = luna.model; }
  else if (!captionFailed) { if (isFatal(d.reason)) throw d.reason; errors.push(layerErr("Luna", d.reason)); }
  if (j.status === "fulfilled") { jevRes = j.value; cost += jevRes.cost; models.jev = jevRes.model; }
  else { if (isFatal(j.reason)) throw j.reason; errors.push(layerErr("Jev", j.reason)); }
  if (!models.luna) models.luna = ctx.settings.get("decision_model") || LUNA;

  const policy = jo
    ? decidePolicyV2({ mode: cc.mode, errors, knn: knnRes, luna, jev: jevRes }, T, name)
    : decidePolicy({ mode: cc.mode, errors, knn: knnRes, luna, jev: jevRes }, T, name, ctx.settings.get("unsure_mode"));
  return {
    rule: null, knn: knnRes, luna, jev: jevRes, policy, caption: cap, caption_model: capModel, embedding, embeddingHash: hash,
    cost: round7(cost), errors, models, tag_labels: jevRes?.tag_labels ?? [],
  };
}

export const thresholds = (ctx: Ctx) => ctx.settings.get("thresholds");

/** Persist the decision and apply its effect on the item (§11.6). Call inside a transaction. */
export function saveDecision(ctx: Ctx, itemId: string, rec: DecisionRecord, runId: number | null, opts: { apply: boolean; keepFolderUnlessConfident?: boolean } = { apply: true }) {
  const now = nowIso();
  const lunaJson = rec.luna ? { model: rec.luna.model, choice: rec.luna.choice, letter: rec.luna.letter, probs: rec.luna.probs, p: rec.luna.p, mass: rec.luna.mass,
    logprobs_available: rec.luna.logprobs_available, caption_used: rec.luna.caption_used, examples: rec.luna.examples, usage: rec.luna.usage, mode: rec.luna.mode,
    runner_up: rec.luna.runner_up ?? null, reason: rec.luna.reason ?? null, self_confidence: rec.luna.self_confidence ?? null, images_used: rec.luna.images_used ?? 0, reasoning: rec.luna.reasoning ?? null } : null;
  const jevJson = rec.jev ? { model: rec.jev.model, pass1: rec.jev.pass1, pass2: rec.jev.pass2, order2: rec.jev.order2, agree: rec.jev.agree, p: rec.jev.p, tags: rec.jev.tags, usage: rec.jev.usage } : null;
  const storedOutcome = rec.policy.outcome === "filed_unsure" ? "auto_filed" : rec.policy.outcome;
  const r = ctx.db.prepare(`INSERT INTO decisions (item_id, run_id, created_at, policy_version, taxonomy_version, rules_json, knn_json, luna_json, jev_json, outcome, final_slug, confidence, reasons_json, cost_usd, models_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(itemId, runId, now, rec.policy.policy_version, ctx.settings.get("taxonomy_version"),
    rec.rule ? JSON.stringify(rec.rule) : null, rec.knn ? JSON.stringify({ ...rec.knn, top3: rec.policy.top3 }) : null,
    lunaJson ? JSON.stringify(lunaJson) : null, jevJson ? JSON.stringify(jevJson) : null,
    storedOutcome, rec.policy.final, rec.policy.confidence, JSON.stringify(rec.policy.reasons), rec.cost, JSON.stringify({ ...rec.models, top3: rec.policy.top3 }));
  const decisionId = Number(r.lastInsertRowid);
  if (rec.embedding) {
    ctx.db.prepare(`INSERT INTO embeddings (item_id, model, dim, vector, input_hash, created_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(item_id) DO UPDATE SET model=excluded.model, dim=excluded.dim, vector=excluded.vector, input_hash=excluded.input_hash, created_at=excluded.created_at`)
      .run(itemId, GEMINI_MODEL, rec.embedding.length, toBlob(rec.embedding), rec.embeddingHash, now);
  }
  if (rec.caption && rec.caption_model) ctx.db.prepare("UPDATE items SET caption=?, caption_model=? WHERE id=?").run(rec.caption, rec.caption_model, itemId);
  // the tag of the folder it's filed in is implied (shown and filtered without being stored), so it isn't added twice
  const own = rec.policy.final ? folderTagLabel(ctx, rec.policy.final) : null;
  const newTags = rec.tag_labels.filter((l) => l !== own);
  if (newTags.length) {
    const cur = JSON.parse((ctx.db.prepare("SELECT tags_json FROM items WHERE id=?").get(itemId) as { tags_json: string }).tags_json);
    const merged = [...new Set([...cur, ...newTags])];
    ctx.db.prepare("UPDATE items SET tags_json=? WHERE id=?").run(JSON.stringify(merged), itemId);
  }
  ctx.db.prepare("UPDATE items SET current_decision_id=? WHERE id=?").run(decisionId, itemId);
  if (opts.apply) {
    const o = rec.policy.outcome;
    if (o === "rule" || o === "auto_filed") {
      ctx.db.prepare("UPDATE items SET state='filed', folder_slug=?, suggested_slug=NULL, filed_at=?, unsure=0 WHERE id=?").run(rec.policy.final, now, itemId);
    } else if (o === "filed_unsure") {
      const second = rec.policy.top3.find((t) => t.slug !== rec.policy.final)?.slug ?? null;
      ctx.db.prepare("UPDATE items SET state='filed', folder_slug=?, suggested_slug=?, filed_at=?, unsure=1 WHERE id=?").run(rec.policy.final, second, now, itemId);
    } else if (opts.keepFolderUnlessConfident) {
      ctx.db.prepare("UPDATE items SET suggested_slug=? WHERE id=?").run(rec.policy.final, itemId); // re-classify "Apply": keep folder, note
    } else {
      ctx.db.prepare("UPDATE items SET state='to_sort', folder_slug=NULL, suggested_slug=? WHERE id=?").run(rec.policy.final, itemId);
    }
  }
  return decisionId;
}
