/** Refresh (§9.2), Fetch all (§9.3) and Dry run (§9.4). */
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "../context.js";
import type { RunHandle, JobResult } from "./runner.js";
import { getBookmarksPage, type XPost } from "../x/client.js";
import { readFull, type ReadPage } from "../x/readFull.js";
import { enrichPost, type Enriched } from "../enrich/index.js";
import { classify, classifyContext, saveDecision, type DecisionRecord } from "../classify/pipeline.js";
import { ProviderError } from "../providers/http.js";
import { setKeyStatus } from "../x/oauth.js";
import { itemById } from "../api/serialize.js";
import { nowIso } from "../util.js";

export const REFRESH_PAGE = 10;
export const REFRESH_MAX_PAGES = 80;
export const FETCH_ALL_PAGE = 100;
export const X_WINDOW = 800;
/** New posts prepared at the same time (each waits mostly on the models). They are saved one by one, in order. */
export const AT_ONCE = 3;

type Mode = "refresh" | "fetch_all";

/** Posts in the library. Archived / removed-on-X posts are not "known": seeing one on X again means it was re-bookmarked. */
function knownIds(ctx: Ctx): Set<string> {
  return new Set((ctx.db.prepare("SELECT id FROM items WHERE status IN ('active','unavailable')").all() as { id: string }[]).map((r) => r.id));
}
function goneIds(ctx: Ctx): Set<string> {
  return new Set((ctx.db.prepare("SELECT id FROM items WHERE status IN ('archived','removed_on_x')").all() as { id: string }[]).map((r) => r.id));
}

/** Synced posts stored without their details (the ones that say "Post unavailable"): fetched and sorted again when X lists them. */
function brokenIds(ctx: Ctx): Set<string> {
  return new Set((ctx.db.prepare("SELECT id FROM items WHERE source='sync' AND status IN ('active','unavailable') AND json_extract(data_json,'$.status')='unavailable'").all() as { id: string }[]).map((r) => r.id));
}

/** A re-bookmarked post comes back with its old folder and decision (no AI cost), at the given position, marked New. */
function revive(ctx: Ctx, id: string, seq: number | null) {
  const now = nowIso();
  if (seq != null) ctx.db.prepare("UPDATE items SET save_seq=? WHERE id=?").run(seq, id);
  ctx.db.prepare("UPDATE items SET status='active', archived_at=NULL, removed_detected_at=NULL, unbookmark_queued_at=NULL, x_seen_at=?, ingested_at=?, is_new=1 WHERE id=?").run(now, now, id);
  ctx.settings.touch();
  ctx.bus.emit("item.added", { item: itemById(ctx, id) });
}

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: process.env.TZ || "Asia/Kolkata" });

/** Shared handler for provider failures that end a run: X 429 → partial with resume time; 401 → key failed; 402 → out of credit. */
export function endOnProviderError(ctx: Ctx, run: RunHandle, e: unknown, partialStats: Record<string, unknown>): JobResult {
  if (e instanceof ProviderError) {
    if (e.provider === "x" && e.kind === "rate") {
      const until = e.resetAt ?? new Date(Date.now() + 15 * 60 * 1000).toISOString();
      ctx.settings.set("rate_limited_until", until);
      return { status: "partial", stats: { ...partialStats, rate_limited_until: until }, error: `X rate limit, resumes at ${hhmm(until)}` };
    }
    if (e.kind === "credit") return { status: "failed", stats: partialStats, error: e.message };
    if (e.kind === "auth") {
      const k = e.provider === "x" ? "x" : e.provider === "openai" ? "openai" : e.provider === "gemini" ? "gemini" : e.provider === "typesafe" ? "typesafe" : null;
      if (k) setKeyStatus(ctx, k, false, e.status ? `${e.message}` : e.message);
      return { status: "failed", stats: partialStats, error: e.message };
    }
  }
  throw e;
}

