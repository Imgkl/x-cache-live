/** What a new install starts with: the shipped folders and settings and no posts, or a library read from a bundle (SEED_DIR). */
import fs from "node:fs";
import path from "node:path";
import type { DB } from "./index.js";
import type { Config } from "../config.js";
import { DEFAULTS, Settings } from "../settings.js";
import { readTaxonomyYaml } from "../taxonomy.js";
import { PLAN_V4, startingTags } from "../labels/plan.js";
import { postBlock } from "../classify/textblock.js";
import { nowIso } from "../util.js";
import type { Logger } from "../log.js";

/** Copy the shipped folder list, rules and guide to data/config when they aren't there yet. */
export function ensureDataConfig(cfg: Config) {
  const dst = path.join(cfg.dataDir, "config");
  fs.mkdirSync(dst, { recursive: true });
  for (const f of ["taxonomy.yaml", "rules.yaml", "guide.md"]) {
    const to = path.join(dst, f), from = path.join(cfg.configDefaultsDir, f);
    if (!fs.existsSync(to) && fs.existsSync(from)) fs.copyFileSync(from, to);
  }
}

function copyDirMissing(src: string, dst: string): number {
  if (!fs.existsSync(src)) return 0;
  let n = 0;
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) n += copyDirMissing(s, d);
    else if (!fs.existsSync(d)) { fs.copyFileSync(s, d); n++; }
  }
  return n;
}

/** Runs at every start. Does nothing once the database has folders or posts. */
export function firstStart(db: DB, cfg: Config, log?: Logger): { imported: number } {
  const bundle = cfg.seedDir && fs.existsSync(path.join(cfg.seedDir, "bookmarks.json")) ? cfg.seedDir : null;
  if (cfg.seedDir && !bundle) log?.warn(`SEED_DIR has no bookmarks.json: ${cfg.seedDir}`);
  if (bundle) {
    const copied = copyDirMissing(path.join(bundle, "media"), path.join(cfg.dataDir, "media"));
    if (copied) log?.info(`bundle pictures copied: ${copied} files`);
  }
  const used = (db.prepare("SELECT (SELECT COUNT(*) FROM items) + (SELECT COUNT(*) FROM folders) n").get() as { n: number }).n;
  if (used) return { imported: 0 };
  return bundle ? importBundle(db, cfg, bundle, log) : startEmpty(db, cfg, log);
}

type Tax = ReturnType<typeof readTaxonomyYaml>;
const readTax = (cfg: Config) => readTaxonomyYaml(path.join(cfg.dataDir, "config", "taxonomy.yaml"));
const insertFolders = (db: DB, tax: Tax, extra: (f: Tax[number], i: number) => { design: boolean; hue: number; covers?: string[] }) => {
  const ins = db.prepare(`INSERT INTO folders (slug,name,description,typical,not_for,position,design,hue,covers_json,active,created_at,origin,tag_label)
    VALUES (?,?,?,?,?,?,?,?,?,1,?,'seed',?)`);
  const now = nowIso();
  tax.forEach((f, i) => { const x = extra(f, i); ins.run(f.slug, f.name, f.description, f.typical, f.not_for, i, x.design ? 1 : 0, x.hue, JSON.stringify(x.covers ?? []), now, f.tag); });
};

/** No posts: the shipped folders, the judge engine and its gate, and the tags that go with the folder list. */
function startEmpty(db: DB, cfg: Config, log?: Logger) {
  const tax = readTax(cfg), st = new Settings(db);
  db.transaction(() => {
    insertFolders(db, tax, (f, i) => ({ design: f.design, hue: f.hue ?? Math.round((i * 360) / tax.length) }));
    st.set("decision_engine", "v2");
    st.set("decision_author_history", false);
    st.set("thresholds", { ...DEFAULTS.thresholds, jev_min_p: 0.7, knn_min_share: 0.3, knn_k: 5 });
    st.set("unsure_mode", "file_best_guess");
    st.set("converted_tags", startingTags(PLAN_V4));
    st.set("tag_order", startingTags(PLAN_V4).map((t) => t.label));
    // steps that bring an older library up to date: there is nothing to bring
    st.set("tags_upgrade", 1);
    st.set("taxonomy_restore", { status: "skipped", at: nowIso(), reason: "new install", dismissed: true });
    st.set("setup", { folders: false, skipped: false });
    st.touch();
  })();
  log?.info(`new library: ${tax.length} folders, no posts yet`);
  return { imported: 0 };
}

function importBundle(db: DB, cfg: Config, dir: string, log?: Logger) {
  const seed = JSON.parse(fs.readFileSync(path.join(dir, "bookmarks.json"), "utf8"));
  const tax = readTax(cfg);
  const jl = new Map<string, { text?: string }>(
    fs.readFileSync(path.join(dir, "x-bookmarks-full.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.id, r]; }),
  );
  const modelImages: Record<string, unknown[]> = JSON.parse(fs.readFileSync(path.join(dir, "model-images.json"), "utf8"));
  const seedFolders = new Map<string, { design: boolean; hue: number; covers?: string[] }>(seed.folders.map((f: { slug: string }) => [f.slug, f]));
  const now = nowIso();
  const n = seed.items.length as number;
  const slugs = new Set(tax.map((f) => f.slug));
  const lost = seed.items.filter((it: { folder: string }) => !slugs.has(it.folder)).map((it: { id: string; folder: string }) => `${it.id}: ${it.folder}`);
  if (lost.length) throw new Error(`The bundle files ${lost.length} post(s) in folders that aren't in taxonomy.yaml:\n` + lost.slice(0, 20).join("\n"));

  const insI = db.prepare(`INSERT INTO items (id,source,status,state,folder_slug,save_seq,tweet_created_at,fetched_at,ingested_at,filed_at,
    data_json,text_block,model_images_json,tags_json,full_text) VALUES (?,'seed',?,'filed',?,?,?,NULL,?,?,?,?,?,?,?)`);
  db.transaction(() => {
    insertFolders(db, tax, (f) => { const sf = seedFolders.get(f.slug); return { design: !!sf?.design, hue: sf?.hue ?? 210, covers: sf?.covers }; });
    for (const it of seed.items) {
      const { folder, saved, tags, ...rest } = it;
      const longText = jl.get(it.id)?.text || null;
      const block = postBlock(rest, longText);
      const segLen = (rest.segments || []).map((s: { t: string; v: string; href?: string }) => (s.t === "url" && s.href ? s.href : s.v)).join("").trim().length;
      const full = rest.truncated && longText && longText.length > segLen ? longText : null;
      insI.run(it.id, it.status === "unavailable" ? "unavailable" : "active", folder, n - saved, it.createdAt ?? null, now, now,
        JSON.stringify(rest), block, JSON.stringify(modelImages[it.id] || []), JSON.stringify(tags || []), full);
    }
  })();
  const st = new Settings(db);
  st.set("tag_order", seed.tags);
  st.set("all_covers", seed.allCovers || []);
  st.set("snapshot_at", seed.generatedAt ?? now);
  st.touch();
  // the folder each post was imported in (Taxonomy change and folder tags use it to see what moved)
  db.prepare("UPDATE items SET orig_folder_slug=folder_slug WHERE source='seed' AND orig_folder_slug IS NULL").run();
  log?.info(`bundle imported: ${n} posts, ${tax.length} folders`);
  return { imported: n };
}
