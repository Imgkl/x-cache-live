/** One-time seed setup (§11.9): Gemini embeddings for all seed items + Luna captions for image posts. Resumable. */
import type { Ctx } from "../context.js";
import type { RunHandle, JobResult } from "./runner.js";
import { embedItem, GEMINI_MODEL } from "../classify/gemini.js";
import { caption as lunaCaption } from "../classify/luna.js";
import { toBlob } from "../classify/knn.js";
import { modelImagesB64 } from "../enrich/media.js";
import { stopsRun } from "../providers/http.js";
import { endOnProviderError } from "./sync.js";
import { nowIso, pool, sha256 } from "../util.js";
import type { ModelImage } from "../types.js";

type Row = { id: string; text_block: string; model_images_json: string; caption: string | null; has_emb: number; input_hash: string | null };

export function seedProgress(ctx: Ctx) {
  const total = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE source='seed'").get() as { n: number }).n;
  const embedded = (ctx.db.prepare("SELECT COUNT(*) n FROM items i JOIN embeddings e ON e.item_id=i.id WHERE i.source='seed'").get() as { n: number }).n;
  const imgTotal = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE source='seed' AND model_images_json!='[]'").get() as { n: number }).n;
  const captioned = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE source='seed' AND model_images_json!='[]' AND caption IS NOT NULL").get() as { n: number }).n;
  return { embedded, captioned, total, images_total: imgTotal, done: embedded === total };
}

export const embHash = (block: string, imgs: ModelImage[], variant = "plain") => sha256(block + "\n" + imgs.map((m) => m.url).join("\n") + "\n" + variant);

export async function runSeedSetup(ctx: Ctx, run: RunHandle): Promise<JobResult> {
  const rows = ctx.db.prepare(`SELECT i.id, i.text_block, i.model_images_json, i.caption, e.item_id IS NOT NULL has_emb, e.input_hash
    FROM items i LEFT JOIN embeddings e ON e.item_id=i.id WHERE i.source='seed' ORDER BY i.save_seq DESC`).all() as Row[];
  const todo = rows.filter((r) => !r.has_emb || (JSON.parse(r.model_images_json).length > 0 && !r.caption));
  const stats = { todo: todo.length, embedded: 0, captioned: 0, failed: 0 };
  run.stats = stats;
  let done = 0;
  let fatal: unknown = null;
  const failures: string[] = [];
  await pool(todo, ctx.cfg.concurrency, async (r) => {
    if (fatal) return;
    const imgs: ModelImage[] = JSON.parse(r.model_images_json);
    try {
      const b64 = imgs.length ? await modelImagesB64(ctx, imgs, run.id) : [];
      const jobs: Promise<void>[] = [];
      if (!r.has_emb) jobs.push((async () => {
        const e = await embedItem(ctx, r.text_block, b64, run.id);
        ctx.db.prepare(`INSERT INTO embeddings (item_id, model, dim, vector, input_hash, created_at) VALUES (?,?,?,?,?,?)
          ON CONFLICT(item_id) DO UPDATE SET vector=excluded.vector, input_hash=excluded.input_hash, dim=excluded.dim, created_at=excluded.created_at`)
          .run(r.id, GEMINI_MODEL, e.vector.length, toBlob(e.vector), embHash(r.text_block, imgs), nowIso());
        stats.embedded++;
      })());
      if (imgs.length && !r.caption && b64.length) jobs.push((async () => {
        const c = await lunaCaption(ctx, r.text_block, b64, run.id);
        ctx.db.prepare("UPDATE items SET caption=?, caption_model=? WHERE id=?").run(c.caption, c.model, r.id);
        stats.captioned++;
      })());
      const res = await Promise.allSettled(jobs);
      for (const x of res) if (x.status === "rejected") {
        if (stopsRun(x.reason)) { fatal = x.reason; return; }
        stats.failed++; failures.push(`${r.id}: ${(x.reason as Error).message}`);
      }
    } finally {
      done++;
      const p = seedProgress(ctx);
      ctx.settings.set("seed_setup", { embedded: p.embedded, captioned: p.captioned, done: p.done, total: p.total, images_total: p.images_total });
      run.progress(done, todo.length, `Preparing seed ${p.embedded}/${p.total} embedded · ${p.captioned}/${p.images_total} captioned`);
    }
  });
  if (fatal) return endOnProviderError(ctx, run, fatal, stats);
  const p = seedProgress(ctx);
  ctx.settings.set("seed_setup", { embedded: p.embedded, captioned: p.captioned, done: p.done, total: p.total, images_total: p.images_total });
  if (stats.captioned) ctx.settings.touch(); // captions are searchable
  return { status: stats.failed ? "partial" : "ok", stats: { ...stats, ...p }, result: failures.length ? { failures: failures.slice(0, 50) } : undefined,
    error: stats.failed ? `${stats.failed} call(s) failed; press Prepare seed again to resume` : null };
}