/** `limit` (fetch all only): stop after the newest N bookmarks. The first-time setup starts small and brings in the rest later. */
export async function runSync(ctx: Ctx, run: RunHandle, mode: Mode, dry: boolean, limit?: number): Promise<JobResult> {
  const known = knownIds(ctx);
  const gone = goneIds(ctx);
  const broken = dry ? new Set<string>() : brokenIds(ctx);
  const stats: Record<string, unknown> = { mode, pages: 0, x_resources: 0, new: 0, restored: 0, repaired: 0, auto_filed: 0, rule_filed: 0, unsure: 0, to_sort: 0, errors: 0, removed_flagged: 0 };
  run.stats = stats;
  // ---- 1. read X pages (nothing is written until every page we need has been read)
  const seen: XPost[] = [];
  const newPosts: XPost[] = [];
  const pages: ReadPage[] = [];
  let full: Awaited<ReturnType<typeof readFull>>;
  const returned: string[] = []; // re-bookmarked posts, X order (newest first)
  const topOrder: string[] = []; // refresh: new + returned ids in X order, for placing them at the top
  let hitKnown = false;
  let cut = false; // fetch all with a limit: X has more than was read
  const most = Math.min(limit ?? X_WINDOW, X_WINDOW);
  try {
    let token: string | null = null;
    run.progress(0, 0, "Reading X bookmarks");
    for (;;) {
      const page = await getBookmarksPage(ctx, run.id, mode === "refresh" ? REFRESH_PAGE : Math.min(FETCH_ALL_PAGE, most - seen.length), token);
      stats.pages = (stats.pages as number) + 1;
      stats.x_resources = (stats.x_resources as number) + page.data.length;
      pages.push({ token, ids: page.data.map((p) => p.id) });
      if (mode === "refresh") {
        for (const p of page.data) {
          if (broken.has(p.id)) continue;
          if (known.has(p.id)) { hitKnown = true; break; }
          topOrder.push(p.id);
          if (gone.has(p.id)) { returned.push(p.id); continue; }
          newPosts.push(p);
        }
        if (hitKnown || !page.meta.next_token || (stats.pages as number) >= REFRESH_MAX_PAGES) break;
      } else {
        seen.push(...page.data);
        if (!page.meta.next_token || seen.length >= most) { cut = !!page.meta.next_token && most < X_WINDOW; break; }
      }
      token = page.meta.next_token!;
      run.progress(0, 0, `Reading X bookmarks · page ${stats.pages}`);
    }
    if (mode === "fetch_all") {
      const ids = new Set<string>();
      for (const p of seen) {
        if (ids.has(p.id) || known.has(p.id)) continue;
        ids.add(p.id);
        if (gone.has(p.id)) returned.push(p.id); else newPosts.push(p);
      }
      stats.x_seen = seen.length;
      stats.more = cut;
    }
    // authors, pictures and quoted posts, only for what gets stored. If X fails here the run ends with nothing written, and the next one starts over.
    const want = new Set([...newPosts.map((p) => p.id), ...broken]);
    if (want.size) run.progress(0, 0, "Getting pictures and authors from X");
    full = await readFull(ctx, run.id, pages, want);
  } catch (e) {
    return endOnProviderError(ctx, run, e, stats);
  }
  if (ctx.settings.get("rate_limited_until")) ctx.settings.set("rate_limited_until", null);
  if (mode === "refresh" && (stats.pages as number) >= REFRESH_MAX_PAGES && !hitKnown && known.size) {
    run.warnings.push("No known bookmark within X's 800 window; older new saves can't be reached");
  }
  stats.new = newPosts.length;
  stats.restored = returned.length;

  // ---- 2. enrich + classify, oldest → newest so the wall stays stable
  const mediaRoot = dry ? path.join(ctx.paths.tmp, String(run.id), "media") : ctx.paths.media;
  const mediaCache = dry ? path.join(ctx.paths.tmp, String(run.id), "model") : undefined;
  const cc = classifyContext(ctx, run.id, dry, { mediaCache });
  const proposals: unknown[] = [];
  const seqs = dry ? null : mode === "refresh" ? refreshSeqs(ctx, topOrder) : placeInOrder(ctx, seen.map((p) => p.id), new Set([...newPosts.map((p) => p.id), ...returned]));
  if (seqs) for (const id of [...returned].reverse()) revive(ctx, id, seqs.get(id)!);
  const repairs = pages.flatMap((p) => p.ids).filter((id) => broken.has(id) && full.has(id)).map((id) => full.get(id)!.post);
  const ordered = [...newPosts, ...repairs].reverse();
  let fatal: JobResult | null = null;
  // Enrich + classify run a few posts ahead; saving stays strictly oldest → newest. If a run stops halfway, everything
  // older than the first unsaved post is in, so the next refresh (which reads down to the first known post) misses nothing.
  const saved = ordered.map(() => { let done!: () => void; const p = new Promise<void>((r) => (done = r)); return { p, done }; });
  let stopped = false;
  const prepare = async (i: number) => {
    const post = full.get(ordered[i].id)?.post ?? ordered[i];
    const en = await enrichPost(ctx, post, full.get(post.id)?.raw ?? null, mediaRoot, run.id);
    // the classifier looks at where this author's posts were filed: wait for an earlier one still on its way
    const earlier = post.author_id ? ordered.findLastIndex((p, j) => j < i && p.author_id === post.author_id) : -1;
    if (earlier >= 0) await saved[earlier].p;
    if (stopped) throw new Error("run stopped");
    return { en, rec: await classify(ctx, cc, { id: post.id, item: en.item, textBlock: en.textBlock, modelImages: en.modelImages }) };
  };
  const jobs: Promise<{ en: Enriched; rec: DecisionRecord }>[] = [];
  try {
    for (let i = 0; i < ordered.length; i++) {
      const post = ordered[i];
      while (jobs.length < Math.min(ordered.length, i + AT_ONCE)) { const j = prepare(jobs.length); j.catch(() => { /* handled when its turn comes */ }); jobs.push(j); }
      run.progress(i, ordered.length, `Classifying ${i + 1}/${ordered.length}`);
      let en: Enriched, rec: DecisionRecord;
      try { ({ en, rec } = await jobs[i]); }
      catch (e) {
        fatal = endOnProviderError(ctx, run, e, stats);
        break;
      }
      const o = rec.policy.outcome;
      if (o === "auto_filed") stats.auto_filed = (stats.auto_filed as number) + 1;
      else if (o === "rule") stats.rule_filed = (stats.rule_filed as number) + 1;
      else if (o === "filed_unsure") stats.unsure = (stats.unsure as number) + 1;
      else stats.to_sort = (stats.to_sort as number) + 1;
      if (o === "error") stats.errors = (stats.errors as number) + 1;
      if (dry) {
        proposals.push({
          id: post.id, author: en.item.author, text: en.textBlock.split("\n").slice(1).join(" ").slice(0, 220), image: en.item.media[0]?.large ?? null,
          outcome: o, final: rec.policy.final, confidence: rec.policy.confidence, reasons: rec.policy.reasons, top3: rec.policy.top3, caption: rec.caption, cost: rec.cost,
        });
      } else if (broken.has(post.id)) {
        ctx.db.transaction(() => repairItem(ctx, post, en, rec, run.id))();
        stats.repaired = (stats.repaired as number) + 1;
        ctx.settings.touch();
        ctx.bus.emit("item.updated", { item: itemById(ctx, post.id) });
      } else {
        ctx.db.transaction(() => {
          insertItem(ctx, post, en, seqs!.get(post.id)!, rec);
          saveDecision(ctx, post.id, rec, run.id);
        })();
        ctx.settings.touch();
        ctx.bus.emit("item.added", { item: itemById(ctx, post.id) });
      }
      saved[i].done();
      run.progress(i + 1, ordered.length, `Classified ${i + 1}/${ordered.length}`);
    }
  } finally {
    // let the ones already under way finish, so their cost is on this run and nothing writes after it ends
    stopped = true;
    for (const s of saved) s.done();
    await Promise.allSettled(jobs);
    if (dry) fs.rmSync(path.join(ctx.paths.tmp, String(run.id)), { recursive: true, force: true });
  }
  if (fatal) return fatal;

  // ---- 3. fetch all: reconcile removed
  let wouldFlag: string[] = [];
  if (mode === "fetch_all") {
    const seenSet = new Set(seen.map((p) => p.id));
    const now = nowIso();
    const windowComplete = !cut && seen.length < X_WINDOW;
    const seqRows = ctx.db.prepare("SELECT id, save_seq, status FROM items").all() as { id: string; save_seq: number; status: string }[];
    const seqOf = new Map(seqRows.map((r) => [r.id, r.save_seq]));
    const knownSeen = seen.filter((p) => known.has(p.id)).map((p) => seqOf.get(p.id)!).filter((x) => x != null);
    const oldestSeenSeq = knownSeen.length ? Math.min(...knownSeen) : Infinity;
    wouldFlag = seqRows.filter((r) => r.status === "active" && known.has(r.id) && !seenSet.has(r.id) && (windowComplete || r.save_seq > oldestSeenSeq)).map((r) => r.id);
    if (!dry) {
      ctx.db.transaction(() => {
        const mark = ctx.db.prepare("UPDATE items SET x_seen_at=? WHERE id=? AND status='active'");
        for (const id of seenSet) if (known.has(id)) mark.run(now, id);
        const flag = ctx.db.prepare("UPDATE items SET status='removed_on_x', removed_detected_at=? WHERE id=?");
        for (const id of wouldFlag) flag.run(now, id);
      })();
      for (const id of wouldFlag) ctx.bus.emit("item.updated", { item: itemById(ctx, id) });
      if (wouldFlag.length) ctx.settings.touch();
    }
    stats.removed_flagged = wouldFlag.length;
    stats.window_complete = windowComplete;
  }
  if (!dry) ctx.settings.set("last_refresh_at", nowIso());
  const status = (stats.errors as number) > 0 ? "partial" : "ok";
  return {
    status, stats,
    result: dry ? { mode, proposals, would_restore: returned, would_flag_removed: wouldFlag, note: "Dry run: nothing was saved. X reads and AI calls were still paid." } : undefined,
    error: (stats.errors as number) > 0 ? `${stats.errors} item(s) couldn't be classified; they're in To sort with a Retry button` : null,
  };
}

