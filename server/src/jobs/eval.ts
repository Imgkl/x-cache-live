/** Accuracy test on the posts filed by hand (§16.2): leave-one-out kNN, Luna decision, Jev, policy grid replay, report. */
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "../context.js";
import type { RunHandle, JobResult } from "./runner.js";
import { loadIndex, knn, fromBlob, type KnnResult } from "../classify/knn.js";
import { loadTaxonomy } from "../taxonomy.js";
import { decide } from "../classify/luna.js";
import { jev as runJev } from "../classify/jev.js";
import { decidePolicy, decidePolicyV2, type PolicyInput } from "../classify/policy.js";
import { embedItem, l2 } from "../classify/gemini.js";
import { modelImagesB64 } from "../enrich/media.js";
import { stopsRun } from "../providers/http.js";
import { Answers } from "../providers/answers.js";
import { endOnProviderError } from "./sync.js";
import { pool } from "../util.js";
import type { Thresholds } from "../settings.js";
import { renderReportHtml } from "./evalReport.js";
import { judge, judgeOpts, pickExamples, authorHistory, type JudgeOpts, type JudgeExample } from "../classify/judge.js";

export type DecisionConfig = ({ engine: "v1" } | ({ engine: "v2" } & JudgeOpts));
export type EvalParams = { limit?: number; variants?: boolean; exclude_ids?: string[]; ids?: string[]; decision?: Partial<JudgeOpts> & { engine?: "v1" | "v2" }; label?: string;
  /** ask every model again instead of reusing answers to unchanged questions */
  fresh?: boolean };
type ItemRec = {
  id: string; truth: string; thumb: string | null; author: string; text: string;
  /** 'user' when you confirmed this label (Review labels, To sort, Move to); 'seed' = Oct 7 keyword sorter */
  label?: "user" | "seed" | "taxonomy";
  knn: Record<number, Pick<KnnResult, "top" | "share" | "vote_share">>;
  luna: { choice: string; p: number | null; probs: Record<string, number> | null; runner_up?: string | null; reason?: string | null; self_confidence?: string | null } | null;
  jev: { agree: boolean; choice: string | null; p: number; mean_prob: Record<string, number>; pass1: { choice: string }; pass2: { choice: string } } | null;
  luna_in?: number; jev_in?: number; error?: string;
};

export const GRID = {
  luna: [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95],
  jev: [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95],
  knn: [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8],
  k: [5, 10, 15],
};
export const TARGET_PRECISION = 0.97;

export function wilsonLower(correct: number, n: number, z = 1.96) {
  if (!n) return 0;
  const p = correct / n;
  return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
}

function firstThumb(data: any): string | null {
  return data.media?.find((m: any) => m.src)?.src || data.article?.cover || data.card?.image || data.quote?.media?.find((m: any) => m.src)?.src || null;
}

/** At least 90% of the posts were answered by every layer. */
export const reportUsable = (r: { items?: number; excluded_errors?: number } | null) => !!r?.items && (r.excluded_errors ?? 0) <= r.items * 0.1;

/** On start: if the report in use is from a test that mostly failed, go back to the newest one that worked. */
export function healLatestEval(ctx: Ctx): string | null {
  const read = (dir: string) => { try { return JSON.parse(fs.readFileSync(path.join(ctx.paths.eval, dir, "report.json"), "utf8")); } catch { return null; } };
  const le = ctx.settings.get("latest_eval");
  if (!le) return null;
  const cur = read(le.dir);
  if (!cur || reportUsable(cur)) return null;
  for (const dir of fs.readdirSync(ctx.paths.eval).sort().reverse()) {
    const r = read(dir);
    if (!reportUsable(r)) continue;
    ctx.settings.set("latest_eval", { run_id: r.run_id, dir, at: r.generated_at });
    return dir;
  }
  return null;
}

