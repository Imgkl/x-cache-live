/** Layer 2: OpenAI gpt-6-luna caption (§11.3) and folder decision (§11.4). */
import type { Ctx } from "../context.js";
import { call, ProviderError } from "../providers/http.js";
import { openaiCost } from "./cost.js";
import type { Taxonomy } from "../taxonomy.js";

export const LUNA = "gpt-6-luna";

export const CAPTION_INSTRUCTIONS =
  "You describe images attached to an X (Twitter) post so a classifier that cannot see images can file it.\n" +
  "Write ONE sentence, at most 30 words. Say what kind of visual it is (UI screenshot, code, colour palette, font specimen, icon set, product photo, AI-generated art, video frame, diagram, text graphic...) and include any clearly visible product names, headings or on-screen text that reveal the topic. No opinions, no hashtags.\n" +
  "If there are several images, describe them together in that one sentence.";

export function openaiKey(ctx: Ctx) {
  const k = ctx.secrets.get("openai_api_key");
  if (!k) throw new ProviderError("openai", null, "auth", "OpenAI key missing (add it in Settings)");
  return k;
}

export async function responses(ctx: Ctx, body: any, runId: number | null, label: string) {
  return call(ctx, {
    provider: "openai", endpoint: `POST /v1/responses (${label})`, runId, method: "POST",
    url: `${ctx.cfg.bases.openai}/v1/responses`,
    headers: { Authorization: `Bearer ${openaiKey(ctx)}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    meter: (j) => ({ units: { model: j?.model ?? body.model, input_tokens: j?.usage?.input_tokens ?? 0, output_tokens: j?.usage?.output_tokens ?? 0 }, cost: openaiCost(body.model, j?.usage) }),
  });
}

/** Concatenated output_text of the output message(s). */
export function outputText(j: any): string {
  if (typeof j?.output_text === "string") return j.output_text;
  let s = "";
  for (const o of j?.output || []) if (o.type === "message") for (const c of o.content || []) if (c.type === "output_text") s += c.text || "";
  return s;
}

function firstLogprobs(j: any): { token: string; logprob: number }[] | null {
  for (const o of j?.output || []) if (o.type === "message") for (const c of o.content || []) {
    if (c.type === "output_text" && Array.isArray(c.logprobs) && c.logprobs.length) {
      const tl = c.logprobs[0].top_logprobs;
      if (Array.isArray(tl) && tl.length) return tl;
    }
  }
  return null;
}

export async function caption(ctx: Ctx, textBlock: string, images: string[], runId: number | null) {
  const detail = ctx.settings.get("luna_image_detail") || "high";
  const r = await responses(ctx, {
    model: LUNA, reasoning: { effort: "none" }, store: false, max_output_tokens: 60,
    input: [
      { role: "developer", content: [{ type: "input_text", text: CAPTION_INSTRUCTIONS }] },
      { role: "user", content: [{ type: "input_text", text: textBlock }, ...images.slice(0, 6).map((b) => ({ type: "input_image", image_url: `data:image/jpeg;base64,${b}`, detail }))] },
    ],
  }, runId, "caption");
  const text = outputText(r.json).trim().slice(0, 300);
  if (!text) throw new ProviderError("openai", r.status, "bad", "Luna returned an empty caption");
  return { caption: text, model: r.json?.model ?? LUNA, usage: r.json?.usage ?? null, cost: r.cost };
}

/** Static prefix generated from the taxonomy (§11.4; verbatim for the original 20 folders). "Not for" lines appear once a folder has one. */
export function decisionPrefix(tax: Taxonomy): string {
  const lines = ["You file a saved X (Twitter) post into exactly one folder of the user's bookmark dashboard.", "Folders:"];
  for (const f of tax.folders) lines.push(`${f.letter} = ${f.name}: ${f.description}.${f.not_for ? ` Not for: ${f.not_for}` : ""} Typical: ${f.typical}.`.replace(/\.\. /g, ". "));
  lines.push(`${tax.other.letter} = Other: ${tax.other.description}.`);
  lines.push("");
  const has = (slug: string) => tax.folders.some((f) => f.slug === slug);
  const generic = ["media-visual", "misc"].filter(has).map((s) => tax.folders.find((f) => f.slug === s)!.name);
  const rules = ["Rules: choose by the post's main subject (text, image description, link card and quoted post together)."];
  if (generic.length) rules.push(`Prefer a specific folder over ${generic.join(" or ")}.`);
  const misc = tax.folders.find((f) => f.slug === "misc")?.name;
  if (misc && has("media-visual")) rules.push(`Memes, jokes, reaction posts and articles or opinions with no clear topic go to ${misc}, not ${tax.folders.find((f) => f.slug === "media-visual")!.name}.`);
  else if (misc) rules.push(`A joke, meme, funny story or chatter goes to ${misc}, whatever it is about; a real thing (a tool, product, site, screen, artwork, tutorial or tip) goes to its topic's folder, even when the post is short or unexplained.`);
  if (has("open-source")) rules.push("'Open source' only when the repo is not Flutter- or Swift-specific.");
  else rules.push("Whether something is open source, a tip or an indie launch is not a folder: file it by its topic.");
  rules.push(`Use ${tax.other.letter} only if nothing fits${has("misc") ? " (not even Misc)" : ""}. The labelled examples are the user's own most similar past posts; follow their filing unless the new post clearly differs.`);
  lines.push(rules.join(" "));
  lines.push("Answer with the single folder letter only.");
  return lines.join("\n");
}

export type Example = { name: string; block: string; caption?: string | null };
export function decisionUser(examples: Example[], block: string, cap: string | null): string {
  const parts = ["Labelled examples:"];
  examples.forEach((e, i) => {
    parts.push(`Example ${i + 1} -> ${e.name}\n${e.block.slice(0, 500)}${e.caption ? `\n[Image: ${e.caption}]` : ""}\n`);
  });
  parts.push(`New post:\n${block}${cap ? `\n[Image: ${cap}]` : ""}`);
  return parts.join("\n");
}

export type LunaDecision = {
  model: string; choice: string; letter: string; probs: Record<string, number> | null; p: number | null; mass: number | null;
  logprobs_available: boolean; caption_used: boolean; examples: string[]; usage: unknown; cost: number; mode: "logprobs" | "structured" | "judge";
  /** decision v2 (judge) extras */
  runner_up?: string | null; reason?: string | null; self_confidence?: "high" | "medium" | "low" | null; images_used?: number; guide_used?: boolean; reasoning?: string;
};

export async function decide(ctx: Ctx, tax: Taxonomy, examples: (Example & { id: string })[], block: string, cap: string | null,
  runId: number | null, wantLogprobs: boolean): Promise<LunaDecision> {
  const model = ctx.settings.get("decision_model") || LUNA;
  const input = [
    { role: "developer", content: [{ type: "input_text", text: decisionPrefix(tax) }] },
    { role: "user", content: [{ type: "input_text", text: decisionUser(examples, block, cap) }] },
  ];
  const letters = [...tax.folders.map((f) => f.letter), tax.other.letter];
  let cost = 0;
  const base = { model, reasoning: { effort: "none" }, store: false, max_output_tokens: 16, input };
  const structured = { ...base, text: { format: { type: "json_schema", name: "folder_choice", strict: true, schema: { type: "object", additionalProperties: false, required: ["folder"], properties: { folder: { type: "string", enum: letters } } } } } };
  const parseLetter = (t: string) => { const c = t.trim()[0]; return c && /^[A-Z]$/.test(c) && tax.slugOf[c] ? c : null; };
  const finish = (letter: string, probs: Record<string, number> | null, mass: number | null, j: any, mode: LunaDecision["mode"]): LunaDecision => ({
    model: j?.model ?? model, choice: tax.slugOf[letter], letter, probs, p: probs ? probs[tax.slugOf[letter]] ?? 0 : null, mass,
    logprobs_available: !!probs, caption_used: !!cap, examples: examples.map((e) => e.id), usage: j?.usage ?? null, cost, mode,
  });

  if (wantLogprobs) {
    let r;
    try {
      r = await responses(ctx, { ...base, top_logprobs: 20, include: ["message.output_text.logprobs"] }, runId, "decision");
    } catch (e) {
      // automatic fallback: a 400 here most likely means logprobs aren't supported for this model (⚠ V1)
      if (e instanceof ProviderError && e.status === 400) {
        if (ctx.settings.get("logprobs_supported") == null) ctx.settings.set("logprobs_supported", false);
        r = null;
      } else throw e;
    }
    if (r) {
      cost += r.cost;
      const letter = parseLetter(outputText(r.json));
      const tl = firstLogprobs(r.json);
      if (letter) {
        if (tl) {
          const raw: Record<string, number> = {};
          for (const e of tl) {
            const L = String(e.token).trim();
            if (letters.includes(L)) raw[L] = Math.max(raw[L] ?? 0, Math.exp(e.logprob));
          }
          const mass = Object.values(raw).reduce((a, b) => a + b, 0);
          if (mass > 0) {
            const probs: Record<string, number> = {};
            for (const L of letters) probs[tax.slugOf[L]] = (raw[L] ?? 0) / mass;
            return finish(letter, probs, mass, r.json, "logprobs");
          }
        }
        return finish(letter, null, null, r.json, "logprobs");
      }
      // invalid → retry once with the structured-output request below
    }
  }
  const r2 = await responses(ctx, structured, runId, "decision-structured");
  cost += r2.cost;
  let letter: string | null = null;
  try { letter = parseLetter(JSON.parse(outputText(r2.json)).folder || ""); } catch { letter = parseLetter(outputText(r2.json)); }
  if (!letter) throw new ProviderError("openai", r2.status, "bad", "Luna returned no valid folder letter");
  return finish(letter, null, null, r2.json, "structured");
}
