/** "Other" pile → Suggest new folders (§11.8). */
import type { Ctx } from "../context.js";
import type { RunHandle, JobResult } from "./runner.js";
import { responses, outputText, LUNA } from "../classify/luna.js";
import { endOnProviderError } from "./sync.js";
import { loadTaxonomy, writeTaxonomyYaml, MAX_FOLDERS } from "../taxonomy.js";
import { nowIso, HttpError } from "../util.js";
import { fileItem } from "./items.js";

export const OTHER_PILE_MIN = 5;

/** Items in To sort whose suggestion is 'other', or where Luna or either Jev pass chose 'other'. */
export function otherPile(ctx: Ctx): string[] {
  const rows = ctx.db.prepare(`SELECT i.id, i.suggested_slug, d.luna_json, d.jev_json FROM items i LEFT JOIN decisions d ON d.id=i.current_decision_id
    WHERE i.state='to_sort' AND i.status!='archived' ORDER BY i.save_seq DESC`).all() as { id: string; suggested_slug: string | null; luna_json: string | null; jev_json: string | null }[];
  return rows.filter((r) => {
    if (r.suggested_slug === "other") return true;
    const l = r.luna_json ? JSON.parse(r.luna_json) : null;
    const j = r.jev_json ? JSON.parse(r.jev_json) : null;
    return l?.choice === "other" || j?.pass1?.choice === "other" || j?.pass2?.choice === "other";
  }).map((r) => r.id);
}

const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "folder";

export async function runSuggest(ctx: Ctx, run: RunHandle): Promise<JobResult> {
  const ids = otherPile(ctx).slice(0, 60);
  if (ids.length < OTHER_PILE_MIN) return { status: "failed", error: `The Other pile has ${ids.length} posts; at least ${OTHER_PILE_MIN} are needed` };
  const tax = loadTaxonomy(ctx.db, ctx.settings.get("taxonomy_version"));
  const existing = tax.folders.map((f) => f.name);
  const lines = ids.map((id) => {
    const r = ctx.db.prepare("SELECT text_block, caption FROM items WHERE id=?").get(id) as { text_block: string; caption: string | null };
    return `[${id}] ${r.text_block.slice(0, 300).replace(/\n/g, " ")}${r.caption ? ` (image: ${r.caption})` : ""}`;
  });
  run.progress(0, 1, `Grouping ${ids.length} posts`);
  const body = {
    model: LUNA, reasoning: { effort: "low" }, store: false, max_output_tokens: 2000,
    input: [
      { role: "developer", content: [{ type: "input_text", text:
        "You organise a user's saved X posts. These posts did not fit any existing folder. Propose at most 5 NEW folders that group them. " +
        "Each group needs at least 3 of the given posts. Names are at most 25 characters, short and in the style of the existing folder names, and must not duplicate an existing folder. " +
        "Use the post ids in square brackets for item_ids. Leave out posts that fit no group." }] },
      { role: "user", content: [{ type: "input_text", text: `Existing folders: ${existing.join(", ")}\n\nPosts:\n${lines.join("\n")}` }] },
    ],
    text: { format: { type: "json_schema", name: "folder_suggestions", strict: true, schema: {
      type: "object", additionalProperties: false, required: ["groups"],
      properties: { groups: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "slug", "description", "typical", "item_ids"],
        properties: { name: { type: "string" }, slug: { type: "string" }, description: { type: "string" }, typical: { type: "string" }, item_ids: { type: "array", items: { type: "string" } } } } } },
    } } },
  };
  let r;
  try { r = await responses(ctx, body, run.id, "suggest"); } catch (e) { return endOnProviderError(ctx, run, e, {}); }
  let groups: { name: string; slug: string; description: string; typical: string; item_ids: string[] }[] = [];
  try { groups = JSON.parse(outputText(r.json)).groups || []; } catch { return { status: "failed", error: "Luna returned malformed suggestions" }; }
  const lowerNames = new Set(existing.map((n) => n.toLowerCase()));
  const valid = new Set(ids);
  const now = nowIso();
  let n = 0;
  ctx.db.prepare("UPDATE folder_suggestions SET status='dismissed' WHERE status='pending'").run();
  for (const g of groups.slice(0, 5)) {
    const items = [...new Set(g.item_ids)].filter((x) => valid.has(x));
    const name = String(g.name || "").trim().slice(0, 25);
    if (!name || items.length < 3 || lowerNames.has(name.toLowerCase())) continue;
    ctx.db.prepare("INSERT INTO folder_suggestions (run_id, created_at, status, name, slug, description, typical, item_ids_json) VALUES (?,?,?,?,?,?,?,?)")
      .run(run.id, now, "pending", name, slugify(g.slug || name), String(g.description || "").slice(0, 300), String(g.typical || "").slice(0, 200), JSON.stringify(items));
    n++;
  }
  run.progress(1, 1, "Done");
  return { status: "ok", stats: { pile: ids.length, suggestions: n } };
}

