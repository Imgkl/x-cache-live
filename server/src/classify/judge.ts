/**
 * Decision v2 ("judge"): one informed call instead of a one-letter guess.
 * The model sees the post, its images, the owner's filing guide, the author's earlier filing and the owner's own
 * confirmed examples, and answers with folder + runner-up + confidence + a short reason (reasoning optional).
 */
import fs from "node:fs";
import type { Ctx } from "../context.js";
import { ProviderError } from "../providers/http.js";
import type { Taxonomy } from "../taxonomy.js";
import { responses, outputText, decisionPrefix, LUNA, type Example, type LunaDecision } from "./luna.js";

export type Reasoning = "none" | "low" | "medium";
export type JudgeOpts = { model: string; reasoning: Reasoning; images: boolean; guide: boolean; user_examples: boolean; author: boolean; examples_n?: number };
export type AuthorHistory = { handle: string; counts: Record<string, number> } | null;
export type JudgeExample = Example & { id: string; confirmed: boolean };

export const JUDGE_MODELS = ["gpt-6-luna", "gpt-5.4-mini", "gpt-6-sol", "gpt-6.1-sol"] as const;

/** Settings → options, with per-run overrides (the eval passes them). */
export function judgeOpts(ctx: Ctx, over: Partial<JudgeOpts> = {}): JudgeOpts {
  const s = ctx.settings;
  return {
    model: over.model ?? (s.get("decision_model") || LUNA),
    reasoning: over.reasoning ?? s.get("decision_reasoning"),
    images: over.images ?? s.get("decision_images"),
    guide: over.guide ?? s.get("decision_guide"),
    user_examples: over.user_examples ?? s.get("decision_user_examples"),
    author: over.author ?? s.get("decision_author_history"),
    examples_n: over.examples_n,
  };
}

export function readGuide(ctx: Ctx): string {
  try { return fs.readFileSync(ctx.paths.guide, "utf8").trim(); } catch { return ""; }
}

/** The author's other filed posts, by folder (excluding the post being decided). */
export function authorHistory(ctx: Ctx, handle: string | null | undefined, excludeId: string): AuthorHistory {
  if (!handle) return null;
  const rows = ctx.db.prepare(`SELECT folder_slug s, COUNT(*) n FROM items
    WHERE id!=? AND status='active' AND state!='to_sort' AND folder_slug IS NOT NULL
      AND json_extract(data_json,'$.author.handle')=? AND folder_slug IN (SELECT slug FROM folders WHERE active=1)
    GROUP BY 1 ORDER BY 2 DESC`).all(excludeId, handle) as { s: string; n: number }[];
  if (!rows.length) return null;
  return { handle, counts: Object.fromEntries(rows.map((r) => [r.s, r.n])) };
}

/** Up to n examples from the neighbour list (nearest first); with preferUser the owner's confirmed labels come first. */
export function pickExamples(ctx: Ctx, neighbourIds: string[], n: number, preferUser: boolean, name: (s: string | null | undefined) => string): JudgeExample[] {
  if (!neighbourIds.length || n <= 0) return [];
  const rows = ctx.db.prepare(`SELECT id, folder_slug, text_block, caption, label_source FROM items WHERE id IN (${neighbourIds.map(() => "?").join(",")})`)
    .all(...neighbourIds) as { id: string; folder_slug: string | null; text_block: string; caption: string | null; label_source: string | null }[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  let ordered = neighbourIds.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r && !!r.folder_slug);
  if (preferUser) ordered = [...ordered.filter((r) => r.label_source === "user"), ...ordered.filter((r) => r.label_source !== "user")];
  return ordered.slice(0, n).map((r) => ({ id: r.id, name: name(r.folder_slug), block: r.text_block, caption: r.caption, confirmed: r.label_source === "user" }));
}

/** Developer prefix: the folder list (same text as v1) + the filing guide + the answer format. */
export function judgePrefix(tax: Taxonomy, guide: string): string {
  const lines = decisionPrefix(tax).split("\n");
  if (/^Answer with the single folder letter/.test(lines[lines.length - 1])) lines.pop();
  if (guide) lines.push("", "The owner's filing guide. When it conflicts with a folder description, the guide wins:", guide);
  lines.push("", "Decide the folder. Then give the runner-up (the folder you would choose if the first did not exist), your confidence, and one short reason (at most 25 words) naming what in the post decided it.");
  return lines.join("\n");
}

