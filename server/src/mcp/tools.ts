/**
 * Read-only retrieval over the library for agents (MCP). Nothing here writes, files, moves or calls X.
 * Search is the web app's own (search.ts + searchCore.ts): meaning first, matching words as a boost, weak matches dropped.
 */
import type { Ctx } from "../context.js";
import { library, relatedSearch, type LibItem } from "../search.js";
import { keywordSearch, rankResults, type Rel } from "../searchCore.js";
import { jpeg, picturesOf, type Picture } from "./pictures.js";
import { folderTagMap } from "../tags/folderTags.js";
import { segText } from "../classify/textblock.js";
import { ToolInputError, type Args } from "./args.js";

type Row = { id: string; source: string; folder_slug: string | null; state: string; unsure: number; tags_json: string; text_block: string; caption: string | null; full_text: string | null; data_json: string; save_seq: number; ingested_at: string; filed_at: string | null; label_source: string | null; current_decision_id: number | null };
/** What a tool returns: JSON for the text part, plus pictures (numbered in the JSON as `picture`). */
export type ToolOut = { data: Record<string, any>; pictures?: Picture[] };
type Filters = { folder?: string; tag?: string; author?: string; since?: string; until?: string };

const COLS = "id, source, folder_slug, state, unsure, tags_json, text_block, caption, full_text, data_json, save_seq, ingested_at, filed_at, label_source, current_decision_id";

function folderNames(ctx: Ctx) {
  return Object.fromEntries((ctx.db.prepare("SELECT slug, name FROM folders").all() as { slug: string; name: string }[]).map((f) => [f.slug, f.name]));
}
/** A folder by slug or by (case-insensitive) name. */
function folderSlug(ctx: Ctx, q?: string) {
  if (!q) return undefined;
  const r = ctx.db.prepare("SELECT slug FROM folders WHERE active=1 AND (slug=? OR lower(name)=lower(?))").get(q, q) as { slug: string } | undefined;
  if (r) return r.slug;
  const all = ctx.db.prepare("SELECT name FROM folders WHERE active=1 ORDER BY position").all() as { name: string }[];
  throw new ToolInputError(`Unknown folder "${q}". The folders are: ${all.map((f) => f.name).join(", ")}.`);
}
const tagsOf = (r: Row, own: Record<string, string>) => {
  const t = new Set(JSON.parse(r.tags_json) as string[]);
  if (r.folder_slug && own[r.folder_slug]) t.add(own[r.folder_slug]);
  return [...t];
};
const createdAt = (d: any) => d.createdAt ?? null;
/** When X-Cache first saw the save (X doesn't say when it was made). The imported posts all arrived on one day, which says nothing. */
const savedAt = (source: string | undefined, ingested: string | undefined) => (source === "seed" ? "unknown" : ingested ?? "unknown");

/** On every answer: how current the library is. */
export function lastSynced(ctx: Ctx) {
  const at = ctx.settings.get("last_refresh_at") ?? ctx.settings.get("snapshot_at");
  if (!at) return { last_synced: null };
  const h = Math.max(0, (Date.now() - Date.parse(at)) / 3600_000), n = h < 48 ? Math.round(h) : Math.floor(h / 24);
  return { last_synced: { at, ago: h < 1 ? "under an hour ago" : `${n} ${h < 48 ? "hour" : "day"}${n === 1 ? "" : "s"} ago` } };
}

const MAX = 50;
/** One page of a list, and where the next one starts. */
function page<T>(all: T[], a: { limit?: number; offset?: number }) {
  const limit = Math.min(a.limit ?? 10, MAX), offset = a.offset ?? 0, rows = all.slice(offset, offset + limit), next = offset + rows.length;
  const notes: string[] = [];
  if ((a.limit ?? 0) > MAX) notes.push(`limit is ${MAX} per call.`);
  if (rows.length && next < all.length) notes.push(`${all.length - next} more: call again with offset ${next}.`);
  if (!rows.length && all.length) notes.push(`offset ${offset} is past the end (${all.length} in total).`);
  return { rows, notes, head: { total: all.length, offset, count: rows.length, ...(rows.length && next < all.length ? { next_offset: next } : {}) } };
}

