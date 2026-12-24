/** Folder-matching tags (update 3). Every topic folder has a tag with a short name ("Animation", "SwiftUI", "Flutter"…), derived
 *  from the active taxonomy so new folders get one automatically; Settings › Folders can rename or switch each off.
 *  A post's own folder implies its tag (not stored, the UI adds it for filtering); posts moved away from a folder keep the old
 *  folder's tag so "SwiftUI .glassEffect" (moved Animation → SwiftUI) still shows under Animation. */
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "../context.js";
import type { FolderRow } from "../taxonomy.js";
import type { JevTag } from "../classify/jev.js";
import { JEV_TAGS } from "../classify/jev.js";

/** Short tag names for the seed folders and the taxonomy change's folders. Others: the folder name up to " / ". */
export const DEFAULT_TAG_LABEL: Record<string, string> = {
  "flutter-dart": "Flutter", "swiftui-ios": "SwiftUI", "animations-motion": "Animation", "ui-design-inspo": "UI design",
  "fonts-type": "Fonts", "color-palettes": "Colors", "icons-assets": "Icons", "ai-agents": "AI agents", "claude-code": "Claude Code",
  "ai-image-mj": "AI image", "webgpu-shaders": "Shaders", "web-frontend": "Web frontend", "creative-coding": "Creative coding",
  "apple-hardware": "Apple", "career-growth": "Career", "media-visual": "Visual", "dev-tools-cli": "Dev tools",
  // the cross-cutting "type" folders: same names as the tags the taxonomy change creates
  "open-source": "Open source", "dev-tips": "Dev tips", "indie-tools-apps": "Indie tool",
};
/** Folders that never get a tag. */
export const NO_TAG = new Set(["misc", "other", "to-sort"]);
/** Seed tags (tags.py) that mean the same as a folder tag → that folder. Mapped to the folder tag's current name. */
export const SEED_ALIAS: Record<string, string> = {
  Animation: "animations-motion", Typography: "fonts-type", Palettes: "color-palettes", Icons: "icons-assets", Shaders: "webgpu-shaders",
  Career: "career-growth", "Terminal / CLI": "dev-tools-cli", "Open source": "open-source", "Dev tips": "dev-tips", "Indie tool": "indie-tools-apps",
};

export function deriveLabel(slug: string, name: string) {
  return DEFAULT_TAG_LABEL[slug] ?? name.split(" / ")[0].replace(/\s*·\s*/g, " ").trim().slice(0, 30);
}

type Row = Pick<FolderRow, "slug" | "name" | "description" | "typical" | "active"> & { tag_label: string | null; tag_enabled: number };
export type FolderTag = { slug: string; label: string; derived: string; enabled: boolean; custom: boolean; criteria: string; active: boolean };

function rowsOf(ctx: Ctx, activeOnly: boolean) {
  return ctx.db.prepare(`SELECT slug, name, description, typical, active, tag_label, tag_enabled FROM folders${activeOnly ? " WHERE active=1" : ""} ORDER BY position`).all() as Row[];
}
const toTag = (ctx: Ctx, r: Row): FolderTag => {
  const conv = (ctx.settings.get("converted_tags") || []).find((c) => c.from === r.slug);
  const derived = conv?.label ?? deriveLabel(r.slug, r.name);
  return { slug: r.slug, label: r.tag_label?.trim() || derived, derived, enabled: r.tag_enabled !== 0, custom: !!r.tag_label?.trim(), criteria: [r.description, r.typical ? `Typical: ${r.typical}.` : ""].filter(Boolean).join(" "), active: r.active === 1 };
};

/** Tags for the active topic folders (enabled or not), in folder order. */
export function folderTags(ctx: Ctx): FolderTag[] {
  return rowsOf(ctx, true).filter((r) => !NO_TAG.has(r.slug)).map((r) => toTag(ctx, r));
}

/** The tag that stands for a folder (active or not), or null (Misc, switched off, unknown). */
export function folderTagLabel(ctx: Ctx, slug: string | null | undefined): string | null {
  if (!slug || NO_TAG.has(slug)) return null;
  const r = ctx.db.prepare("SELECT slug, name, description, typical, active, tag_label, tag_enabled FROM folders WHERE slug=?").get(slug) as Row | undefined;
  if (!r) return null;
  const t = toTag(ctx, r);
  return t.enabled ? t.label : null;
}