/** Refresh: newest first → the first post gets the highest save_seq (§9.2). */
function refreshSeqs(ctx: Ctx, ids: string[]): Map<string, number> {
  const base = (ctx.db.prepare("SELECT COALESCE(MAX(save_seq),0) m FROM items").get() as { m: number }).m;
  const m = new Map<string, number>();
  [...ids].reverse().forEach((id, i) => m.set(id, base + 1 + i));
  return m;
}

/**
 * Fetch all: where each new or returned post goes, in X's save order. Just above the nearest known post that follows it in
 * X's list; when none follows, just below the nearest one before it; at the top when X lists no known post. Known posts are
 * renumbered first to make room (relative order only), so every post is in its place from the moment it's saved, also
 * when the run stops halfway.
 */
function placeInOrder(ctx: Ctx, seenIds: string[], fresh: Set<string>): Map<string, number> {
  const seqs = new Map<string, number>();
  if (!fresh.size) return seqs;
  const known = (ctx.db.prepare("SELECT id FROM items ORDER BY save_seq DESC").all() as { id: string }[]).map((r) => r.id).filter((id) => !fresh.has(id));
  const isKnown = new Set(known);
  const above = new Map<string, string[]>();
  let run: string[] = [], last: string | null = null;
  for (const id of new Set(seenIds)) {
    if (fresh.has(id)) run.push(id);
    else if (isKnown.has(id)) { above.set(id, run); run = []; last = id; }
  }
  const order = last == null ? [...run, ...known] : known.flatMap((id) => [...(above.get(id) ?? []), id, ...(id === last ? run : [])]);
  order.forEach((id, i) => { if (fresh.has(id)) seqs.set(id, order.length - i); });
  ctx.db.transaction(() => {
    ctx.db.prepare("UPDATE items SET save_seq = -save_seq").run();
    const up = ctx.db.prepare("UPDATE items SET save_seq=? WHERE id=?");
    order.forEach((id, i) => up.run(order.length - i, id)); // a post that isn't saved yet has no row to change
  })();
  if (known.length) { ctx.settings.touch(); ctx.bus.emit("data.changed", { reason: "order" }); }
  return seqs;
}

