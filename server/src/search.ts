/** Search by meaning (the query's Gemini embedding against each post's stored one) and the in-memory library it runs on.
 *  Ranking and word matching live in searchCore.ts, shared with the browser. */
import type { Ctx } from "./context.js";
import { libraryKey } from "./api/data.js";
import { toApiItem, type ItemRow } from "./api/serialize.js";
import { embedItem } from "./classify/gemini.js";
import { fromBlob } from "./classify/knn.js";
import { indexItems, type Doc, type Rel } from "./searchCore.js";
import { folderTagMap } from "./tags/folderTags.js";

/** gemini-embedding-2 reads a task prefix on the query side; posts were embedded without one. */
const QUERY_PREFIX = "task: search result | query: ";
const cache = new Map<string, Float32Array>();

async function queryVector(ctx: Ctx, q: string) {
  const k = q.toLowerCase().replace(/\s+/g, " ").trim();
  let v = cache.get(k);
  if (!v) {
    v = (await embedItem(ctx, QUERY_PREFIX + q, [], null)).vector;
    cache.set(k, v);
    if (cache.size > 300) cache.delete(cache.keys().next().value!);
  }
  return v;
}

export type LibItem = ReturnType<typeof toApiItem> & { id: string; url: string; [k: string]: any };
export type Library = { items: LibItem[]; docs: Doc<LibItem>[]; byId: Map<string, LibItem>; folders: Map<string, string> };
const libs = new WeakMap<Ctx, { key: string; lib: Library }>();
const vecs = new WeakMap<Ctx, { key: string; list: { id: string; v: Float32Array }[] }>();

/** Every filed post on X, newest save first, with its folder's own tag added; rebuilt only after something changed. */
export function library(ctx: Ctx): Library {
  const key = libraryKey(ctx);
  const hit = libs.get(ctx);
  if (hit?.key === key) return hit.lib;
  const own = folderTagMap(ctx);
  const rows = ctx.db.prepare("SELECT * FROM items WHERE status='active' AND state!='to_sort' ORDER BY save_seq DESC").all() as ItemRow[];
  const items = rows.map((r, i) => {
    const it = toApiItem(r, i) as LibItem, mine = r.folder_slug ? own[r.folder_slug] : undefined;
    if (mine && !it.tags.includes(mine)) it.tags = [...it.tags, mine];
    return it;
  });
  const names = ctx.db.prepare("SELECT slug, name FROM folders").all() as { slug: string; name: string }[];
  const lib: Library = { items, docs: indexItems(items, names), byId: new Map(items.map((i) => [i.id, i])), folders: new Map(names.map((f) => [f.slug, f.name])) };
  libs.set(ctx, { key, lib });
  return lib;
}

function vectors(ctx: Ctx) {
  const key = libraryKey(ctx);
  const hit = vecs.get(ctx);
  if (hit?.key === key) return hit.list;
  const list = (ctx.db.prepare("SELECT e.item_id id, e.vector FROM embeddings e JOIN items i ON i.id=e.item_id WHERE i.status!='archived'").all() as { id: string; vector: Buffer }[])
    .map((r) => ({ id: r.id, v: fromBlob(r.vector) }));
  vecs.set(ctx, { key, list });
  return list;
}

/** Below this even the best match is unrelated: off-topic queries top out at 0.48–0.53, real ones start at 0.55. */
const FLOOR = 0.54;

/** Posts close in meaning. Scores bunch together (most posts sit near the median), so the cut is relative:
 *  keep what stands above the top tenth, at most `limit`. With `only` (a folder, a tag, some dates) it's the best quarter
 *  of those posts instead: they were already picked, so order matters more than a hard cut. */
export async function relatedSearch(ctx: Ctx, q: string, limit = 40, only?: Set<string>): Promise<Rel> {
  if (!ctx.secrets.get("gemini_api_key")) return { available: false, top: 0, cut: 0, results: [] };
  const e = await queryVector(ctx, q);
  const scored: { id: string; score: number }[] = [];
  for (const { id, v } of vectors(ctx)) {
    if (only && !only.has(id)) continue;
    if (v.length !== e.length) continue;
    let s = 0; for (let i = 0; i < v.length; i++) s += v[i] * e[i];
    scored.push({ id, score: s });
  }
  if (!scored.length) return { available: true, top: 0, cut: 0, results: [] };
  scored.sort((a, b) => b.score - a.score);
  if (scored[0].score < FLOOR) return { available: true, top: scored[0].score, cut: FLOOR, results: [] };
  const top = scored[0].score, edge = scored[Math.floor(scored.length * (only ? 0.25 : 0.1))].score;
  const cut = edge + 0.25 * (top - edge);
  return { available: true, top, cut, results: scored.filter((x) => x.score >= cut).slice(0, limit).map((x) => ({ id: x.id, score: Math.round(x.score * 1000) / 1000 })) };
}
