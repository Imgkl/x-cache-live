import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import type { DB } from "./db/index.js";

export type FolderRow = {
  slug: string; name: string; description: string; typical: string; position: number; design: number; hue: number;
  covers_json: string; active: number; created_at: string; origin: string; not_for?: string;
};
export type TaxFolder = { slug: string; name: string; description: string; typical: string; letter: string; not_for?: string };
export type Taxonomy = { version: number; folders: TaxFolder[]; other: { slug: "other"; letter: string; description: string }; letterOf: Record<string, string>; slugOf: Record<string, string> };

export const OTHER_DESC = "none of the folders above fits well";
export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const MAX_FOLDERS = 25;

/** Active folders in position order get A, B, C…; Other gets the next letter (§11.4). */
export function loadTaxonomy(db: DB, version: number): Taxonomy {
  const rows = db.prepare("SELECT * FROM folders WHERE active=1 ORDER BY position").all() as FolderRow[];
  return buildTaxonomy(version, rows.slice(0, MAX_FOLDERS).map((r) => ({ slug: r.slug, name: r.name, description: r.description, typical: r.typical, not_for: r.not_for ?? "" })));
}

/** Letters for an ordered folder list (also used to preview a taxonomy change without writing it). */
export function buildTaxonomy(version: number, list: { slug: string; name: string; description: string; typical: string; not_for?: string }[]): Taxonomy {
  const folders = list.slice(0, MAX_FOLDERS).map((r, i) => ({ slug: r.slug, name: r.name, description: r.description, typical: r.typical, not_for: r.not_for ?? "", letter: LETTERS[i] }));
  const other = { slug: "other" as const, letter: LETTERS[folders.length], description: OTHER_DESC };
  const letterOf: Record<string, string> = { other: other.letter };
  const slugOf: Record<string, string> = { [other.letter]: "other" };
  for (const f of folders) { letterOf[f.slug] = f.letter; slugOf[f.letter] = f.slug; }
  return { version, folders, other, letterOf, slugOf };
}

export function readTaxonomyYaml(file: string): { slug: string; name: string; description: string; typical: string; not_for: string; hue: number | null; design: boolean; tag: string | null }[] {
  const doc = YAML.parse(fs.readFileSync(file, "utf8"));
  return (doc.folders || []).map((f: Record<string, any>) => ({ slug: f.slug, name: f.name, description: f.description, typical: f.typical || "", not_for: f.not_for || "", hue: f.hue ?? null, design: !!f.design, tag: f.tag ?? null }));
}

export function writeTaxonomyYaml(db: DB, file: string, version: number) {
  const t = loadTaxonomy(db, version);
  const lines = [
    "# taxonomy.yaml: the folder list every classifier layer uses (order = letter order; \"other\" comes last).",
    "# Edit descriptions from Settings > Folders; the app rewrites this file and bumps taxonomy_version.",
    "# Previous versions are kept next to this file as taxonomy.v<N>-<time>.yaml.bak when a taxonomy change is applied.",
    `version: ${version}`,
    "folders:",
  ];
  for (const f of t.folders) {
    lines.push(`  - slug: ${f.slug}`, `    name: ${JSON.stringify(f.name)}`, `    letter: ${f.letter}`,
      `    description: ${JSON.stringify(f.description)}`, ...(f.not_for ? [`    not_for: ${JSON.stringify(f.not_for)}`] : []), `    typical: ${JSON.stringify(f.typical)}`);
  }
  lines.push("other:", `  letter: ${t.other.letter}`, `  description: ${JSON.stringify(OTHER_DESC)}`, "");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join("\n"));
}