/** slug → tag label for every folder with an enabled tag (active ones; used by /api/data for the implied tag). */
export function folderTagMap(ctx: Ctx): Record<string, string> {
  return Object.fromEntries(folderTags(ctx).filter((t) => t.enabled).map((t) => [t.slug, t.label]));
}

/** Jev's yes/no tag questions: one per enabled folder tag, the taxonomy change's tags, then the fixed tags that aren't
 *  already covered by a folder tag (Free resource, GitHub repo, Thread / guide, Claude, Codex / OpenAI). */
export function tagQuestions(ctx: Ctx): JevTag[] {
  const out: JevTag[] = [];
  const labels = new Set<string>();
  for (const t of folderTags(ctx)) {
    if (!t.enabled || labels.has(t.label)) continue;
    out.push([`ft_${t.slug.replace(/[^a-z0-9]+/g, "_")}`, t.label, t.criteria, "topic"]);
    labels.add(t.label);
  }
  for (const c of ctx.settings.get("converted_tags") || []) {
    const fr = ctx.db.prepare("SELECT tag_enabled, tag_label FROM folders WHERE slug=?").get(c.from) as { tag_enabled: number; tag_label: string | null } | undefined;
    if (fr && fr.tag_enabled === 0) continue;
    const label = fr?.tag_label?.trim() || c.label;
    if (labels.has(label)) continue;
    out.push([c.key, label, c.criteria]);
    labels.add(label);
  }
  const replaced = new Set((ctx.settings.get("converted_tags") || []).flatMap((c) => c.replaces ?? []));
  const covered = (label: string) => labels.has(label) || replaced.has(label) || (SEED_ALIAS[label] && folderTagLabel(ctx, SEED_ALIAS[label]) != null);
  for (const [k, l] of JEV_TAGS) if (!covered(l)) { out.push([k, l]); labels.add(l); }
  return out;
}

const readTags = (ctx: Ctx, id: string) => JSON.parse((ctx.db.prepare("SELECT tags_json FROM items WHERE id=?").get(id) as { tags_json: string } | undefined)?.tags_json ?? "[]") as string[];
const writeTags = (ctx: Ctx, id: string, tags: string[]) => ctx.db.prepare("UPDATE items SET tags_json=? WHERE id=?").run(JSON.stringify(tags), id);

/** Add a tag to a post. Returns true when it wasn't there before. */
export function addTag(ctx: Ctx, id: string, tag: string) {
  const cur = readTags(ctx, id);
  if (cur.includes(tag)) return false;
  writeTags(ctx, id, [...cur, tag]);
  return true;
}
export function removeTag(ctx: Ctx, id: string, tag: string) {
  const cur = readTags(ctx, id);
  if (cur.includes(tag)) writeTags(ctx, id, cur.filter((t) => t !== tag));
}

/** A post left folder `from`: keep the correlation by tagging it with that folder's tag. Returns the tag added (or null). */
export function addMovedTag(ctx: Ctx, id: string, from: string | null | undefined, to: string | null | undefined) {
  if (!from || from === to) return null;
  const label = folderTagLabel(ctx, from);
  return label && addTag(ctx, id, label) ? label : null;
}

/** Rename a tag on every post (folder tag renamed in Settings). */
export function renameTag(ctx: Ctx, from: string, to: string) {
  if (!from || !to || from === to) return 0;
  let n = 0;
  const rows = ctx.db.prepare("SELECT id, tags_json FROM items WHERE tags_json LIKE ?").all(`%${JSON.stringify(from).slice(1, -1)}%`) as { id: string; tags_json: string }[];
  for (const r of rows) {
    const t = JSON.parse(r.tags_json) as string[];
    if (!t.includes(from)) continue;
    writeTags(ctx, r.id, [...new Set(t.map((x) => (x === from ? to : x)))]);
    n++;
  }
  return n;
}

/** Seed tags that mean the same as a folder tag get that tag's current name (Typography → Fonts, Palettes → Colors, …).
 *  Idempotent; aliases whose folder doesn't exist yet (Terminal / CLI before Dev tools / CLI is added) wait. */
