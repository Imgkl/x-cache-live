/** Re-tag library (update 3): ask Jev only the yes/no tag questions for every saved post and add the tags it says yes to.
 *  Never changes folders. Answers are stored per post with the question-set signature, so a stopped run resumes where it
 *  left off and a dry run ("Preview") can be applied afterwards without paying again. */
import crypto from "node:crypto";
import type { Ctx } from "../context.js";
import type { RunHandle, JobResult } from "../jobs/runner.js";
import { call, ProviderError, stopsRun } from "../providers/http.js";
import { typesafeCost, PRICES } from "../classify/cost.js";
import { JEV_MODEL, TAG_MIN, estimateJevTokens, tagInstructions, type JevTag } from "../classify/jev.js";
import { endOnProviderError } from "../jobs/sync.js";
import { nowIso, pool } from "../util.js";
import { folderTagMap, tagQuestions } from "./folderTags.js";

export function tagsOnlyRequest(tags: JevTag[], block: string, cap: string | null) {
  const questions: Record<string, unknown> = {};
  for (const [k, label, criteria, kind] of tags) questions[k] = { type: "noul", instructions: tagInstructions(label, criteria, kind) };
  const state: Record<string, string> = { post: block };
  if (cap) state.image_description = cap; // Luna's caption: what the picture shows
  return { state, model: JEV_MODEL, questions };
}

export const retagSig = (tags: JevTag[]) => crypto.createHash("sha1").update(JSON.stringify([JEV_MODEL, tags])).digest("hex").slice(0, 16);

type Pending = { id: string; text_block: string; caption: string | null };
const allItems = (ctx: Ctx) => ctx.db.prepare("SELECT id, text_block, caption FROM items WHERE status!='archived' ORDER BY save_seq DESC").all() as Pending[];

function pendingItems(ctx: Ctx, sig: string) {
  const have = new Set((ctx.db.prepare("SELECT item_id FROM retag_answers WHERE sig=?").all(sig) as { item_id: string }[]).map((r) => r.item_id));
  const all = allItems(ctx);
  return { all, pending: all.filter((i) => !have.has(i.id)) };
}

/** What a run would cost, before you start it. */
export function retagEstimate(ctx: Ctx) {
  const tags = tagQuestions(ctx);
  const sig = retagSig(tags);
  const { all, pending } = pendingItems(ctx, sig);
  const sample = pending.length ? pending : all;
  const tok = sample.length ? Math.round(sample.reduce((n, i) => n + estimateJevTokens(tagsOnlyRequest(tags, i.text_block, i.caption)), 0) / sample.length) : 0;
  const usd = pending.length * tok * PRICES.typesafe.in;
  return {
    posts: all.length, answered: all.length - pending.length, to_ask: pending.length, questions: tags.length, tags: tags.map((t) => t[1]),
    tokens_per_post: tok, estimate_usd: Math.round(usd * 1e4) / 1e4, preview: retagPreview(ctx),
  };
}

/** Tags the stored answers would add (no calls). Never counts a post's own folder tag or tags it already has. */
export function retagPreview(ctx: Ctx) {
  const tags = tagQuestions(ctx);
  const sig = retagSig(tags);
  const min = ctx.settings.get("tag_min_p") ?? TAG_MIN;
  const own = folderTagMap(ctx);
  const rows = ctx.db.prepare("SELECT a.item_id, a.answers_json, i.tags_json, i.folder_slug, i.state FROM retag_answers a JOIN items i ON i.id=a.item_id WHERE a.sig=? AND i.status!='archived'").all(sig) as
    { item_id: string; answers_json: string; tags_json: string; folder_slug: string | null; state: string }[];
  const byTag: Record<string, number> = {};
  const adds = new Map<string, string[]>();
  for (const r of rows) {
    const ans = JSON.parse(r.answers_json) as Record<string, number>;
    const cur = new Set(JSON.parse(r.tags_json) as string[]);
    const mine = r.state !== "to_sort" && r.folder_slug ? own[r.folder_slug] : undefined;
    const add = tags.filter(([k, label]) => (ans[k] ?? 0) >= min && !cur.has(label) && label !== mine).map((t) => t[1]);
    if (add.length) { adds.set(r.item_id, add); for (const t of add) byTag[t] = (byTag[t] ?? 0) + 1; }
  }
  return { answered: rows.length, posts_affected: adds.size, tags_to_add: [...adds.values()].reduce((n, a) => n + a.length, 0), by_tag: byTag, adds };
}

