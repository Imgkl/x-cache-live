/** GET /api/data: the v3 `Data` shape built from SQLite (§5.1). */
import type { Ctx } from "../context.js";
import { libraryWrites } from "../db/index.js";
import { toApiItem, type ItemRow, type DecisionRow } from "./serialize.js";
import type { FolderRow } from "../taxonomy.js";
import { folderTagMap, folderTags } from "../tags/folderTags.js";

export const TAG_MIN_COUNT = 3;

/** Changes on every server start, so a deploy that changes how data is built is never answered with a stale 304. */
const BOOT = Date.now().toString(36);

/** Stands for the library as it is now: any write to its tables changes it, and so does touch() for the settings it uses. */
export const libraryKey = (ctx: Ctx) => `${ctx.settings.get("data_rev")}.${libraryWrites(ctx.db)}`;

export function etag(ctx: Ctx) {
  return `W/"b${BOOT}-r${libraryKey(ctx)}-h${Math.floor(Date.now() / 3600_000)}"`;
}

/** The first usable picture of an item for a cover tile. */
export function coverOf(d: any): string | null {
  return d.media?.find((m: { src?: string }) => m.src)?.src ?? d.card?.image ?? d.article?.cover ?? d.quote?.media?.find((m: { src?: string }) => m.src)?.src ?? null;
}

/** Folder covers are the newest three pictures in each folder (by save order); "all" is the newest three overall. */
export function liveCovers(ctx: Ctx, rows: FolderRow[]): Map<string, string[]> {
  const items = ctx.db.prepare("SELECT folder_slug, data_json FROM items WHERE status!='archived' AND state!='to_sort' AND folder_slug IS NOT NULL ORDER BY save_seq DESC").all() as { folder_slug: string; data_json: string }[];
  const fresh = new Map<string, string[]>();
  for (const it of items) {
    const list = fresh.get(it.folder_slug) ?? [];
    if (list.length < 3) { const c = coverOf(JSON.parse(it.data_json)); if (c && !list.includes(c)) list.push(c); }
    fresh.set(it.folder_slug, list);
  }
  return new Map(rows.map((r) => [r.slug, fresh.get(r.slug) ?? []]));
}

/** The newest three pictures across the whole library, for the "All" tile. */
export function allCovers(ctx: Ctx): string[] {
  const out: string[] = [];
  for (const it of ctx.db.prepare("SELECT data_json FROM items WHERE status!='archived' ORDER BY save_seq DESC").iterate() as Iterable<{ data_json: string }>) {
    const c = coverOf(JSON.parse(it.data_json));
    if (c && !out.includes(c)) out.push(c);
    if (out.length >= 3) break;
  }
  return out;
}

export function folderList(ctx: Ctx) {
  const rows = ctx.db.prepare("SELECT * FROM folders WHERE active=1").all() as FolderRow[];
  const covers = liveCovers(ctx, rows);
  const counts = new Map((ctx.db.prepare("SELECT folder_slug s, COUNT(*) n FROM items WHERE status!='archived' AND state!='to_sort' AND folder_slug IS NOT NULL GROUP BY folder_slug").all() as { s: string; n: number }[]).map((r) => [r.s, r.n]));
  const tags = new Map(folderTags(ctx).map((t) => [t.slug, t]));
  return rows
    .map((r) => ({ tag_info: tags.get(r.slug) ? { label: tags.get(r.slug)!.label, derived: tags.get(r.slug)!.derived, enabled: tags.get(r.slug)!.enabled, custom: tags.get(r.slug)!.custom } : null, slug: r.slug, name: r.name, description: r.description, count: counts.get(r.slug) ?? 0, design: !!r.design, hue: r.hue, covers: covers.get(r.slug) ?? [], _pos: r.position, typical: r.typical, origin: r.origin, not_for: r.not_for ?? "" }))
    .sort((a, b) => (a.slug === "misc" ? 1 : 0) - (b.slug === "misc" ? 1 : 0) || b.count - a.count || a._pos - b._pos);
}

/** Folders as the web app shows them, plus the "All" tile's covers. */
export function folderTiles(ctx: Ctx) {
  return { folders: folderList(ctx).map(({ _pos, typical, origin, not_for, tag_info, ...f }) => ({ ...f, tag: tag_info?.enabled ? tag_info.label : null })), allCovers: allCovers(ctx) };
}

const built = new WeakMap<Ctx, { tag: string; json: string }>();
/** The library as JSON, built once per change. */
export function dataJson(ctx: Ctx, tag: string) {
  const hit = built.get(ctx);
  if (hit?.tag === tag) return hit.json;
  const json = JSON.stringify(buildData(ctx));
  built.set(ctx, { tag, json });
  return json;
}

export function buildData(ctx: Ctx) {
  const rows = ctx.db.prepare("SELECT * FROM items WHERE status!='archived' ORDER BY save_seq DESC").all() as ItemRow[];
  const decIds = rows.map((r) => r.current_decision_id).filter((x): x is number => x != null);
  const decs = new Map<number, DecisionRow>();
  if (decIds.length) {
    const st = ctx.db.prepare("SELECT id, outcome, confidence, final_slug, reasons_json FROM decisions WHERE id=?");
    for (const id of decIds) decs.set(id, st.get(id) as DecisionRow);
  }
  // tag vocabulary: seed order first, then new tags by count; only tags used ≥ 3 times. A post's folder implies that
  // folder's tag (counted here, added for filtering by the web app), so "Animation" = the folder + posts tagged Animation.
  const own = folderTagMap(ctx);
  const ownTags = new Set(Object.values(own));
  const counts = new Map<string, number>();
  for (const r of rows) {
    const eff = new Set(JSON.parse(r.tags_json) as string[]);
    const mine = r.state !== "to_sort" && r.folder_slug ? own[r.folder_slug] : undefined;
    if (mine) eff.add(mine);
    for (const t of eff) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const order = ctx.settings.get("tag_order");
  const pos = new Map(order.map((t, i) => [t, i]));
  // tags made from former folders (taxonomy change) lead the chip row
  const featured = (ctx.settings.get("converted_tags") || []).map((t) => t.label);
  const fpos = new Map(featured.map((t, i) => [t, i]));
  const tags = [...counts.entries()].filter(([t, n]) => n >= TAG_MIN_COUNT || ((fpos.has(t) || ownTags.has(t)) && n > 0))
    .sort((a, b) => (fpos.get(a[0]) ?? 1e9) - (fpos.get(b[0]) ?? 1e9) || b[1] - a[1] || (pos.get(a[0]) ?? 1e9) - (pos.get(b[0]) ?? 1e9) || a[0].localeCompare(b[0])).map(([t]) => t);
  const keep = new Set(tags);
  const items = rows.map((r, i) => toApiItem(r, i, r.current_decision_id ? decs.get(r.current_decision_id) : undefined, keep));
  const { folders, allCovers } = folderTiles(ctx);
  return {
    generatedAt: new Date().toISOString(),
    folders, items,
    allCovers,
    tags,
    tagCounts: Object.fromEntries(tags.map((t) => [t, counts.get(t)!])),
    featuredTags: featured.filter((t) => counts.has(t)),
  };
}