export function judgeUser(examples: JudgeExample[], block: string, cap: string | null, hist: AuthorHistory, name: (s: string | null | undefined) => string): string {
  const parts: string[] = [];
  if (examples.length) {
    parts.push("Labelled examples (the owner's own past posts; follow their filing unless the new post clearly differs):");
    examples.forEach((e, i) => parts.push(`Example ${i + 1} -> ${e.name}${e.confirmed ? " (filed by the owner)" : ""}\n${e.block.slice(0, 500)}${e.caption ? `\n[Image: ${e.caption}]` : ""}\n`));
  }
  if (hist && Object.keys(hist.counts).length) parts.push(`This author's earlier bookmarks: ${Object.entries(hist.counts).map(([s, n]) => `${name(s)} ×${n}`).join(", ")}.`, "");
  parts.push(`New post:\n${block}${cap ? `\n[Image: ${cap}]` : ""}`);
  return parts.join("\n");
}

export function judgeRequest(ctx: Ctx, tax: Taxonomy, examples: JudgeExample[], block: string, cap: string | null, images: string[], hist: AuthorHistory, opts: JudgeOpts, name: (s: string | null | undefined) => string) {
  const letters = [...tax.folders.map((f) => f.letter), tax.other.letter];
  const detail = ctx.settings.get("luna_image_detail") || "high";
  const guide = opts.guide ? readGuide(ctx) : "";
  const imgs = opts.images ? images.slice(0, 6) : [];
  const input = [
    { role: "developer", content: [{ type: "input_text", text: judgePrefix(tax, guide) }] },
    { role: "user", content: [{ type: "input_text", text: judgeUser(examples, block, cap, hist, name) }, ...imgs.map((b) => ({ type: "input_image", image_url: `data:image/jpeg;base64,${b}`, detail }))] },
  ];
  const schema = {
    type: "object", additionalProperties: false, required: ["folder", "runner_up", "confidence", "reason"],
    properties: { folder: { type: "string", enum: letters }, runner_up: { type: "string", enum: letters }, confidence: { type: "string", enum: ["high", "medium", "low"] }, reason: { type: "string" } },
  };
  const body = {
    model: opts.model, reasoning: { effort: opts.reasoning }, store: false,
    // a classifier should answer the same way twice; temperature is only accepted with reasoning off
    ...(opts.reasoning === "none" ? { temperature: 0 } : {}),
    // reasoning tokens count against this budget; with reasoning off the JSON answer needs well under 120
    max_output_tokens: opts.reasoning === "none" ? 120 : 4000,
    input, text: { format: { type: "json_schema", name: "folder_decision", strict: true, schema } },
  };
  return { body, letters, images: imgs.length, guide: !!guide };
}

export async function judge(ctx: Ctx, tax: Taxonomy, examples: JudgeExample[], block: string, cap: string | null, images: string[], hist: AuthorHistory, opts: JudgeOpts, runId: number | null): Promise<LunaDecision> {
  const name = (s: string | null | undefined) => (s === "other" ? "Other" : s ? tax.folders.find((f) => f.slug === s)?.name ?? s : "none");
  const { body, images: nImg, guide } = judgeRequest(ctx, tax, examples, block, cap, images, hist, opts, name);
  let cost = 0;
  let lastErr = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await responses(ctx, body, runId, "judge");
    cost += r.cost;
    if (r.json?.status === "incomplete") { lastErr = `Judge ran out of output tokens (${r.json?.incomplete_details?.reason ?? "incomplete"})`; continue; }
    let parsed: any = null;
    try { parsed = JSON.parse(outputText(r.json)); } catch { lastErr = "Judge returned no JSON"; continue; }
    const letter = typeof parsed?.folder === "string" && tax.slugOf[parsed.folder] ? parsed.folder : null;
    if (!letter) { lastErr = "Judge returned no valid folder letter"; continue; }
    const ru = typeof parsed?.runner_up === "string" && tax.slugOf[parsed.runner_up] ? tax.slugOf[parsed.runner_up] : null;
    const conf = (["high", "medium", "low"] as const).includes(parsed?.confidence) ? parsed.confidence as "high" | "medium" | "low" : null;
    return {
      model: r.json?.model ?? opts.model, choice: tax.slugOf[letter], letter, probs: null, p: null, mass: null, logprobs_available: false,
      caption_used: !!cap, examples: examples.map((e) => e.id), usage: r.json?.usage ?? null, cost, mode: "judge",
      runner_up: ru, reason: typeof parsed?.reason === "string" ? parsed.reason.slice(0, 300) : null, self_confidence: conf,
      images_used: nImg, guide_used: guide, reasoning: opts.reasoning,
    };
  }
  throw new ProviderError("openai", null, "bad", lastErr || "Judge failed");
}
