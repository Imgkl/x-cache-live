/** Media pipeline (§10.1, §10.3): display assets as v3 paths, model images as JPEG ≤2048 px q85. */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Ctx } from "../context.js";
import { call } from "../providers/http.js";
import { sha1, pool } from "../util.js";
import type { Asset } from "./normalize.js";
import type { ModelImage } from "../types.js";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";

/** Point pbs.twimg.com at PBS_BASE (mocks); everything else unchanged. */
export function remote(ctx: Ctx, url: string) {
  return url.startsWith("https://pbs.twimg.com") ? ctx.cfg.bases.pbs + url.slice("https://pbs.twimg.com".length) : url;
}

async function getBytes(ctx: Ctx, url: string, runId: number | null): Promise<Buffer | null> {
  try {
    const r = await call(ctx, { provider: "syndication", endpoint: "GET pbs media", url: remote(ctx, url), raw: true, maxAttempts: 3, runId, headers: { "User-Agent": UA } });
    return r.bytes && r.bytes.length ? r.bytes : null;
  } catch { return null; }
}

/**
 * Download display assets into <mediaRoot>/<rel without "media/">. Existing files are kept (seed media is
 * shared by URL hash). Returns the set of rel paths that failed, for scrub().
 */
export async function downloadAssets(ctx: Ctx, assets: Asset[], mediaRoot: string, runId: number | null): Promise<Set<string>> {
  const missing = new Set<string>();
  await pool(assets, 4, async (a) => {
    const out = path.join(mediaRoot, a.rel.replace(/^media\//, ""));
    const shared = path.join(ctx.paths.media, a.rel.replace(/^media\//, ""));
    if ((fs.existsSync(out) && fs.statSync(out).size > 0) || (fs.existsSync(shared) && fs.statSync(shared).size > 0)) return;
    const b = await getBytes(ctx, a.url, runId);
    if (!b) { missing.add(a.rel); return; }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, b);
  });
  return missing;
}

/** Placeholder tint: average colour of the pin image (v3 covers.py used a 1×1 resize). */
export async function tintOf(file: string): Promise<string | undefined> {
  try {
    const { channels } = await sharp(file).removeAlpha().stats();
    const hex = channels.slice(0, 3).map((c) => Math.round(c.mean).toString(16).padStart(2, "0")).join("");
    return "#" + hex;
  } catch { return undefined; }
}

/** Fetch a model image as JPEG ≤2048 px, quality 85, cached under media/model/<sha1>.jpg. */
export async function modelImageJpeg(ctx: Ctx, img: ModelImage, runId: number | null, cacheDir = path.join(ctx.paths.media, "model")): Promise<Buffer | null> {
  const file = path.join(cacheDir, sha1(img.url) + ".jpg");
  const shared = path.join(ctx.paths.media, "model", sha1(img.url) + ".jpg");
  for (const f of [file, shared]) if (fs.existsSync(f)) return fs.readFileSync(f);
  const b = await getBytes(ctx, img.url, runId);
  if (!b) return null;
  try {
    const jpg = await sharp(b).rotate().resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 85 }).toBuffer();
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(file, jpg);
    return jpg;
  } catch (e) {
    ctx.log.warn(`model image conversion failed for ${img.kind}: ${(e as Error).message}`);
    return null;
  }
}

/** Up to 6 model images for an item as base64 JPEG (§10.3). */
export async function modelImagesB64(ctx: Ctx, imgs: ModelImage[], runId: number | null, cacheDir?: string): Promise<string[]> {
  const out: string[] = [];
  for (const img of imgs.slice(0, 6)) {
    const b = await modelImageJpeg(ctx, img, runId, cacheDir);
    if (b) out.push(b.toString("base64"));
  }
  return out;
}
