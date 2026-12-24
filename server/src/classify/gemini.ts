/** Layer 1a: Gemini gemini-embedding-2 multimodal embedding (§11.2). */
import type { Ctx } from "../context.js";
import { call, ProviderError } from "../providers/http.js";
import { geminiCost } from "./cost.js";

export const GEMINI_MODEL = "gemini-embedding-2";
export const TASK_PREFIX = "task: classification | query: ";
export type EmbedVariant = "plain" | "prefix" | "average";

export function l2(v: Float32Array): Float32Array {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  const n = Math.sqrt(s) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

function parseValues(j: any): number[] {
  const v = j?.embedding?.values ?? j?.embeddings?.[0]?.values; // ⚠ V3: second shape is the documented fallback
  if (!Array.isArray(v) || !v.length) throw new ProviderError("gemini", 200, "bad", "Gemini response had no embedding values");
  return v;
}

async function embedParts(ctx: Ctx, parts: any[], dim: number, runId: number | null, textLen: number, nImages: number) {
  const key = ctx.secrets.get("gemini_api_key");
  if (!key) throw new ProviderError("gemini", null, "auth", "Gemini key missing (add it in Settings)");
  const r = await call(ctx, {
    provider: "gemini", endpoint: `POST /v1beta/models/${GEMINI_MODEL}:embedContent`, runId, method: "POST",
    url: `${ctx.cfg.bases.gemini}/v1beta/models/${GEMINI_MODEL}:embedContent`,
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ model: `models/${GEMINI_MODEL}`, content: { parts }, output_dimensionality: dim }),
    meter: (j) => {
      const textTokens = j?.usageMetadata?.promptTokenCount ?? Math.ceil(textLen / 4);
      return { units: { input_tokens: textTokens, images: nImages, estimated: j?.usageMetadata ? undefined : true }, cost: geminiCost(textTokens, nImages) };
    },
  });
  return { values: parseValues(r.json), cost: r.cost };
}

/**
 * One aggregated embedding per item: text block + ≤6 JPEG parts, 768 dims, no task prefix (decision §11.2).
 * Images are dropped from the end one at a time if Gemini rejects the request as too large.
 */
export async function embedItem(ctx: Ctx, text: string, images: string[], runId: number | null, variant: EmbedVariant = "plain") {
  const dim = ctx.settings.get("embedding_dim") || 768;
  const imgs = images.slice(0, 6);
  const t = variant === "prefix" ? TASK_PREFIX + text : text;
  if (variant === "average") {
    const vecs: number[][] = [];
    let cost = 0;
    const one = await embedParts(ctx, [{ text: t }], dim, runId, t.length, 0);
    vecs.push(one.values); cost += one.cost;
    for (const b of imgs) {
      const e = await embedParts(ctx, [{ inline_data: { mime_type: "image/jpeg", data: b } }], dim, runId, 0, 1);
      vecs.push(e.values); cost += e.cost;
    }
    const avg = new Float32Array(vecs[0].length);
    for (const v of vecs) for (let i = 0; i < avg.length; i++) avg[i] += v[i] / vecs.length;
    return { vector: l2(avg), cost, images: imgs.length };
  }
  let n = imgs.length;
  for (;;) {
    const parts: any[] = [{ text: t }, ...imgs.slice(0, n).map((b) => ({ inline_data: { mime_type: "image/jpeg", data: b } }))];
    try {
      const e = await embedParts(ctx, parts, dim, runId, t.length, n);
      return { vector: l2(Float32Array.from(e.values)), cost: e.cost, images: n };
    } catch (err) {
      if (err instanceof ProviderError && (err.status === 400 || err.status === 413) && n > 0) { n--; continue; }
      throw err;
    }
  }
}
