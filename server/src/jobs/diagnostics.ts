/** Key tests (§14.3) and day-one diagnostics (§20 [Diag]: V1–V4, V6, V11). */
import { estimateJevTokens, jevRequest, jevTags } from "../classify/jev.js";
import { tagQuestions } from "../tags/folderTags.js";
import type { Ctx } from "../context.js";
import type { RunHandle, JobResult } from "./runner.js";
import { call, ProviderError } from "../providers/http.js";
import { getMe, accessToken, setKeyStatus } from "../x/oauth.js";
import { responses, openaiKey, LUNA, CAPTION_INSTRUCTIONS } from "../classify/luna.js";
import { embedItem, GEMINI_MODEL } from "../classify/gemini.js";
import { jev, JEV_MODEL } from "../classify/jev.js";
import { loadTaxonomy } from "../taxonomy.js";
import { modelImageJpeg } from "../enrich/media.js";
import { HttpError, nowIso } from "../util.js";
import type { ModelImage } from "../types.js";
import type { SecretName } from "../secrets.js";
import sharp from "sharp";

const KEY_OF: Record<SecretName, "x" | "openai" | "gemini" | "typesafe"> = { x_client_id: "x", openai_api_key: "openai", gemini_api_key: "gemini", typesafe_api_key: "typesafe" };

const errDetail = (e: unknown) => e instanceof ProviderError ? (e.status ? `${e.message.replace(/\s*\(HTTP \d+\)$/, "")} (HTTP ${e.status})` : e.message) : (e as Error)?.message || String(e);

/** One tiny real call per key; logged as a `test` run outside the job mutex. */
export async function testKey(ctx: Ctx, name: SecretName): Promise<{ ok: boolean; detail: string; ms: number }> {
  const key = KEY_OF[name];
  if (!key) throw new HttpError(404, "not_found", "Unknown key");
  const runId = ctx.runner.createRun("test", "manual", { key });
  const t0 = Date.now();
  let ok = false, detail = "";
  try {
    if (key === "x") {
      if (!ctx.secrets.get("x_client_id")) throw new ProviderError("x", null, "auth", "Add the X Client ID first");
      if (!ctx.secrets.tokens()) throw new ProviderError("x", null, "auth", "Press Connect X first");
      await accessToken(ctx, runId);
      const me = await getMe(ctx, runId);
      ok = true; detail = `@${me.username}`;
    } else if (key === "openai") {
      const r = await call(ctx, { provider: "openai", endpoint: `GET /v1/models/${LUNA}`, runId, url: `${ctx.cfg.bases.openai}/v1/models/${LUNA}`, headers: { Authorization: `Bearer ${openaiKey(ctx)}` }, maxAttempts: 2 });
      ok = true; detail = `${r.json?.id ?? LUNA} available`;
    } else if (key === "gemini") {
      const e = await embedItem(ctx, "ping", [], runId);
      ok = e.vector.length === 768; detail = ok ? "768 values" : `unexpected length ${e.vector.length}`;
    } else {
      const k = ctx.secrets.get("typesafe_api_key");
      if (!k) throw new ProviderError("typesafe", null, "auth", "TypeSafe key missing");
      const r = await call(ctx, { provider: "typesafe", endpoint: "GET /v1/models", runId, url: `${ctx.cfg.bases.typesafe}/v1/models`, headers: { Authorization: `Bearer ${k}` }, maxAttempts: 2 });
      const names = (r.json?.models || []).map((m: { name: string }) => m.name);
      ok = true; detail = names.includes(JEV_MODEL) ? `${JEV_MODEL} available` : `models: ${names.slice(0, 4).join(", ") || "none listed"}`;
    }
  } catch (e) { ok = false; detail = errDetail(e); }
  const ms = Date.now() - t0;
  setKeyStatus(ctx, key, ok, detail);
  ctx.runner.finishRun(runId, { status: ok ? "ok" : "failed", stats: { key, ms }, error: ok ? null : detail });
  ctx.bus.emit("run.finished", { run: ctx.db.prepare("SELECT * FROM runs WHERE id=?").get(runId) });
  return { ok, detail, ms };
}

