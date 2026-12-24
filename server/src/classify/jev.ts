/** Layer 3: TypeSafe Jev (jev-1.13.0), two choice passes + 8 noul tags in one request (§11.5). */
import type { Ctx } from "../context.js";
import { call, ProviderError } from "../providers/http.js";
import { typesafeCost } from "./cost.js";
import type { Taxonomy } from "../taxonomy.js";
import { seeded } from "../util.js";
import { tagQuestions } from "../tags/folderTags.js";
import { readGuide } from "./judge.js";

export const JEV_MODEL = "jev-1.13.0";
export const JEV_INSTRUCTIONS = "Which folder of the user's X bookmark dashboard should this saved post be filed in? Judge by its main subject.";
export const OTHER_CRITERION = "None of the folders above fits well";
export const JEV_TAGS: [string, string][] = [
  ["tag_free_resource", "Free resource"], ["tag_github_repo", "GitHub repo"], ["tag_animation", "Animation"],
  ["tag_thread_guide", "Thread / guide"], ["tag_claude", "Claude"], ["tag_palettes", "Palettes"],
  ["tag_typography", "Typography"], ["tag_codex_openai", "Codex / OpenAI"],
];
/** Default tag threshold (Settings: tag_min_p). */
export const TAG_MIN = 0.6;

/** A yes/no tag question: [answer key, label, optional criteria, kind]. Converted tags (former folders) carry criteria;
 *  folder-matching tags ("topic") ask whether the post involves the folder's subject even if it's filed elsewhere. */
export type JevTag = [string, string, string?, "topic"?];
/** The fixed topic tags plus the tags created by an applied taxonomy change. */
export function jevTags(converted: { key: string; label: string; criteria: string }[] = []): JevTag[] {
  return [...JEV_TAGS.map(([k, l]) => [k, l] as JevTag), ...converted.filter((c) => !JEV_TAGS.some(([k]) => k === c.key)).map((c) => [c.key, c.label, c.criteria] as JevTag)];
}

/** Pass 2 order: deterministic shuffle seeded by the tweet id; first option differs from pass 1's. */
export function shuffledOrder(order: string[], tweetId: string): string[] {
  const rnd = seeded("jev:" + tweetId);
  const a = [...order];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  if (a.length > 1 && a[0] === order[0]) { const j = 1 + Math.floor(rnd() * (a.length - 1)); [a[0], a[j]] = [a[j], a[0]]; }
  return a;
}

export function jevRequest(tax: Taxonomy, tweetId: string, block: string, cap: string | null, tags: JevTag[] = jevTags(), guide?: string | null) {
  const order1 = [...tax.folders.map((f) => f.slug), "other"];
  const order2 = shuffledOrder(order1, tweetId);
  // the owner's filing guide (hand-written rules + rules learned from Teach) reaches the grader too, not only the judge
  const instructions = guide ? `${JEV_INSTRUCTIONS}\n\nThe owner's filing guide. When it conflicts with a folder description, the guide wins:\n${guide}` : JEV_INSTRUCTIONS;
  const crit = (order: string[]) => Object.fromEntries(order.map((s) => {
    if (s === "other") return [s, tax.folders.some((f) => f.slug === "misc") ? `${OTHER_CRITERION}, not even Misc` : OTHER_CRITERION];
    const f = tax.folders.find((x) => x.slug === s)!;
    return [s, { covers: f.not_for ? `${f.description} Not for: ${f.not_for}` : f.description, typical: f.typical }];
  }));
  const questions: Record<string, unknown> = {
    folder_pass1: { type: "choice", instructions, criteria: crit(order1) },
    folder_pass2: { type: "choice", instructions, criteria: crit(order2) },
  };
  for (const [k, label, criteria, kind] of tags) questions[k] = { type: "noul", instructions: tagInstructions(label, criteria, kind) };
  const state: Record<string, string> = { post: block };
  if (cap) state.image_description = cap;
  return { body: { state, model: JEV_MODEL, questions }, order1, order2 };
}

export function tagInstructions(label: string, criteria?: string, kind?: "topic") {
  if (kind === "topic") return `Does this post substantially involve "${label}", even if its main subject is something else? ${label}: ${criteria ?? ""}`.trim();
  return criteria ? `Is this post "${label}"? ${criteria}` : `Is this post substantially about: ${label}?`;
}

/** Rough input-token count for a Jev request: ≈ 3.55 JSON characters per token (calibrated so the update-2 request averages the 2,238 tokens TypeSafe documents). */
export const estimateJevTokens = (body: unknown) => Math.round(JSON.stringify(body).length / 3.55);

export type JevPass = { choice: string; probabilities: Record<string, number>; confidence: number };
export type JevResult = {
  model: string; pass1: JevPass; pass2: JevPass; order2: string[]; agree: boolean; choice: string | null; p: number;
  mean_prob: Record<string, number>; tags: Record<string, number>; tag_labels: string[]; usage: unknown; cost: number;
};

export async function jev(ctx: Ctx, tax: Taxonomy, tweetId: string, block: string, cap: string | null, runId: number | null, tagsOverride?: JevTag[]): Promise<JevResult> {
  const key = ctx.secrets.get("typesafe_api_key");
  if (!key) throw new ProviderError("typesafe", null, "auth", "TypeSafe key missing (add it in Settings)");
  const tagList = tagsOverride ?? tagQuestions(ctx);
  const tagMin = ctx.settings.get("tag_min_p") ?? TAG_MIN;
  const guide = ctx.settings.get("decision_engine") === "v2" && ctx.settings.get("decision_guide") ? readGuide(ctx) : null;
  const { body, order1, order2 } = jevRequest(tax, tweetId, block, cap, tagList, guide);
  const r = await call(ctx, {
    provider: "typesafe", endpoint: "POST /v1/systemone", runId, method: "POST",
    url: `${ctx.cfg.bases.typesafe}/v1/systemone`,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    meter: (j) => ({ units: { model: j?.model, input_tokens: j?.usage?.input_tokens ?? 0 }, cost: typesafeCost(j?.usage?.input_tokens ?? 0) }),
  });
  const a = r.json?.answers || {};
  const pass = (q: string): JevPass => {
    const x = a[q];
    if (!x || typeof x.choice !== "string" || !order1.includes(x.choice) || typeof x.probabilities !== "object")
      throw new ProviderError("typesafe", r.status, "bad", `TypeSafe answer ${q} is missing or invalid`);
    return { choice: x.choice, probabilities: x.probabilities, confidence: Number(x.confidence ?? 0) };
  };
  const p1 = pass("folder_pass1"), p2 = pass("folder_pass2");
  const mean_prob: Record<string, number> = {};
  for (const s of order1) mean_prob[s] = ((p1.probabilities[s] ?? 0) + (p2.probabilities[s] ?? 0)) / 2;
  const agree = p1.choice === p2.choice;
  const p = agree ? mean_prob[p1.choice] : Math.max(mean_prob[p1.choice], mean_prob[p2.choice]);
  const tags: Record<string, number> = {};
  const tag_labels: string[] = [];
  for (const [k, label] of tagList) {
    const v = Number(a[k]?.noul);
    if (Number.isFinite(v)) { tags[k] = v; if (v >= tagMin) tag_labels.push(label); }
  }
  return { model: r.json?.model ?? JEV_MODEL, pass1: p1, pass2: p2, order2, agree, choice: agree ? p1.choice : null, p, mean_prob, tags, tag_labels, usage: r.json?.usage ?? null, cost: r.cost };
}
