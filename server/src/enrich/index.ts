/** Enrich one X bookmark: X's answer → v3 Item, display media, tint, text block (§10). */
import path from "node:path";
import type { Ctx } from "../context.js";
import type { XPost } from "../x/client.js";
import { normalize, scrub } from "./normalize.js";
import { downloadAssets, tintOf } from "./media.js";
import { postBlock, segText } from "../classify/textblock.js";
import type { ModelImage, StoredItem } from "../types.js";
import fs from "node:fs";

export type Enriched = { item: StoredItem; tags: string[]; modelImages: ModelImage[]; textBlock: string; fullText: string | null };

/** `raw` is the post from fromXApi(), or null when X left out its details: it is kept as text, and Refresh or Fetch all tries again. */
export async function enrichPost(ctx: Ctx, post: XPost, raw: unknown, mediaRoot: string, runId: number | null): Promise<Enriched> {
  raw ??= { __typename: "Unavailable", tombstone: { text: { text: "X didn’t send this post’s details. Refresh or Fetch all tries again" } } };
  const noteText = post.note_tweet?.text || null;
  const n = normalize({ id: post.id, text: noteText || post.text || "", date: post.created_at ?? null }, raw);
  const missing = await downloadAssets(ctx, [...n.assets.map.values()], mediaRoot, runId);
  scrub(n.item, missing);
  // placeholder tint from the pin image (v3 covers.py did this for the seed)
  const vis = n.item.status === "ok"
    ? (n.item.media.find((m) => m.src)?.src || n.item.article?.cover || n.item.card?.image || n.item.quote?.media.find((m) => m.src)?.src)
    : null;
  if (vis) {
    const rel = vis.replace(/^media\//, "");
    const f = [path.join(mediaRoot, rel), path.join(ctx.paths.media, rel)].find((p) => fs.existsSync(p));
    if (f) { const t = await tintOf(f); if (t) n.item.tint = t; }
  }
  const textBlock = postBlock(n.item, noteText);
  const fullText = noteText && noteText.length > segText(n.item.segments).length ? noteText : null;
  return { item: n.item, tags: n.tags, modelImages: n.modelImages, textBlock, fullText };
}