export async function runEval(ctx: Ctx, run: RunHandle, p: EvalParams): Promise<JobResult> {
  const tax = loadTaxonomy(ctx.db, ctx.settings.get("taxonomy_version"));
  const name = (s: string | null | undefined) => (s === "other" ? "Other" : s ? tax.folders.find((f) => f.slug === s)?.name ?? s : "none");
  const mode = ctx.settings.effectivePolicyMode();
  // truth = the item's current folder, so labels you confirmed in Review labels are what the test grades against
  const rows = ctx.db.prepare(`SELECT i.id, i.folder_slug, i.text_block, i.caption, i.data_json, i.model_images_json, i.label_source, e.vector FROM items i
    LEFT JOIN embeddings e ON e.item_id=i.id WHERE i.status!='unavailable' AND i.status!='archived' AND i.state!='to_sort'
      AND (i.source='seed' OR (i.source='sync' AND i.label_source='user'))
      AND i.folder_slug IN (SELECT slug FROM folders WHERE active=1) ORDER BY i.save_seq DESC`).all() as
    { id: string; folder_slug: string; text_block: string; caption: string | null; data_json: string; model_images_json: string; label_source: string | null; vector: Buffer | null }[];
  if (!rows.length) return { status: "failed", error: "Nothing to grade against yet: file a few posts by hand first" };
  const missing = rows.filter((r) => !r.vector).length;
  if (missing) return { status: "failed", error: `Run Prepare seed first (${missing} posts have no embedding yet)` };
  const extraExclude = new Set(p.exclude_ids ?? []);
  const only = p.ids?.length ? new Set(p.ids) : null;
  const selected = only ? rows.filter((r) => only.has(r.id)) : rows;
  const items = selected.slice(0, Math.max(1, Math.min(p.limit ?? selected.length, selected.length)));
  // decision v2 (judge) for this run: explicit override, else the setting
  const engine = p.decision?.engine ?? ctx.settings.get("decision_engine");
  const jo: JudgeOpts | null = engine === "v2" ? judgeOpts(ctx, p.decision ?? {}) : null;
  const decisionCfg: DecisionConfig = jo ? { engine: "v2", ...jo } : { engine: "v1" };
  const answers = new Answers(ctx.db, !!p.fresh), actx: Ctx = { ...ctx, answers };
  const index = loadIndex(ctx);
  const T0 = ctx.settings.get("thresholds");
  const recs: ItemRec[] = [];
  let done = 0, fatal: unknown = null;
  await pool(items, ctx.cfg.concurrency, async (r) => {
    // with every answer reused nothing here waits on the network: let the app serve its pages between posts
    await new Promise((go) => setImmediate(go));
    if (fatal) return;
    const data = JSON.parse(r.data_json);
    const q = fromBlob(r.vector!);
    const ex = new Set([r.id, ...extraExclude]);
    const k15 = knn(index, q, 15, ex);
    const ks: ItemRec["knn"] = {};
    for (const k of GRID.k) { const x = knn(index, q, k, ex); ks[k] = { top: x.top, share: x.share, vote_share: x.vote_share }; }
    const examples: JudgeExample[] = pickExamples(ctx, k15.neighbours.map((n) => n.id), jo?.examples_n ?? T0.examples_n, !!jo?.user_examples, name);
    const images = jo?.images ? await modelImagesB64(ctx, JSON.parse(r.model_images_json), run.id) : [];
    const hist = jo?.author ? authorHistory(ctx, data.author?.handle, r.id) : null;
    const rec: ItemRec = { id: r.id, truth: r.folder_slug, thumb: firstThumb(data), author: data.author?.handle || "", text: r.text_block.split("\n").slice(1).join(" ").slice(0, 140), label: r.label_source === "user" ? "user" : r.label_source === "taxonomy" ? "taxonomy" : "seed", knn: ks, luna: null, jev: null };
    const [d, j] = await Promise.allSettled([
      jo ? judge(actx, tax, examples, r.text_block, r.caption, images, hist, jo, run.id) : decide(actx, tax, examples, r.text_block, r.caption, run.id, mode === "logprobs"),
      runJev(actx, tax, r.id, r.text_block, r.caption, run.id),
    ]);
    for (const x of [d, j]) if (x.status === "rejected" && stopsRun(x.reason)) fatal = x.reason;
    if (d.status === "fulfilled") {
      rec.luna = { choice: d.value.choice, p: d.value.p, probs: d.value.probs, runner_up: d.value.runner_up ?? null, reason: d.value.reason ?? null, self_confidence: d.value.self_confidence ?? null };
      rec.luna_in = (d.value.usage as any)?.input_tokens;
    }
    else rec.error = `Luna: ${(d.reason as Error).message}`;
    if (j.status === "fulfilled") { const v = j.value; rec.jev = { agree: v.agree, choice: v.choice, p: v.p, mean_prob: v.mean_prob, pass1: { choice: v.pass1.choice }, pass2: { choice: v.pass2.choice } }; rec.jev_in = (v.usage as any)?.input_tokens; }
    else rec.error = (rec.error ? rec.error + "; " : "") + `Jev: ${(j.reason as Error).message}`;
    recs.push(rec);
    done++;
    run.progress(done, items.length, `Accuracy test ${done}/${items.length}`);
  });
  answers.prune();
  if (fatal) return endOnProviderError(ctx, run, fatal, { done, answers_reused: answers.reused });

  // optional Gemini variants (kNN only): task prefix and averaged parts
  let variants: Record<string, number> | null = null;
  if (p.variants) {
    variants = { plain: accKnn(recs, 10) };
    for (const v of ["prefix", "average"] as const) {
      const vecs = new Map<string, Float32Array>();
      let i = 0;
      try {
        await pool(items, ctx.cfg.concurrency, async (r) => {
          const imgs = JSON.parse(r.model_images_json);
          const b64 = imgs.length ? await modelImagesB64(ctx, imgs, run.id) : [];
          vecs.set(r.id, (await embedItem(ctx, r.text_block, b64, run.id, v)).vector);
          run.progress(++i, items.length, `Gemini variant "${v}" ${i}/${items.length}`);
        });
      } catch (e) { if (stopsRun(e)) return endOnProviderError(ctx, run, e, { done }); }
      const ids = [...vecs.keys()];
      const vIndex = { ids, slugs: ids.map((id) => items.find((x) => x.id === id)!.folder_slug), vecs: ids.map((id) => l2(vecs.get(id)!)), dim: 768 };
      let ok = 0;
      for (const id of ids) { const r = knn(vIndex, vecs.get(id)!, 10, new Set([id])); if (r.top === items.find((x) => x.id === id)!.folder_slug) ok++; }
      variants[v] = ids.length ? ok / ids.length : 0;
    }
  }

  const report = await buildReport(ctx, recs, tax, mode, T0, variants, run.id, decisionCfg, p.label);
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(ctx.paths.eval, ts);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 1));
  fs.writeFileSync(path.join(dir, "report.html"), renderReportHtml(report, ctx.cfg.timeZone));
  // per-post answers of every layer: the input for Review labels (label disagreements)
  fs.writeFileSync(path.join(dir, "items.json"), JSON.stringify({ taxonomy_version: ctx.settings.get("taxonomy_version"), mode, decision: decisionCfg, label: p.label ?? null, items: recs }));
  const errs = recs.filter((r) => r.error).length;
  const complete = reportUsable(report);
  // a test that mostly failed says nothing about accuracy: its report is kept, but the last good one stays in use
  if (complete) ctx.settings.set("latest_eval", { run_id: run.id, dir: ts, at: new Date().toISOString() });
  return { status: errs ? "partial" : "ok", stats: { items: recs.length, errors: errs, answers_reused: answers.reused, answers_asked: answers.asked, recommended: report.recommended?.thresholds ?? null },
    result: { report_dir: ts, summary: report.summary }, error: errs ? `${errs} post(s) failed in a layer and were left out of the metrics${complete ? "" : "; the previous accuracy report stays in use"}` : null };
}

