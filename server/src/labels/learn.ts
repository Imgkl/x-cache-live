/**
 * Learn from Teach: the owner's folder picks on the fuzzy posts become rules in the filing guide, boundary by boundary.
 * One model call per boundary with new answers rewrites that boundary's rules: it gets the rules in use and returns the
 * set that replaces them, so learning again never piles up copies. Rules land in data/config/guide.md under
 * "## Learned from you" and in settings.learned_rules (shown and deletable in Settings). Unbookmarked posts teach
 * nothing here: "not worth keeping" says nothing about a folder, and the judge read such rules as "file under Misc".
 */
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "../context.js";
import type { RunHandle, JobResult } from "../jobs/runner.js";
import { responses, outputText } from "../classify/luna.js";
import { readGuide } from "../classify/judge.js";
import { stopsRun } from "../providers/http.js";
import { endOnProviderError } from "../jobs/sync.js";
import { nowIso, pool } from "../util.js";

export const LEARN_MODEL = "gpt-6-sol";
export type LearnedRule = { at: string; pair: string; rule: string; ids: string[] };
/** at: when the owner answered */
export type Lesson = { id: string; pair: string; text: string; caption: string | null; chose: string; from: string; alt: string; at: string };
/** Most rules one boundary may have. */
const MAX_RULES = 4;

const LEARNED_HEAD = "## Learned from you";

/** Every Teach answer still standing on a post the owner kept, as a lesson. */
export function lessons(ctx: Ctx): Lesson[] {
  const set = ctx.settings.get("teach_set");
  if (!set) return [];
  const answers = new Map((ctx.db.prepare("SELECT item_id, to_slug, created_at FROM label_reviews WHERE batch LIKE 'teach-%' AND undone_at IS NULL ORDER BY id").all() as { item_id: string; to_slug: string; created_at: string }[]).map((r) => [r.item_id, r]));
  const out: Lesson[] = [];
  for (const t of set.items) {
    const a = answers.get(t.id);
    if (!a) continue;
    const row = ctx.db.prepare("SELECT text_block, caption FROM items WHERE id=? AND status='active' AND unbookmark_queued_at IS NULL").get(t.id) as { text_block: string; caption: string | null } | undefined;
    if (!row) continue;
    out.push({ id: t.id, pair: t.pair, text: row.text_block.slice(0, 420), caption: row.caption, chose: a.to_slug, from: t.current, alt: t.alt, at: a.created_at });
  }
  return out;
}

function folderDesc(ctx: Ctx, slug: string) {
  const f = ctx.db.prepare("SELECT name, description, not_for FROM folders WHERE slug=?").get(slug) as { name: string; description: string; not_for: string } | undefined;
  return f ? `${f.name}: ${f.description}.${f.not_for ? ` Not for: ${f.not_for}.` : ""}` : slug;
}
const nameOf = (ctx: Ctx, slug: string) => (ctx.db.prepare("SELECT name FROM folders WHERE slug=?").get(slug) as { name: string } | undefined)?.name ?? slug;

const SCHEMA = { type: "object", additionalProperties: false, required: ["rules"], properties: { rules: { type: "array", items: { type: "object", additionalProperties: false, required: ["rule", "evidence"], properties: { rule: { type: "string" }, evidence: { type: "array", items: { type: "string" } } } } } } };

const DEV = "You maintain the owner's filing guide for their X bookmarks. The owner decided, by hand, which of two folders some posts belong in. " +
  `Write the smallest set of concrete rules (0 to ${MAX_RULES}, each under 30 words) that would let a classifier make the same decisions on similar posts. ` +
  "Your set replaces the rules in use for this boundary: keep what still holds, merge rules that say the same thing, drop what the decisions no longer support. " +
  "A rule names what in a post decides it (the subject, the kind of content, the presence of a tool, a link, code...). " +
  "The hand-written guide is newer than some decisions: leave out any decision that goes against it, never contradict it and don't repeat it. " +
  "Do not restate the folder descriptions and do not invent rules the examples don't support. " +
  "If the decisions follow no pattern, return no rules. Evidence lists the example numbers a rule is drawn from.";

