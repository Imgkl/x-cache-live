/** kNN vote over the labelled set (seed items + confirmed), brute-force cosine (§11.2). */
import type { Ctx } from "../context.js";

export type KnnIndex = { ids: string[]; slugs: string[]; vecs: Float32Array[]; dim: number };
export type Neighbour = { id: string; slug: string; sim: number };
export type KnnResult = { k: number; top: string | null; share: number; margin: number; votes: Record<string, number>; vote_share: Record<string, number>; neighbours: Neighbour[] };

export function loadIndex(ctx: Ctx): KnnIndex {
  const rows = ctx.db.prepare(`SELECT i.id, i.folder_slug, e.vector, e.dim FROM items i JOIN embeddings e ON e.item_id=i.id
    WHERE (i.source='seed' OR i.state='confirmed') AND i.status IN ('active','removed_on_x') AND i.folder_slug IS NOT NULL
      AND i.folder_slug IN (SELECT slug FROM folders WHERE active=1)`).all() as { id: string; folder_slug: string; vector: Buffer; dim: number }[];
  const idx: KnnIndex = { ids: [], slugs: [], vecs: [], dim: rows[0]?.dim ?? 768 };
  for (const r of rows) {
    idx.ids.push(r.id); idx.slugs.push(r.folder_slug);
    idx.vecs.push(fromBlob(r.vector));
  }
  return idx;
}

export const toBlob = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
export const fromBlob = (b: Buffer) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

export function knn(idx: KnnIndex, q: Float32Array, k: number, exclude?: Set<string>): KnnResult {
  const scored: Neighbour[] = [];
  for (let j = 0; j < idx.ids.length; j++) {
    if (exclude?.has(idx.ids[j])) continue;
    const v = idx.vecs[j];
    if (v.length !== q.length) continue;
    let s = 0;
    for (let i = 0; i < q.length; i++) s += q[i] * v[i];
    scored.push({ id: idx.ids[j], slug: idx.slugs[j], sim: s });
  }
  scored.sort((a, b) => b.sim - a.sim);
  const neighbours = scored.slice(0, k);
  const votes: Record<string, number> = {};
  for (const n of neighbours) votes[n.slug] = (votes[n.slug] || 0) + Math.max(0, n.sim);
  const total = Object.values(votes).reduce((a, b) => a + b, 0);
  const ranked = Object.entries(votes).sort((a, b) => b[1] - a[1]);
  const vote_share: Record<string, number> = {};
  for (const [s, v] of ranked) vote_share[s] = total ? v / total : 0;
  const top = ranked[0]?.[0] ?? null;
  const share = top ? vote_share[top] : 0;
  const second = ranked[1] ? vote_share[ranked[1][0]] : 0;
  return { k, top, share, margin: share - second, votes, vote_share, neighbours: neighbours.map((n) => ({ ...n, sim: Math.round(n.sim * 1e4) / 1e4 })) };
}