/** Write the previewed tags. Only tags_json changes. */
export function applyRetag(ctx: Ctx) {
  const p = retagPreview(ctx);
  ctx.db.transaction(() => {
    for (const [id, add] of p.adds) {
      const cur = JSON.parse((ctx.db.prepare("SELECT tags_json FROM items WHERE id=?").get(id) as { tags_json: string }).tags_json) as string[];
      ctx.db.prepare("UPDATE items SET tags_json=? WHERE id=?").run(JSON.stringify([...new Set([...cur, ...add])]), id);
    }
  })();
  if (p.adds.size) ctx.settings.touch();
  return { posts_affected: p.posts_affected, tags_added: p.tags_to_add, by_tag: p.by_tag };
}

export async function runRetag(ctx: Ctx, run: RunHandle, opts: { apply: boolean }): Promise<JobResult> {
  const key = ctx.secrets.get("typesafe_api_key");
  if (!key) return { status: "failed", error: "TypeSafe key missing (add it in Settings)" };
  const tags = tagQuestions(ctx);
  const sig = retagSig(tags);
  const { all, pending } = pendingItems(ctx, sig);
  let done = 0, errors = 0, tokens = 0, fatal: unknown = null;
  run.stats = { posts: all.length, reused: all.length - pending.length, asked: 0 };
  const save = ctx.db.prepare("INSERT INTO retag_answers (item_id, sig, answers_json, run_id, at) VALUES (?,?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET sig=excluded.sig, answers_json=excluded.answers_json, run_id=excluded.run_id, at=excluded.at");
  run.progress(0, pending.length, pending.length ? `Re-tagging 0/${pending.length}` : "Nothing new to ask");
  await pool(pending, ctx.cfg.concurrency, async (it) => {
    if (fatal) return;
    try {
      const r = await call(ctx, {
        provider: "typesafe", endpoint: "POST /v1/systemone", runId: run.id, method: "POST",
        url: `${ctx.cfg.bases.typesafe}/v1/systemone`,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(tagsOnlyRequest(tags, it.text_block, it.caption)),
        meter: (j) => ({ units: { model: j?.model, input_tokens: j?.usage?.input_tokens ?? 0 }, cost: typesafeCost(j?.usage?.input_tokens ?? 0) }),
      });
      const a = r.json?.answers || {};
      const ans: Record<string, number> = {};
      for (const [k] of tags) { const v = Number(a[k]?.noul); if (Number.isFinite(v)) ans[k] = Math.round(v * 1000) / 1000; }
      if (!Object.keys(ans).length) throw new ProviderError("typesafe", r.status, "bad", "TypeSafe returned no tag answers");
      tokens += r.json?.usage?.input_tokens ?? 0;
      save.run(it.id, sig, JSON.stringify(ans), run.id, nowIso()); // stored at once: a stopped run resumes here
    } catch (e) {
      if (stopsRun(e)) fatal = e;
      errors++;
    }
    done++;
    run.progress(done, pending.length, `Re-tagging ${done}/${pending.length}`);
  });
  const asked = done - errors;
  if (fatal) return endOnProviderError(ctx, run, fatal, { posts: all.length, asked, errors });
  const prev = retagPreview(ctx);
  const applied = opts.apply ? applyRetag(ctx) : null;
  if (applied?.posts_affected) ctx.bus.emit("data.changed", { reason: "retag" });
  const stats = {
    posts: all.length, asked, reused: all.length - pending.length, errors, avg_input_tokens: asked ? Math.round(tokens / asked) : null,
    posts_affected: prev.posts_affected, tags_to_add: prev.tags_to_add, by_tag: prev.by_tag, applied: !!applied, dry: !opts.apply,
  };
  return { status: errors ? "partial" : "ok", stats, ...(errors ? { error: `${errors} post(s) failed; run again to finish them (answers so far are kept)` } : {}) };
}