/** The library's posts that pass the filters, newest save first. */
function pick(ctx: Ctx, f: Filters) {
  const lib = library(ctx), slug = folderSlug(ctx, f.folder), tag = f.tag?.replace(/^#/, "").toLowerCase(), author = f.author?.replace(/^@/, "").toLowerCase();
  if (tag) {
    const all = [...new Set(lib.items.flatMap((it) => it.tags as string[]))];
    if (!all.some((t) => t.toLowerCase() === tag)) {
      const close = all.filter((t) => t.toLowerCase().includes(tag) || tag.includes(t.toLowerCase())).slice(0, 8);
      throw new ToolInputError(`Unknown tag "${f.tag}". ${close.length ? `Close ones: ${close.join(", ")}.` : "Use list_tags to see them."}`);
    }
  }
  const items = lib.items.filter((it) => {
    if (slug && it.folder !== slug) return false;
    if (tag && !it.tags.some((t: string) => t.toLowerCase() === tag)) return false;
    if (author && (it.author?.handle ?? "").toLowerCase() !== author) return false;
    const at = createdAt(it) ?? "";
    return (!f.since || at >= f.since) && (!f.until || (at && at <= f.until + "T23:59:59.999Z"));
  });
  return { lib, items, filtered: items.length < lib.items.length };
}

const clip = (s: string | null | undefined, n: number) => { const t = (s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };

function brief(it: LibItem, folders: Map<string, string>, extra: Record<string, unknown> = {}) {
  return {
    id: it.id, url: it.url, author: it.author ? `@${it.author.handle}` : null, author_name: it.author?.name ?? null,
    posted_at: createdAt(it), saved_at: savedAt(it.source, it.ingestedAt),
    folder: it.folder ? folders.get(it.folder) ?? it.folder : null, tags: it.tags,
    text: clip(it.fullText || segText(it.segments), 280),
    link: it.card ? { title: it.card.title ?? null, domain: it.card.domain ?? null } : null,
    image_description: clip(it.caption, 200) || null,
    unsure: it.unsure, ...extra,
  };
}

/** Briefs with small pictures of the first `pictures` posts that have one. */
async function withPictures(ctx: Ctx, items: LibItem[], folders: Map<string, string>, pictures = 4, extra: (it: LibItem) => Record<string, unknown> = () => ({})) {
  const want = Math.min(pictures, 10);
  const first = items.filter((it) => picturesOf(it).length).slice(0, want);
  const jpgs = new Map(await Promise.all(first.map(async (it) => [it.id, await jpeg(ctx, picturesOf(it)[0], 512)] as const)));
  const pics: Picture[] = [];
  const results = items.map((it) => {
    const data = jpgs.get(it.id), n = picturesOf(it).length;
    if (data) pics.push({ label: `Picture ${pics.length + 1}: @${it.author?.handle}, post ${it.id}`, data });
    return brief(it, folders, { ...(n ? { pictures: n } : {}), ...(data ? { picture: pics.length } : {}), ...extra(it) });
  });
  return { results, pictures: pics };
}

export async function searchBookmarks(ctx: Ctx, a: Args<"search_bookmarks">): Promise<ToolOut> {
  const mode = a.mode ?? "auto";
  const { lib, items, filtered } = pick(ctx, a);
  const ids = new Set(items.map((i) => i.id));
  const kw = mode === "semantic" ? { hits: [], near: [] } : keywordSearch(filtered ? lib.docs.filter((d) => ids.has(d.item.id)) : lib.docs, a.query);
  let rel: Rel | null = null;
  if (mode !== "keyword" && items.length) {
    try { rel = await relatedSearch(ctx, a.query, 100, filtered ? ids : undefined); }
    catch (e) { ctx.log.warn("mcp search: meaning part failed", e); }
    if (!rel?.available && mode === "semantic") throw new ToolInputError("Semantic search is unavailable right now (Gemini). Try mode=keyword.");
  }
  const ranked = rankResults(kw.hits, rel, items, kw.near), score = new Map(ranked.map((r) => [r.item.id, Math.round(r.score * 100) / 100]));
  const used = rel?.available ? (mode === "semantic" ? "semantic" : "keyword+semantic") : "keyword";
  const { rows, notes, head } = page(ranked, a);
  const { results, pictures } = await withPictures(ctx, rows.map((r) => r.item), lib.folders, a.pictures, (it) => ({ score: score.get(it.id) }));
  if (!items.length) notes.push("No posts pass those filters.");
  else if (!ranked.length) notes.push(`Nothing ${filtered ? "in those posts" : "in the library"} is close to this.`);
  if (used === "keyword" && mode === "auto" && items.length) notes.push("Matched words only: search by meaning is unavailable right now.");
  return { data: { query: a.query, mode: used, ...head, ...(notes.length ? { note: notes.join(" ") } : {}), results }, pictures };
}

/** One saved post in full, or null if it isn't in the library. */
function full(ctx: Ctx, id: string) {
  const r = ctx.db.prepare(`SELECT ${COLS}, status FROM items WHERE id=?`).get(id) as (Row & { status: string }) | undefined;
  if (!r || r.status === "archived") return null;
  const d = JSON.parse(r.data_json);
  const own = folderTagMap(ctx), names = folderNames(ctx);
  let why: string | null = null;
  if (r.label_source === "user") why = "Filed by the owner.";
  else if (r.current_decision_id) {
    const dec = ctx.db.prepare("SELECT luna_json, reasons_json FROM decisions WHERE id=?").get(r.current_decision_id) as { luna_json: string | null; reasons_json: string } | undefined;
    try { why = (dec?.luna_json ? JSON.parse(dec.luna_json).reason : null) ?? (JSON.parse(dec?.reasons_json ?? "[]") as string[]).join("; ") ?? null; } catch { why = null; }
  }
  return { d, data: {
    id: r.id, url: d.url, author: d.author ? { handle: `@${d.author.handle}`, name: d.author.name } : null,
    posted_at: createdAt(d), saved_at: savedAt(r.source, r.ingested_at),
    text: (r.full_text || segText(d.segments) || "").trim(),
    links: (d.segments ?? []).filter((s: any) => s.t === "url" && s.href).map((s: any) => s.href),
    quote: d.quote ? { author: `@${d.quote.author?.handle}`, text: segText(d.quote.segments), url: d.quote.url } : null,
    link_card: d.card ? { title: d.card.title ?? null, description: d.card.description ?? null, domain: d.card.domain ?? null, url: d.card.url ?? null } : null,
    media: (d.media ?? []).map((m: any) => ({ type: m.type, alt: m.alt ?? null, url: m.mp4 ?? m.large ?? null })),
    image_description: r.caption,
    folder: r.folder_slug ? names[r.folder_slug] ?? r.folder_slug : null, tags: tagsOf(r, own), unsure: r.unsure === 1,
    why_this_folder: why,
  } };
}

export async function getBookmark(ctx: Ctx, a: Args<"get_bookmark">): Promise<ToolOut> {
  const id = (a.id ?? a.url)!, p = full(ctx, id);
  if (!p) throw new ToolInputError(`No bookmark ${id} in the library.`);
  const pictures: Picture[] = [];
  for (const rel of picturesOf(p.d).slice(0, Math.min(a.pictures ?? 4, 10))) { const data = await jpeg(ctx, rel, 1024); if (data) pictures.push({ label: `Picture ${pictures.length + 1}`, data }); }
  return { data: { ...p.data, pictures_attached: pictures.length }, pictures };
}

export async function getBookmarks(ctx: Ctx, a: Args<"get_bookmarks">): Promise<ToolOut> {
  const ids = [...new Set(a.ids)], found = ids.map((id) => full(ctx, id)).filter((x) => x != null), have = new Set(found.map((f) => f.data.id));
  const want = Math.min(a.pictures ?? 0, 10), pictures: Picture[] = [];
  const results: Record<string, unknown>[] = [];
  for (const f of found) {
    const rel = pictures.length < want ? picturesOf(f.d)[0] : undefined, data = rel ? await jpeg(ctx, rel, 512) : null;
    if (data) pictures.push({ label: `Picture ${pictures.length + 1}: post ${f.data.id}`, data });
    results.push({ ...f.data, ...(data ? { picture: pictures.length } : {}) });
  }
  const missing = ids.filter((id) => !have.has(id));
  return { data: { count: results.length, ...(missing.length ? { not_found: missing } : {}), results }, pictures };
}

export function listFolders(ctx: Ctx): ToolOut {
  const counts = new Map((ctx.db.prepare("SELECT folder_slug s, COUNT(*) n FROM items WHERE status='active' AND state!='to_sort' GROUP BY 1").all() as { s: string; n: number }[]).map((x) => [x.s, x.n]));
  const rows = ctx.db.prepare("SELECT slug, name, description FROM folders WHERE active=1 ORDER BY position").all() as { slug: string; name: string; description: string }[];
  return { data: { folders: rows.map((f) => ({ name: f.name, slug: f.slug, count: counts.get(f.slug) ?? 0, description: f.description })) } };
}

export function listTags(ctx: Ctx): ToolOut {
  const counts = new Map<string, number>();
  for (const it of library(ctx).items) for (const x of it.tags) counts.set(x, (counts.get(x) ?? 0) + 1);
  return { data: { tags: [...counts].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count })) } };
}

export async function recentBookmarks(ctx: Ctx, a: Args<"recent_bookmarks">): Promise<ToolOut> {
  const { lib, items } = pick(ctx, a), { rows, notes, head } = page(items, a);
  const { results, pictures } = await withPictures(ctx, rows, lib.folders, a.pictures);
  if (!items.length) notes.push("No posts pass those filters.");
  return { data: { ...head, ...(notes.length ? { note: notes.join(" ") } : {}), results }, pictures };
}
