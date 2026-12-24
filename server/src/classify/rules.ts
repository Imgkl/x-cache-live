import fs from "node:fs";
import YAML from "yaml";
import type { StoredItem } from "../types.js";

export type Rule = { id: string; when: { author?: string; domain?: string; keyword?: string }; folder: string; enabled?: boolean; note?: string; suggested?: boolean };
export type RulesDoc = { version: number; rules: Rule[] };

export const HEADER = `# rules.yaml: first match wins (top to bottom). Matching is case-insensitive.
# when.author  = X handle without @          (exact)
# when.domain  = host of the link card or any expanded URL (suffix match: "pub.dev" matches "www.pub.dev")
# when.keyword = substring of the post text block, or /regex/flags
# enabled: false keeps a rule listed but inactive (toggle it in Settings › Rules).
`;

export function readRules(file: string): RulesDoc {
  try {
    const doc = YAML.parse(fs.readFileSync(file, "utf8")) || {};
    return { version: doc.version || 1, rules: Array.isArray(doc.rules) ? doc.rules : [] };
  } catch { return { version: 1, rules: [] }; }
}

export function writeRules(file: string, doc: RulesDoc) {
  const body = YAML.stringify({ version: doc.version, rules: doc.rules }, { lineWidth: 0 });
  fs.writeFileSync(file, HEADER + body);
}

function hosts(it: StoredItem): string[] {
  const out: string[] = [];
  const add = (u?: string | null) => { if (!u) return; try { out.push(new URL(u).hostname.toLowerCase()); } catch { /* ignore */ } };
  add(it.card?.href);
  if (it.card?.domain) out.push(it.card.domain.toLowerCase().replace(/^https?:\/\//, "").split("/")[0]);
  for (const s of it.segments || []) if (s.t === "url") add(s.href);
  return out;
}

function keywordMatch(kw: string, block: string): boolean {
  const m = /^\/(.*)\/([a-z]*)$/s.exec(kw);
  if (m) { try { return new RegExp(m[1], m[2].includes("i") ? m[2] : m[2] + "i").test(block); } catch { return false; } }
  return block.toLowerCase().includes(kw.toLowerCase());
}

/** Layer 0 (§11.1): first enabled rule that matches wins. */
export function matchRule(rules: Rule[], it: StoredItem, textBlock: string, activeSlugs: Set<string>): Rule | null {
  for (const r of rules) {
    if (r.enabled === false) continue;
    if (!activeSlugs.has(r.folder)) continue;
    const w = r.when || {};
    if (!w.author && !w.domain && !w.keyword) continue;
    if (w.author && (it.author?.handle || "").toLowerCase() !== w.author.replace(/^@/, "").toLowerCase()) continue;
    if (w.domain) {
      const d = w.domain.toLowerCase().replace(/^www\./, "");
      if (!hosts(it).some((h) => h === d || h.endsWith("." + d))) continue;
    }
    if (w.keyword && !keywordMatch(w.keyword, textBlock)) continue;
    return r;
  }
  return null;
}