function accKnn(recs: ItemRec[], k: number) {
  const ok = recs.filter((r) => r.knn[k]?.top === r.truth).length;
  return recs.length ? ok / recs.length : 0;
}

export function replay(recs: ItemRec[], T: Thresholds, mode: "logprobs" | "nologprobs", engine: "v1" | "v2" = "v1") {
  let auto = 0, correct = 0, flagged = 0, flaggedCorrect = 0;
  const out: { id: string; outcome: string; final: string | null }[] = [];
  for (const r of recs) {
    if (r.error || !r.luna || !r.jev) continue;
    const k = r.knn[T.knn_k] ?? r.knn[10];
    const inp: PolicyInput = { mode, knn: k, luna: r.luna as any, jev: r.jev as any };
    const d = engine === "v2" ? decidePolicyV2(inp, T, (s) => s ?? "") : decidePolicy(inp, T, (s) => s ?? "");
    if (d.outcome === "auto_filed") { auto++; if (d.final === r.truth) correct++; }
    else if (d.outcome === "filed_unsure") { flagged++; if (d.final === r.truth) flaggedCorrect++; }
    out.push({ id: r.id, outcome: d.outcome, final: d.final });
  }
  return { auto, correct, flagged, flaggedCorrect, out };
}

async function buildReport(ctx: Ctx, recs: ItemRec[], tax: ReturnType<typeof loadTaxonomy>, mode: "logprobs" | "nologprobs", T0: Thresholds, variants: Record<string, number> | null, runId: number, decision: DecisionConfig = { engine: "v1" }, label?: string) {
  const usable = recs.filter((r) => !r.error && r.luna && r.jev);
  const n = usable.length;
  const engine = decision.engine;
  const acc = (f: (r: ItemRec) => boolean) => (n ? usable.filter(f).length / n : 0);
  const layers = {
    knn_k10: acc((r) => r.knn[10]?.top === r.truth),
    luna: acc((r) => r.luna?.choice === r.truth),
    luna_or_runner_up: acc((r) => r.luna?.choice === r.truth || (!!r.luna?.runner_up && r.luna.runner_up === r.truth)),
    jev_pass1: acc((r) => r.jev?.pass1.choice === r.truth),
    jev_pass2: acc((r) => r.jev?.pass2.choice === r.truth),
    jev_agreement: acc((r) => !!r.jev?.agree),
    all_three_agree: acc((r) => r.luna?.choice === r.jev?.choice && r.jev?.choice === r.knn[10]?.top),
  };
  const lunaGrid = mode === "logprobs" ? GRID.luna : [T0.luna_min_p];
  const grid: { luna_min_p: number; jev_min_p: number; knn_min_share: number; knn_k: number; auto: number; correct: number; auto_rate: number; precision: number; wilson_lower: number; to_sort: number }[] = [];
  // ~3,300 settings × every post: yield to the event loop between rows so the UI stays responsive on a Pi
  for (const lp of lunaGrid) for (const jp of GRID.jev) { await new Promise((r) => setImmediate(r)); for (const ks of GRID.knn) for (const k of GRID.k) {
    const T = { ...T0, luna_min_p: lp, jev_min_p: jp, knn_min_share: ks, knn_k: k };
    const { auto, correct } = replay(usable, T, mode, engine);
    grid.push({ luna_min_p: lp, jev_min_p: jp, knn_min_share: ks, knn_k: k, auto, correct, auto_rate: n ? auto / n : 0, precision: auto ? correct / auto : 0, wilson_lower: wilsonLower(correct, auto), to_sort: n - auto });
  } }
  const passing = grid.filter((g) => g.auto > 0 && g.precision >= TARGET_PRECISION);
  passing.sort((a, b) => b.auto_rate - a.auto_rate || b.wilson_lower - a.wilson_lower || b.luna_min_p + b.jev_min_p - (a.luna_min_p + a.jev_min_p));
  const best = passing[0] ?? null;
  const current = grid.find((g) => g.luna_min_p === (mode === "logprobs" ? T0.luna_min_p : T0.luna_min_p) && g.jev_min_p === T0.jev_min_p && g.knn_min_share === T0.knn_min_share && g.knn_k === T0.knn_k)
    ?? (() => { const { auto, correct } = replay(usable, T0, mode, engine); return { ...T0, auto, correct, auto_rate: n ? auto / n : 0, precision: auto ? correct / auto : 0, wilson_lower: wilsonLower(correct, auto), to_sort: n - auto }; })();
  const useT: Thresholds = best ? { ...T0, luna_min_p: best.luna_min_p, jev_min_p: best.jev_min_p, knn_min_share: best.knn_min_share, knn_k: best.knn_k } : T0;
  const { out, flagged, flaggedCorrect } = replay(usable, useT, mode, engine);
  const currentFlags = replay(usable, T0, mode, engine);
  const slugs = [...tax.folders.map((f) => f.slug), "other"];
  const matrix: number[][] = slugs.map(() => slugs.map(() => 0));
  const truthOf = new Map(usable.map((r) => [r.id, r.truth]));
  for (const o of out) {
    const ti = slugs.indexOf(truthOf.get(o.id)!), pi = slugs.indexOf(o.final ?? "other");
    if (ti >= 0 && pi >= 0) matrix[ti][pi]++;
  }
  const pairs: { a: string; b: string; n: number }[] = [];
  for (let i = 0; i < slugs.length; i++) for (let j = i + 1; j < slugs.length; j++) {
    const c = matrix[i][j] + matrix[j][i];
    if (c) pairs.push({ a: slugs[i], b: slugs[j], n: c });
  }
  pairs.sort((a, b) => b.n - a.n);
  const recById = new Map(usable.map((r) => [r.id, r]));
  const autoErrors = out.filter((o) => o.outcome === "auto_filed" && o.final !== truthOf.get(o.id)).map((o) => {
    const r = recById.get(o.id)!;
    return { id: o.id, truth: r.truth, got: o.final, thumb: r.thumb, author: r.author, text: r.text };
  });
  const runRow = ctx.db.prepare("SELECT cost_x, cost_openai, cost_gemini, cost_typesafe FROM runs WHERE id=?").get(runId) as Record<string, number>;
  const avg = (xs: (number | undefined)[]) => { const v = xs.filter((x): x is number => typeof x === "number"); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const names = Object.fromEntries([...tax.folders.map((f) => [f.slug, f.name]), ["other", "Other"]]);
  const noGood = !best || best.auto_rate < 0.5;
  const userLabels = recs.filter((r) => r.label === "user").length;
  const taxLabels = recs.filter((r) => r.label === "taxonomy").length;
  const subset = (label: "user" | "taxonomy" | "seed") => {
    const rows = usable.filter((r) => (r.label ?? "seed") === label);
    const sn = rows.length;
    const acc = (f: (r: ItemRec) => boolean) => (sn ? rows.filter(f).length / sn : 0);
    const { auto, correct, flagged: fl, flaggedCorrect: flc } = replay(rows, T0, mode, engine);
    return {
      n: sn, flagged: fl, flagged_precision: fl ? flc / fl : null,
      layers: { knn_k10: acc((r) => r.knn[10]?.top === r.truth), luna: acc((r) => r.luna?.choice === r.truth), luna_or_runner_up: acc((r) => r.luna?.choice === r.truth || (!!r.luna?.runner_up && r.luna.runner_up === r.truth)), jev: acc((r) => r.jev?.choice === r.truth) },
      current: { auto, correct, auto_rate: sn ? auto / sn : 0, precision: auto ? correct / auto : 0, wilson_lower: wilsonLower(correct, auto), to_sort: sn - auto },
    };
  };
  const by_label = { user: subset("user"), taxonomy: subset("taxonomy"), seed: subset("seed") };
  const userHead = by_label.user.n
    ? `Your labels: ${Math.round(by_label.user.current.auto_rate * 100)}% auto-filed at ${(by_label.user.current.precision * 100).toFixed(1)}% precision (n=${by_label.user.n}). `
    : "";
  return {
    generated_at: new Date().toISOString(), run_id: runId, mode, items: recs.length, usable: n, excluded_errors: recs.length - n,
    taxonomy_version: tax.version, user_labels: userLabels, taxonomy_labels: taxLabels, seed_labels: recs.length - userLabels - taxLabels, has_items: true,
    target_precision: TARGET_PRECISION, names, slugs, decision, label: label ?? null,
    // v2: everything not auto-filed is still filed, with the Unsure mark
    unsure: engine === "v2" ? { current: { flagged: currentFlags.flagged, precision: currentFlags.flagged ? currentFlags.flaggedCorrect / currentFlags.flagged : null }, recommended: { flagged, precision: flagged ? flaggedCorrect / flagged : null } } : null,
    layers, gemini_variants: variants, by_label,
    current: { thresholds: { luna_min_p: T0.luna_min_p, jev_min_p: T0.jev_min_p, knn_min_share: T0.knn_min_share, knn_k: T0.knn_k }, ...pick(current) },
    recommended: best ? { thresholds: { luna_min_p: best.luna_min_p, jev_min_p: best.jev_min_p, knn_min_share: best.knn_min_share, knn_k: best.knn_k }, ...pick(best) } : null,
    advice: noGood ? [
      "No setting reached 97% precision with at least half the posts auto-filed. In order:",
      userLabels < recs.length / 2 ? "1. Review labels: confirm or fix the posts where the models agree with each other but not with the old folder." : "1. Review the remaining label disagreements.",
      "2. Taxonomy change: turn the cross-cutting folders (Open source, Dev tips, Indie tools, Misc) into tags, then run this test again.",
      "3. Sharpen the descriptions of the most-confused folders (below) in Settings › Folders.",
    ] : [],
    grid_top: [...grid].filter((g) => g.auto > 0).sort((a, b) => b.precision - a.precision || b.auto_rate - a.auto_rate).slice(0, 25),
    frontier: frontier(grid),
    confusion: { slugs, matrix }, confused_pairs: pairs.slice(0, 10).map((p) => ({ ...p, a_name: names[p.a], b_name: names[p.b] })),
    auto_errors: autoErrors.slice(0, 60),
    cost: { x: runRow?.cost_x ?? 0, openai: runRow?.cost_openai ?? 0, gemini: runRow?.cost_gemini ?? 0, typesafe: runRow?.cost_typesafe ?? 0,
      total: (runRow?.cost_openai ?? 0) + (runRow?.cost_gemini ?? 0) + (runRow?.cost_typesafe ?? 0) },
    tokens: { luna_decision_input_avg: avg(usable.map((r) => r.luna_in)), luna_decision_model_estimate: 1381, jev_input_avg: avg(usable.map((r) => r.jev_in)), jev_model_estimate: 2238 },
    summary: (label ? `${label}: ` : "") + (decision.engine === "v2" ? `[judge ${decision.model} · reasoning ${decision.reasoning}${decision.images ? " · images" : ""}${decision.guide ? " · guide" : ""}${decision.user_examples ? " · your examples" : ""}] Luna top-1 ${(layers.luna * 100).toFixed(1)}%. ` : "") + (userHead) + (best
      ? `${Math.round(best.auto_rate * 100)}% auto-filed at ${(best.precision * 100).toFixed(1)}% precision (Wilson 95% lower bound ${(best.wilson_lower * 100).toFixed(1)}%)`
      : "No threshold setting reached 97% precision"),
  };
}

const pick = (g: { auto: number; correct: number; auto_rate: number; precision: number; wilson_lower: number; to_sort: number }) =>
  ({ auto: g.auto, correct: g.correct, auto_rate: g.auto_rate, precision: g.precision, wilson_lower: g.wilson_lower, to_sort: g.to_sort });

/** Pareto frontier for the chart: settings that no other setting beats on both precision and auto-file rate. */
function frontier(grid: { auto_rate: number; precision: number }[]) {
  const pts = grid.filter((g) => g.auto_rate > 0).sort((a, b) => b.auto_rate - a.auto_rate || b.precision - a.precision);
  const out: { auto_rate: number; precision: number }[] = [];
  let best = -1;
  for (const p of pts) if (p.precision > best) { out.push({ auto_rate: p.auto_rate, precision: p.precision }); best = p.precision; }
  return out.reverse();
}
