import fs from "node:fs";
import { normalize } from "../server/src/enrich/normalize.js";

type Case = { why: string; rec: any; raw: any; want: any };
/** What a post becomes when it is stored: the item, its tags, the pictures the models see and the files to download. */
export const stored = (rec: any, raw: any) => { const n = normalize(rec, raw); return { item: n.item, tags: n.tags, modelImages: n.modelImages, assets: [...n.assets.map.values()] }; };

/** tests/fixtures/golden.json: made-up posts for every kind X sends, with what they were stored as when the file was written. */
export function goldenCompare(file: string) {
  const cases: Case[] = JSON.parse(fs.readFileSync(file, "utf8"));
  const diffs: { why: string; field: string; want: unknown; got: unknown }[] = [];
  for (const c of cases) {
    const got: any = JSON.parse(JSON.stringify(stored(c.rec, c.raw)));
    for (const k of Object.keys(c.want)) if (JSON.stringify(sortKeys(c.want[k])) !== JSON.stringify(sortKeys(got[k]))) diffs.push({ why: c.why, field: k, want: c.want[k], got: got[k] });
  }
  return { total: cases.length, diffs };
}

export function sortKeys(v: any): any {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}