export function listSuggestions(ctx: Ctx) {
  return (ctx.db.prepare("SELECT * FROM folder_suggestions WHERE status='pending' ORDER BY id").all() as any[]).map((s) => ({
    id: s.id, name: s.name, slug: s.slug, description: s.description, typical: s.typical, item_ids: JSON.parse(s.item_ids_json), created_at: s.created_at,
  }));
}

type NewFolder = { name: string; description: string; typical?: string; slug?: string; not_for?: string };
export function createFolder(ctx: Ctx, f: NewFolder, origin: "suggested" | "manual") {
  const slug = insertFolder(ctx, f, origin);
  bumpTaxonomy(ctx);
  return slug;
}

/** The row only: whoever calls this bumps the taxonomy when done. */
export function insertFolder(ctx: Ctx, f: NewFolder, origin: "suggested" | "manual") {
  const active = (ctx.db.prepare("SELECT COUNT(*) n FROM folders WHERE active=1").get() as { n: number }).n;
  if (active >= MAX_FOLDERS) throw new HttpError(400, "too_many_folders", `At most ${MAX_FOLDERS} folders (letters A–Y + Other)`);
  const name = f.name.trim().slice(0, 25);
  if (!name) throw new HttpError(400, "bad_name", "Folder name is required");
  if (ctx.db.prepare("SELECT 1 FROM folders WHERE lower(name)=lower(?) AND active=1").get(name)) throw new HttpError(400, "duplicate", `A folder called ${name} already exists`);
  let slug = slugify(f.slug || name);
  if (slug === "other" || slug === "to-sort") slug += "-1";
  for (let i = 2; ctx.db.prepare("SELECT 1 FROM folders WHERE slug=?").get(slug); i++) slug = `${slugify(f.slug || name)}-${i}`;
  const pos = ((ctx.db.prepare("SELECT MAX(position) m FROM folders").get() as { m: number | null }).m ?? -1) + 1;
  const designs = (ctx.db.prepare("SELECT COUNT(*) n FROM folders").get() as { n: number }).n;
  const hue = (designs * 47) % 360;
  ctx.db.prepare("INSERT INTO folders (slug, name, description, typical, not_for, position, design, hue, covers_json, active, created_at, origin) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)")
    .run(slug, name, f.description.trim(), (f.typical || "").trim(), (f.not_for || "").trim(), pos, 0, hue, "[]", nowIso(), origin);
  return slug;
}

export function bumpTaxonomy(ctx: Ctx) {
  const v = ctx.settings.get("taxonomy_version") + 1;
  ctx.settings.set("taxonomy_version", v);
  writeTaxonomyYaml(ctx.db, ctx.paths.taxonomy, v);
  ctx.settings.touch();
}

export function approveSuggestion(ctx: Ctx, id: number, edit?: { name?: string; description?: string; typical?: string }) {
  const s = ctx.db.prepare("SELECT * FROM folder_suggestions WHERE id=? AND status='pending'").get(id) as any;
  if (!s) throw new HttpError(404, "not_found", "Suggestion not found");
  const slug = createFolder(ctx, { name: edit?.name ?? s.name, description: edit?.description ?? s.description, typical: edit?.typical ?? s.typical, slug: edit?.name ? undefined : s.slug }, "suggested");
  const items = JSON.parse(s.item_ids_json) as string[];
  const filed = [];
  for (const it of items) if (ctx.db.prepare("SELECT 1 FROM items WHERE id=? AND status!='archived'").get(it)) filed.push(fileItem(ctx, it, slug));
  // first filed items become the cover
  const covers = filed.map((i: any) => i?.media?.find((m: any) => m.src)?.src).filter(Boolean).slice(0, 3);
  ctx.db.prepare("UPDATE folders SET covers_json=? WHERE slug=?").run(JSON.stringify(covers), slug);
  ctx.db.prepare("UPDATE folder_suggestions SET status='approved' WHERE id=?").run(id);
  ctx.settings.touch();
  return { slug, filed: filed.length };
}

export function dismissSuggestion(ctx: Ctx, id: number) {
  const r = ctx.db.prepare("UPDATE folder_suggestions SET status='dismissed' WHERE id=? AND status='pending'").run(id);
  if (!r.changes) throw new HttpError(404, "not_found", "Suggestion not found");
}