export async function runLearn(ctx: Ctx, run: RunHandle): Promise<JobResult> {
  const all = lessons(ctx);
  if (!all.length) return { status: "failed", error: "No Teach answers yet" };
  const model = ctx.settings.get("learn_model") || LEARN_MODEL;
  const learnedAt = ctx.settings.get("learned_pairs") || {};
  const groups = new Map<string, Lesson[]>();
  for (const l of all) groups.set(l.pair, [...(groups.get(l.pair) ?? []), l]);
  // the same answers would only come back in other words: ask about boundaries answered since they were last learned
  const pairs = [...groups.entries()].filter(([pair, ls]) => ls.some((l) => l.at > (learnedAt[pair] ?? "")));
  const guide = readGuideParts(ctx).base;
  const learned: LearnedRule[] = [];
  let cost = 0, done = 0, fatal: unknown = null;
  const ask = async (userText: string, label: string) => {
    const r = await responses(ctx, {
      model, reasoning: { effort: "low" }, store: false, max_output_tokens: 3000,
      input: [{ role: "developer", content: [{ type: "input_text", text: DEV }] }, { role: "user", content: [{ type: "input_text", text: userText }] }],
      text: { format: { type: "json_schema", name: "guide_rules", strict: true, schema: SCHEMA } },
    }, run.id, label);
    cost += r.cost;
    return (JSON.parse(outputText(r.json)) as { rules: { rule: string; evidence: string[] }[] }).rules;
  };
  await pool(pairs, Math.min(2, ctx.cfg.concurrency), async ([pair, ls]) => {
    if (fatal) return;
    const [a, b] = pair.split("|");
    const now = (ctx.settings.get("learned_rules") || []).filter((r) => r.pair === pair);
    const at = nowIso(); // an answer given while the model writes counts as new next time
    const user = [
      `Folder A = ${folderDesc(ctx, a)}`, `Folder B = ${folderDesc(ctx, b)}`, "",
      "The owner's hand-written guide:", guide, "",
      "Rules in use for this boundary:", ...(now.length ? now.map((r) => `- ${r.rule}`) : ["(none)"]), "",
      "The owner's decisions:",
      ...ls.map((l, i) => `[${i + 1}] -> ${nameOf(ctx, l.chose)}\n${l.text}${l.caption ? `\n[Image: ${l.caption}]` : ""}\n`),
    ].join("\n");
    try {
      const rules = (await ask(user, `learn ${pair}`)).filter((r) => r.rule?.trim()).slice(0, MAX_RULES)
        .map((r) => ({ at, pair, rule: r.rule.trim(), ids: r.evidence.map((e) => ls[Number(e) - 1]?.id).filter((x): x is string => !!x) }));
      applyLearned(ctx, pair, rules, at);
      learned.push(...rules);
    } catch (e) { if (stopsRun(e)) fatal = e; else run.warnings.push(`${pair}: ${(e as Error).message}`); }
    run.progress(++done, pairs.length, `Learning ${done}/${pairs.length}`);
  });
  if (fatal) return endOnProviderError(ctx, run, fatal, { done });
  return { status: "ok", stats: { lessons: all.length, boundaries: pairs.length, rules: learned.length, total: (ctx.settings.get("learned_rules") || []).length, cost }, result: { rules: learned } };
}

/** Replace one boundary's rules and rewrite the guide's learned section. No rules back means no pattern: the ones in use stay. */
export function applyLearned(ctx: Ctx, pair: string, rules: LearnedRule[], at: string) {
  const cur = ctx.settings.get("learned_rules") || [];
  if (rules.length) {
    const first = cur.findIndex((r) => r.pair === pair);
    const rest = cur.filter((r) => r.pair !== pair);
    rest.splice(first < 0 ? rest.length : first, 0, ...rules);
    ctx.settings.set("learned_rules", rest);
    writeLearnedSection(ctx);
  }
  ctx.settings.set("learned_pairs", { ...(ctx.settings.get("learned_pairs") || {}), [pair]: at });
}

export function deleteLearned(ctx: Ctx, index: number) {
  const cur = ctx.settings.get("learned_rules") || [];
  if (index < 0 || index >= cur.length) return false;
  cur.splice(index, 1);
  ctx.settings.set("learned_rules", cur);
  writeLearnedSection(ctx);
  return true;
}

/** The guide = the hand-written part + one generated "Learned from you" section. */
export function writeLearnedSection(ctx: Ctx) {
  const rules = ctx.settings.get("learned_rules") || [];
  const base = stripLearned(readGuide(ctx));
  const lines = [base.trimEnd(), "", LEARNED_HEAD, "", "Rules written from the owner's own filing decisions. The owner can delete any of them in Settings."];
  const byPair = new Map<string, LearnedRule[]>();
  for (const r of rules) byPair.set(r.pair, [...(byPair.get(r.pair) ?? []), r]);
  for (const [pair, rs] of byPair) {
    const label = pair.split("|").map((s) => nameOf(ctx, s)).join(" or ");
    lines.push("", `### ${label}`);
    for (const r of rs) lines.push(`- ${r.rule}`);
  }
  if (!rules.length) lines.push("", "(nothing yet)");
  fs.mkdirSync(path.dirname(ctx.paths.guide), { recursive: true });
  fs.writeFileSync(ctx.paths.guide, lines.join("\n") + "\n");
}
export const stripLearned = (text: string) => { const i = text.indexOf(LEARNED_HEAD); return i >= 0 ? text.slice(0, i).trimEnd() + "\n" : text; };

/** Settings › Filing guide: the hand-written part is editable; the learned section is regenerated after it. */
export function readGuideParts(ctx: Ctx) {
  const text = readGuide(ctx);
  return { base: stripLearned(text), learned: ctx.settings.get("learned_rules") || [], full: text };
}
export function writeGuideBase(ctx: Ctx, base: string) {
  const prev = ctx.paths.guide;
  if (fs.existsSync(prev)) fs.copyFileSync(prev, path.join(path.dirname(prev), `guide.edit-${nowIso().replace(/[:.]/g, "-")}.md.bak`));
  fs.writeFileSync(prev, base.trimEnd() + "\n");
  writeLearnedSection(ctx);
  return readGuideParts(ctx);
}