function insertItem(ctx: Ctx, post: XPost, en: Enriched, seq: number, rec: DecisionRecord) {
  const now = nowIso();
  ctx.db.prepare(`INSERT INTO items (id, source, status, state, folder_slug, suggested_slug, save_seq, tweet_created_at, fetched_at, ingested_at, is_new,
      data_json, text_block, model_images_json, tags_json, full_text) VALUES (?, 'sync', ?, 'to_sort', NULL, NULL, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`)
    .run(post.id, en.item.status === "unavailable" ? "unavailable" : "active", seq, en.item.createdAt ?? post.created_at ?? null, now, now,
      JSON.stringify(en.item), en.textBlock, JSON.stringify(en.modelImages), JSON.stringify(en.tags), en.fullText);
  void rec;
}

/** Puts the real post in place of one stored without details and files it again. Its place in the library stays, and so does a folder the owner chose. */
function repairItem(ctx: Ctx, post: XPost, en: Enriched, rec: DecisionRecord, runId: number) {
  const { state } = ctx.db.prepare("SELECT state FROM items WHERE id=?").get(post.id) as { state: string };
  ctx.db.prepare(`UPDATE items SET status='active', tweet_created_at=?, fetched_at=?, data_json=?, text_block=?, model_images_json=?, tags_json=?, full_text=?, caption=NULL, caption_model=NULL, unsure=0 WHERE id=?`)
    .run(en.item.createdAt ?? post.created_at ?? null, nowIso(), JSON.stringify(en.item), en.textBlock, JSON.stringify(en.modelImages), JSON.stringify(en.tags), en.fullText, post.id);
  saveDecision(ctx, post.id, rec, runId, { apply: state !== "confirmed" });
}