export const DIAGNOSTICS = [
  { id: "v1", title: "V1 · Luna returns logprobs", cost: "< $0.0001" },
  { id: "v2", title: "V2 · Luna image-token count vs. formula", cost: "≈ $0.0003" },
  { id: "v3", title: "V3 · Gemini response shape (768 values)", cost: "≈ $0.0000002" },
  { id: "v4", title: "V4 · Gemini accepts 6 images, rejects 7", cost: "≈ $0.0015" },
  { id: "v6", title: "V6 · X bookmarks billed as Owned Reads", cost: "free (compare in console.x.com)" },
  { id: "v11", title: "V11 · Jev tokens as expected and jev-1.13.0 accepted", cost: "≈ $0.0001" },
] as const;
export type DiagId = (typeof DIAGNOSTICS)[number]["id"];

/** Python cost_model.py image token formula (high detail, ×1.2 multiplier). */
export function lunaImageTokens(w: number, h: number) {
  const patches = (W: number, H: number) => Math.ceil(W / 32) * Math.ceil(H / 32);
  let W = w, H = h;
  if (patches(W, H) > 2500) {
    const s = Math.sqrt((32 * 32 * 2500) / (W * H));
    W = Math.floor(W * s); H = Math.floor(H * s);
    while (patches(W, H) > 2500) { const r = W >= H ? (W - 1) / W : (H - 1) / H; W = Math.floor(W * r); H = Math.floor(H * r); }
  }
  return Math.round(patches(W, H) * 1.2);
}

function savedImage(ctx: Ctx, wantSquare = false): { id: string; img: ModelImage } | null {
  const rows = ctx.db.prepare("SELECT id, model_images_json FROM items WHERE status='active' AND model_images_json!='[]' ORDER BY save_seq DESC LIMIT 80").all() as { id: string; model_images_json: string }[];
  for (const r of rows) for (const m of JSON.parse(r.model_images_json) as ModelImage[]) if (m.w && m.h && (!wantSquare || m.w === m.h)) return { id: r.id, img: m };
  return null;
}

