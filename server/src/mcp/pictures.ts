/** Pictures for agents: a post's stored images as small JPEGs, which every MCP client and model can read. */
import path from "node:path";
import sharp from "sharp";
import type { Ctx } from "../context.js";

export type Picture = { label: string; data: string };

/** A post's stored pictures (its own media, link card, article cover, quoted post), as /media paths. */
export function picturesOf(d: any): string[] {
  const own = (d.media ?? []).map((m: any) => m.src), quoted = (d.quote?.media ?? []).map((m: any) => m.src);
  return [...new Set([...own, d.card?.image, d.article?.cover, ...quoted].filter((s): s is string => typeof s === "string" && s.startsWith("media/")))];
}

const cache = new Map<string, string>();

/** One stored picture as base64 JPEG no larger than `px` on its long side; null if the file is missing or unreadable. */
export async function jpeg(ctx: Ctx, rel: string, px: number): Promise<string | null> {
  const key = `${px}|${rel}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const file = path.resolve(ctx.paths.media, rel.slice("media/".length));
  if (!file.startsWith(path.resolve(ctx.paths.media) + path.sep)) return null;
  try {
    const b = (await sharp(file).rotate().resize({ width: px, height: px, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 72 }).toBuffer()).toString("base64");
    cache.set(key, b);
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
    return b;
  } catch { return null; }
}