export function normalizeTags(ctx: Ctx, onTouch?: (id: string) => void) {
  const map = new Map<string, string>();
  for (const [alias, slug] of Object.entries(SEED_ALIAS)) {
    const label = folderTagLabel(ctx, slug);
    const active = (ctx.db.prepare("SELECT active FROM folders WHERE slug=?").get(slug) as { active: number } | undefined)?.active === 1;
    const conv = (ctx.settings.get("converted_tags") || []).some((c) => c.from === slug);
    if (label && label !== alias && (active || conv)) map.set(alias, label);
  }
  if (!map.size) return 0;
  let n = 0;
  for (const r of ctx.db.prepare("SELECT id, tags_json FROM items").all() as { id: string; tags_json: string }[]) {
    const t = JSON.parse(r.tags_json) as string[];
    if (!t.some((x) => map.has(x))) continue;
    onTouch?.(r.id);
    writeTags(ctx, r.id, [...new Set(t.map((x) => map.get(x) ?? x))]);
    n++;
  }
  return n;
}

/** Moves made before this update (Review labels, Taxonomy change, moving a seed post): add the old folder's tag.
 *  Sources: items whose folder differs from the folder they were imported in, and every Review labels move not undone. */
export function backfillMovedTags(ctx: Ctx) {
  let n = 0;
  // Review labels first, so Undo there also takes the tag back off
  const reviews = ctx.db.prepare("SELECT id, item_id, from_slug, to_slug FROM label_reviews WHERE undone_at IS NULL AND added_tag IS NULL AND from_slug IS NOT NULL AND to_slug IS NOT NULL AND from_slug!=to_slug ORDER BY id").all() as { id: number; item_id: string; from_slug: string; to_slug: string }[];
  for (const r of reviews) {
    const cur = (ctx.db.prepare("SELECT folder_slug FROM items WHERE id=?").get(r.item_id) as { folder_slug: string | null } | undefined)?.folder_slug;
    if (cur === undefined || cur === r.from_slug) continue; // gone, or moved back since
    const added = addMovedTag(ctx, r.item_id, r.from_slug, cur);
    if (added) { ctx.db.prepare("UPDATE label_reviews SET added_tag=? WHERE id=?").run(added, r.id); n++; }
  }
  const moved = ctx.db.prepare("SELECT id, orig_folder_slug f, folder_slug t FROM items WHERE orig_folder_slug IS NOT NULL AND (folder_slug IS NULL OR folder_slug!=orig_folder_slug)").all() as { id: string; f: string; t: string | null }[];
  for (const m of moved) if (addMovedTag(ctx, m.id, m.f, m.t)) n++;
  return n;
}

/** A fresh install of update 2 imported the seed after migration 003, leaving orig_folder_slug empty: restore it from the
 *  seed file (the folder each post was curated in), so earlier moves are seen. */
export function fillSeedOrigins(ctx: Ctx) {
  const missing = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE source='seed' AND orig_folder_slug IS NULL").get() as { n: number }).n;
  if (!missing || !ctx.cfg.seedDir) return 0;
  let seed: { items: { id: string; folder: string }[] };
  try { seed = JSON.parse(fs.readFileSync(path.join(ctx.cfg.seedDir, "bookmarks.json"), "utf8")); } catch { return 0; }
  const upd = ctx.db.prepare("UPDATE items SET orig_folder_slug=? WHERE id=? AND source='seed' AND orig_folder_slug IS NULL");
  let n = 0;
  for (const it of seed.items) n += upd.run(it.folder, it.id).changes;
  return n;
}

/** One-time upgrade steps for update 3, run at start-up (idempotent, recorded in settings). */
export function upgradeTags(ctx: Ctx) {
  const done = ctx.settings.get("tags_upgrade") || 0;
  if (done >= 1) return null;
  const r = ctx.db.transaction(() => ({ origins: fillSeedOrigins(ctx), renamed: normalizeTags(ctx), moved: backfillMovedTags(ctx) }))();
  ctx.settings.set("tags_upgrade", 1);
  if (r.renamed || r.moved) ctx.settings.touch();
  return r;
}