export async function runDiagnostic(ctx: Ctx, run: RunHandle, id: DiagId): Promise<JobResult> {
  let ok = false, detail = "";
  run.progress(0, 1, DIAGNOSTICS.find((d) => d.id === id)?.title ?? id);
  try {
    if (id === "v1") {
      const r = await responses(ctx, { model: LUNA, reasoning: { effort: "none" }, store: false, max_output_tokens: 16, top_logprobs: 20, include: ["message.output_text.logprobs"],
        input: "Answer with one letter: A = cats, B = dogs. Post: my puppy learned to sit" }, run.id, "diag V1")
        .catch((e) => { if (e instanceof ProviderError && e.status === 400) return null; throw e; });
      const tl = r?.json?.output?.find((o: any) => o.type === "message")?.content?.[0]?.logprobs?.[0]?.top_logprobs;
      ok = Array.isArray(tl) && tl.length >= 2;
      ctx.settings.set("logprobs_supported", ok);
      detail = ok ? `logprobs present (${tl.length} alternatives) → policy p1-logprobs` : "no logprobs → policy p1-nologprobs (automatic)";
    } else if (id === "v2") {
      const s = savedImage(ctx);
      if (!s) throw new Error("No saved post with a picture yet: press Refresh first");
      const jpg = await modelImageJpeg(ctx, s.img, run.id);
      if (!jpg) throw new Error("Could not load the picture");
      const meta = await sharp(jpg).metadata();
      const text = "Describe this image.";
      const base = { model: LUNA, reasoning: { effort: "none" }, store: false, max_output_tokens: 16 };
      const ctl = await responses(ctx, { ...base, input: [{ role: "developer", content: [{ type: "input_text", text: CAPTION_INSTRUCTIONS }] }, { role: "user", content: [{ type: "input_text", text }] }] }, run.id, "diag V2 control");
      const img = await responses(ctx, { ...base, input: [{ role: "developer", content: [{ type: "input_text", text: CAPTION_INSTRUCTIONS }] }, { role: "user", content: [{ type: "input_text", text }, { type: "input_image", image_url: `data:image/jpeg;base64,${jpg.toString("base64")}`, detail: "high" }] }] }, run.id, "diag V2 image");
      const measured = (img.json?.usage?.input_tokens ?? 0) - (ctl.json?.usage?.input_tokens ?? 0);
      const expected = lunaImageTokens(meta.width!, meta.height!);
      const diff = expected ? (measured - expected) / expected : 0;
      ok = Math.abs(diff) <= 0.1;
      detail = `${meta.width}×${meta.height}: measured ${measured} image tokens, formula ${expected} (${diff >= 0 ? "+" : ""}${(diff * 100).toFixed(1)}%)`;
    } else if (id === "v3") {
      const e = await embedItem(ctx, "ping", [], run.id);
      ok = e.vector.length === 768;
      detail = `embedding length ${e.vector.length}`;
    } else if (id === "v4") {
      const s = savedImage(ctx);
      if (!s) throw new Error("No saved post with a picture yet: press Refresh first");
      const jpg = (await modelImageJpeg(ctx, s.img, run.id))!;
      const small = (await sharp(jpg).resize(256, 256, { fit: "inside" }).jpeg({ quality: 70 }).toBuffer()).toString("base64");
      const key = ctx.secrets.get("gemini_api_key");
      if (!key) throw new ProviderError("gemini", null, "auth", "Gemini key missing");
      const req = (n: number) => call(ctx, {
        provider: "gemini", endpoint: `POST /v1beta/models/${GEMINI_MODEL}:embedContent (diag ${n} images)`, runId: run.id, method: "POST", maxAttempts: 2,
        url: `${ctx.cfg.bases.gemini}/v1beta/models/${GEMINI_MODEL}:embedContent`, headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ model: `models/${GEMINI_MODEL}`, content: { parts: [{ text: "diag" }, ...Array.from({ length: n }, () => ({ inline_data: { mime_type: "image/jpeg", data: small } }))] }, output_dimensionality: 768 }),
        meter: () => ({ units: { images: n }, cost: n * 0.00012 }),
      });
      const six = await req(6).then(() => "200").catch((e) => `HTTP ${e.status ?? "?"}`);
      const seven = await req(7).then(() => "200").catch((e) => `HTTP ${e.status ?? "?"}`);
      ok = six === "200" && seven !== "200";
      detail = `6 images → ${six}; 7 images → ${seven}`;
    } else if (id === "v6") {
      const rows = ctx.db.prepare("SELECT COUNT(*) calls, COALESCE(SUM(cost_usd),0) cost FROM api_calls WHERE provider='x' AND endpoint LIKE 'GET /2/users/:id/bookmarks%'").get() as { calls: number; cost: number };
      ok = true;
      detail = `Activity log: ${rows.calls} bookmarks call(s), $${rows.cost.toFixed(3)} at $0.001 per post. Compare with console.x.com › Usage.`;
    } else if (id === "v11") {
      const r = ctx.db.prepare("SELECT id, text_block, caption FROM items WHERE status='active' ORDER BY save_seq DESC LIMIT 1").get() as { id: string; text_block: string; caption: string | null } | undefined;
      if (!r) throw new Error("No saved posts yet: press Refresh first");
      const tax = loadTaxonomy(ctx.db, ctx.settings.get("taxonomy_version"));
      const j = await jev(ctx, tax, r.id, r.text_block, r.caption, run.id);
      const tokens = (j.usage as any)?.input_tokens ?? 0;
      // 2,238 tokens was measured with the original 8 tag questions; scale by request size for today's folders + tags
      const base = estimateJevTokens(jevRequest(tax, r.id, r.text_block, r.caption, jevTags()).body);
      const now = estimateJevTokens(jevRequest(tax, r.id, r.text_block, r.caption, tagQuestions(ctx)).body);
      const expected = Math.round(2238 * (now / Math.max(1, base)));
      const diff = (tokens - expected) / expected;
      ok = Math.abs(diff) <= 0.25 && String(j.model).startsWith("jev");
      detail = `model ${j.model}; ${tokens} input tokens vs. ${expected.toLocaleString("en-US")} expected (${diff >= 0 ? "+" : ""}${(diff * 100).toFixed(0)}%)`;
    }
  } catch (e) { ok = false; detail = errDetail(e); }
  const all = ctx.settings.get("diagnostics");
  all[id] = { at: nowIso(), ok, detail };
  ctx.settings.set("diagnostics", all);
  run.progress(1, 1, "Done");
  return { status: ok ? "ok" : "failed", stats: { check: id, ok }, result: { detail }, error: ok ? null : detail };
}
