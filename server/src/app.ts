/** Hono app: every route of §6 plus /auth/x/*, /media/*, the SPA, CSRF guard and optional Basic auth. */
import { createHash, timingSafeEqual } from "node:crypto";
import { mcpPost, mcpUsage } from "./mcp/server.js";
import { addToken, listTokens, removeAllTokens, removeToken } from "./mcp/tokens.js";
import fs from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { Ctx } from "./context.js";
import { restoreInfo, undoMove, undoRestore } from "./labels/restore.js";
import { cancelQueued, installUnbookmarkQueue, queueUnbookmark } from "./jobs/unbookmarkQueue.js";
import { folderTags, renameTag, tagQuestions } from "./tags/folderTags.js";
import { applyRetag, retagEstimate, runRetag } from "./tags/retag.js";
import { HttpError } from "./util.js";
import { authGate, authRoutes } from "./auth.js";
import { compress } from "./compress.js";
import { relatedSearch } from "./search.js";
import { sharedMediaAllowed, sharedPath, sharedPost } from "./sharedPost.js";
import { buildData, dataJson, etag, folderList, folderTiles } from "./api/data.js";
import { itemById, toApiItem, compactDecision, type ItemRow, type DecisionRow } from "./api/serialize.js";
import { SECRET_NAMES, type SecretName } from "./secrets.js";
import { startAuth, handleCallback, revoke } from "./x/oauth.js";
import { ProviderError } from "./providers/http.js";
import { runSync, X_WINDOW } from "./jobs/sync.js";
import { runUnbookmark, runReclassify, reclassifyTargets, reclassifyEstimate, applyPreview, fileItem } from "./jobs/items.js";
import { runSeedSetup, seedProgress } from "./jobs/seedSetup.js";
import { JUDGE_MODELS } from "./classify/judge.js";
import { runEval } from "./jobs/eval.js";
import { evalSummary, moveRate } from "./jobs/evalSummary.js";
import { runSuggest, listSuggestions, approveSuggestion, dismissSuggestion, otherPile, createFolder, bumpTaxonomy, OTHER_PILE_MIN } from "./jobs/suggest.js";
import { testKey, runDiagnostic, DIAGNOSTICS, type DiagId } from "./jobs/diagnostics.js";
import { monthCost, scheduleMinutes, type Scheduler } from "./jobs/scheduler.js";
import { readRules, writeRules, type Rule } from "./classify/rules.js";
import { loadTaxonomy } from "./taxonomy.js";
import { nowIso } from "./util.js";
import { chooseFolders, closeSetup, resumeSetup, setupFolders, setupStatus, skipSetup } from "./setup.js";
import { labelCandidates, reviewLabel, bulkAccept, undoLabels } from "./labels/review.js";
import { getCredits, invalidateCredits } from "./credits/credits.js";
import { dayIn } from "./time.js";
import { teachList, teachAnswer, buildTeachSet } from "./labels/teach.js";
import { runLearn, readGuideParts, writeGuideBase, deleteLearned } from "./labels/learn.js";
import { planSummary, runTaxonomyPreview, latestChange, setOverrides, applyChange, rollbackChange, discardChange, defaultPlan, planById } from "./labels/taxonomyChange.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".mp4": "video/mp4", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json",
};

/** Origin of the current request: Host + X-Forwarded-Proto; the configured public URL wins on its own host (§8, §15.3). */
export function currentOrigin(ctx: Ctx, c: Context) {
  const host = c.req.header("x-forwarded-host") || c.req.header("host") || `127.0.0.1:${ctx.cfg.port}`;
  const pub = (ctx.settings.get("public_base_url") || process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  if (pub) { try { const u = new URL(pub); if (u.host === host) return u.origin; } catch { /* ignore */ } }
  const proto = (c.req.header("x-forwarded-proto") || new URL(c.req.url).protocol.replace(":", "")).split(",")[0].trim();
  return `${proto}://${host}`;
}

function safeJoin(root: string, rel: string) {
  const p = path.resolve(root, "." + path.posix.normalize("/" + decodeURIComponent(rel)));
  return p.startsWith(path.resolve(root) + path.sep) || p === path.resolve(root) ? p : null;
}

function sendFile(c: Context, file: string, cache: string) {
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { return null; }
  if (!st.isFile()) return null;
  const tag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers: Record<string, string> = { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": cache, ETag: tag, "X-Content-Type-Options": "nosniff" };
  if (c.req.header("if-none-match") === tag) return c.body(null, 304, headers);
  const range = c.req.header("range");
  if (range && /^bytes=\d*-\d*$/.test(range)) {
    const [a, b] = range.slice(6).split("-");
    const start = a ? Number(a) : Math.max(0, st.size - Number(b));
    const end = a && b ? Math.min(Number(b), st.size - 1) : st.size - 1;
    if (start >= st.size || start > end) return c.body(null, 416, { "Content-Range": `bytes */${st.size}` });
    const buf = Buffer.alloc(end - start + 1);
    const fd = fs.openSync(file, "r"); fs.readSync(fd, buf, 0, buf.length, start); fs.closeSync(fd);
    return c.body(buf, 206, { ...headers, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Accept-Ranges": "bytes", "Content-Length": String(buf.length) });
  }
  return c.body(fs.readFileSync(file), 200, { ...headers, "Accept-Ranges": "bytes" });
}

const num01 = z.number().min(0).max(1);
const SettingsPut = z.object({
  thresholds: z.object({ luna_min_p: num01, jev_min_p: num01, knn_min_share: num01, knn_k: z.number().int().min(1).max(50), examples_n: z.number().int().min(0).max(10) }).partial().optional(),
  policy_mode: z.enum(["auto", "logprobs", "nologprobs"]).optional(),
  unsure_mode: z.enum(["file_best_guess", "to_sort"]).optional(),
  decision_model: z.enum(JUDGE_MODELS).optional(),
  decision_engine: z.enum(["v1", "v2"]).optional(),
  decision_reasoning: z.enum(["none", "low", "medium"]).optional(),
  decision_images: z.boolean().optional(),
  decision_guide: z.boolean().optional(),
  decision_user_examples: z.boolean().optional(),
  decision_author_history: z.boolean().optional(),
  luna_image_detail: z.enum(["high", "low"]).optional(),
  schedule_hours: z.union([z.literal(0), z.literal(6), z.literal(12), z.literal(24)]).optional(),
  schedule_minutes: z.union([z.literal(0), z.literal(10), z.literal(30), z.literal(60), z.literal(360), z.literal(720), z.literal(1440)]).optional(),
  budget_monthly_usd: z.number().min(0).max(1000).optional(),
  tag_min_p: z.number().min(0.3).max(0.95).optional(),
  public_base_url: z.string().max(200).refine((s) => s === "" || /^https?:\/\/[^/\s]+$/.test(s.replace(/\/$/, "")), "Must look like https://name.tailnet.ts.net").optional(),
}).strict();

export function publicSettings(ctx: Ctx) {
  const s = ctx.settings.all();
  return {
    thresholds: s.thresholds, policy_mode: s.policy_mode, policy_mode_effective: ctx.settings.effectivePolicyMode(), logprobs_supported: s.logprobs_supported,
    unsure_mode: s.unsure_mode,
    decision_model: s.decision_model, decision_engine: s.decision_engine, decision_reasoning: s.decision_reasoning, decision_images: s.decision_images,
    decision_guide: s.decision_guide, decision_user_examples: s.decision_user_examples, decision_author_history: s.decision_author_history, decision_models: JUDGE_MODELS, luna_image_detail: s.luna_image_detail, embedding_dim: s.embedding_dim, schedule_hours: s.schedule_hours, schedule_minutes: scheduleMinutes(ctx),
    taxonomy_version: s.taxonomy_version, budget_monthly_usd: s.budget_monthly_usd, seed_setup: s.seed_setup, public_base_url: s.public_base_url,
    tag_min_p: s.tag_min_p, snapshot_at: s.snapshot_at, last_refresh_at: s.last_refresh_at, x_user: s.x_user, diagnostics: s.diagnostics, latest_eval: s.latest_eval,
  };
}

function keyStatus(ctx: Ctx) {
  const ks = ctx.settings.get("key_status");
  const row = (name: SecretName, k: "x" | "openai" | "gemini" | "typesafe") => ({ ...ctx.secrets.status(name), tested_at: ks[k]?.tested_at ?? null, ok: ks[k]?.ok ?? null, detail: ks[k]?.detail ?? "" });
  return {
    x_client_id: row("x_client_id", "x"),
    x_connected: !!ctx.secrets.tokens(),
    openai: row("openai_api_key", "openai"),
    gemini: row("gemini_api_key", "gemini"),
    typesafe: row("typesafe_api_key", "typesafe"),
  };
}

export function status(ctx: Ctx, sched?: Scheduler) {
  const n = (sql: string) => (ctx.db.prepare(sql).get() as { n: number }).n;
  const cur = ctx.runner.current;
  const s = sched?.state();
  return {
    last_refresh_at: ctx.settings.get("last_refresh_at"),
    snapshot_at: ctx.settings.get("snapshot_at"),
    running_run: cur ? { id: cur.id, kind: cur.kind, progress: cur.progress } : null,
    to_sort_count: n("SELECT COUNT(*) n FROM items WHERE state='to_sort' AND status!='archived'"),
    other_pile_count: otherPile(ctx).length,
    new_count: n(`SELECT COUNT(*) n FROM items WHERE is_new=1 AND status!='archived' AND ingested_at > '${new Date(Date.now() - 48 * 3600_000).toISOString()}'`),
    removed_on_x_count: n("SELECT COUNT(*) n FROM items WHERE status='removed_on_x'"),
    error_count: n("SELECT COUNT(*) n FROM items i JOIN decisions d ON d.id=i.current_decision_id WHERE d.outcome='error' AND i.state='to_sort' AND i.status!='archived'"),
    keys: keyStatus(ctx),
    x_user: ctx.settings.get("x_user"),
    policy_mode_effective: ctx.settings.effectivePolicyMode(),
    seed_setup: seedProgress(ctx),
    month_cost_usd: monthCost(ctx),
    budget_monthly_usd: ctx.settings.get("budget_monthly_usd"),
    schedule: s ?? null,
    rate_limited_until: ctx.settings.get("rate_limited_until"),
    suggestions_pending: n("SELECT COUNT(*) n FROM folder_suggestions WHERE status='pending'"),
    version: ctx.cfg.version,
    unbookmark_queue: n("SELECT COUNT(*) n FROM items WHERE unbookmark_queued_at IS NOT NULL"),
    restore: restoreNotice(ctx),
    setup: setupStatus(ctx),
  };
}

/** The one-time "folders restored" banner (until dismissed). */
function restoreNotice(ctx: Ctx) {
  const st = ctx.settings.get("taxonomy_restore");
  if (!st || st.status !== "applied" || st.dismissed) return null;
  return { at: st.at, misc: st.misc ?? 0, indie: st.indie ?? 0, user_labels: st.user_labels ?? 0, kept_user: st.kept_user ?? 0, run_id: st.run_id ?? null };
}

function runSummary(r: any) {
  const stats = JSON.parse(r.stats_json || "{}");
  return { ...r, params: JSON.parse(r.params_json || "{}"), stats, stats_json: undefined, params_json: undefined, result_json: undefined,
    cost_total: Math.round(((r.cost_x || 0) + (r.cost_openai || 0) + (r.cost_gemini || 0) + (r.cost_typesafe || 0)) * 1e7) / 1e7 };
}

export function createApp(ctx: Ctx, opts: { scheduler?: Scheduler } = {}) {
  const app = new Hono();
  installUnbookmarkQueue(ctx);

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      const extra = (err as any).run_id ? { run_id: (err as any).run_id } : {};
      return c.json({ error: err.code, message: err.message, ...extra }, err.status as any);
    }
    if (err instanceof ProviderError) return c.json({ error: "provider", message: err.message }, 502);
    if (err instanceof SyntaxError) return c.json({ error: "bad_json", message: "Request body is not valid JSON" }, 400);
    ctx.log.error("unhandled", err);
    return c.json({ error: "internal", message: "Something went wrong (see the server log)" }, 500);
  });

  app.use("*", compress());

  // security headers
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
  });

  // optional HTTP Basic auth on everything except /api/health (§14.5)
  if (ctx.cfg.appPassword) {
    const want = ctx.cfg.appPassword;
    app.use("*", async (c, next) => {
      if (c.req.path === "/api/health" || c.req.path === "/mcp") return next(); // /mcp has its own bearer token
      const h = c.req.header("authorization") || "";
      const ok = h.startsWith("Basic ") && (() => { const s = Buffer.from(h.slice(6), "base64").toString(); const i = s.indexOf(":"); if (i < 0) return false; const a = createHash("sha256").update(s.slice(i + 1)).digest(), b = createHash("sha256").update(want).digest(); return timingSafeEqual(a, b); })();
      if (!ok) return c.body("Authentication required", 401, { "WWW-Authenticate": 'Basic realm="X-Cache"' });
      return next();
    });
  }

  // CSRF guard: mutations need X-XCache: 1 and a same-origin Origin (§6)
  app.use("*", async (c, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method) && c.req.path !== "/mcp") {
      const origin = c.req.header("origin");
      const host = c.req.header("x-forwarded-host") || c.req.header("host");
      let same = false;
      try { same = !!origin && !!host && new URL(origin).host === host; } catch { same = false; }
      if (c.req.header("x-xcache") !== "1" || !same) return c.json({ error: "csrf", message: "Cross-site request blocked" }, 403);
    }
    return next();
  });

  const body = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => {
    let j: unknown = {};
    const txt = await c.req.text();
    if (txt) { try { j = JSON.parse(txt); } catch { throw new HttpError(400, "bad_json", "Request body is not valid JSON"); } }
    const r = schema.safeParse(j);
    if (!r.success) throw new HttpError(400, "invalid", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    return r.data;
  };
  const started = (c: Context, run_id: number) => c.json({ run_id }, 202);

  // ---- login: everything below needs a session, except what authGate lists as public
  app.use("*", authGate(ctx));
  authRoutes(app, ctx, body);

  // ---- share one post: /p/<id>/<sig>/ shows only that post until the visitor signs in
  app.get("/api/items/:id/share", (c) => {
    const id = c.req.param("id");
    if (!ctx.db.prepare("SELECT 1 FROM items WHERE id=? AND status!='archived'").get(id)) throw new HttpError(404, "not_found", "No such post");
    return c.json({ url: currentOrigin(ctx, c) + sharedPath(ctx, id) });
  });
  app.get("/p/:id/:sig/api/post", (c) => {
    const p = sharedPost(ctx, c.req.param("id"), c.req.param("sig"));
    if (!p) return c.json({ error: "not_found", message: "This post isn’t shared any more" }, 404);
    c.header("Cache-Control", "no-store");
    return c.json(p);
  });
  app.get("/p/:id/:sig/media/*", (c) => {
    const p = sharedPost(ctx, c.req.param("id"), c.req.param("sig"));
    const rel = c.req.path.split("/media/").slice(1).join("/media/");
    let dec = rel; try { dec = decodeURIComponent(rel); } catch { /* keep raw */ }
    if (!p || !sharedMediaAllowed(p, dec)) return c.notFound();
    const f = safeJoin(ctx.paths.media, rel);
    return (f && sendFile(c, f, "private, max-age=86400")) || c.notFound();
  });
  app.get("/p/:id/:sig", (c) => c.redirect(`/p/${c.req.param("id")}/${c.req.param("sig")}/`, 302));
  app.get("/p/:id/:sig/", (c) => sendFile(c, path.join(ctx.cfg.webDist, "index.html"), "no-cache") ?? c.text("Web UI not built (run npm run build)", 503));
  app.all("/p/*", (c) => c.json({ error: "view_only", message: "A shared post is view-only. Sign in for the rest" }, 403));

  // ---- read-only MCP for agents (bearer token; off until a token exists)
  app.post("/mcp", (c) => mcpPost(ctx, c));
  app.get("/mcp", (c) => c.body("Use POST (MCP Streamable HTTP, JSON responses only)", 405, { Allow: "POST" }));
  app.delete("/mcp", (c) => c.body(null, 405, { Allow: "POST" }));
  const mcpStatus = () => { const tokens = listTokens(ctx); return { enabled: tokens.length > 0, tokens, path: "/mcp" }; };
  app.get("/api/mcp", (c) => c.json(mcpStatus()));
  app.get("/api/mcp/usage", (c) => c.json(mcpUsage(ctx, Math.min(90, Math.max(7, Number(c.req.query("days")) || 30)))));
  app.post("/api/mcp/token", async (c) => { const { name } = await body(c, z.object({ name: z.string().max(40).optional() })); const made = addToken(ctx, name); return c.json({ ...mcpStatus(), ...made }); });
  app.delete("/api/mcp/token/:id", (c) => { removeToken(ctx, c.req.param("id")); return c.json(mcpStatus()); });
  app.delete("/api/mcp/token", (c) => { removeAllTokens(ctx); return c.json(mcpStatus()); });

  app.get("/api/health", (c) => {
    let db = "ok";
    try { ctx.db.prepare("SELECT 1").get(); } catch { db = "error"; }
    return c.json({ ok: db === "ok", version: ctx.cfg.version, db }, db === "ok" ? 200 : 500);
  });

  app.get("/api/data", (c) => {
    const tag = etag(ctx);
    if (c.req.header("if-none-match") === tag) return c.body(null, 304, { ETag: tag });
    c.header("ETag", tag);
    c.header("Cache-Control", "no-cache");
    return c.body(dataJson(ctx, tag), 200, { "Content-Type": "application/json" });
  });
  /** just the folder tiles (counts, covers), for after a post moves */
  app.get("/api/data/folders", (c) => c.json(folderTiles(ctx)));

  app.get("/api/status", (c) => c.json(status(ctx, opts.scheduler)));
  app.get("/api/search/related", async (c) => {
    const q = (c.req.query("q") || "").trim().slice(0, 200);
    if (q.length < 2) return c.json({ available: true, top: 0, cut: 0, results: [] });
    try { return c.json(await relatedSearch(ctx, q)); }
    catch (e) { ctx.log.warn("related search failed", e); return c.json({ available: false, top: 0, cut: 0, results: [] }); }
  });

  app.get("/api/events", (c) => streamSSE(c, async (stream) => {
    const queue: { type: string; data: unknown }[] = [];
    let wake: (() => void) | null = null;
    const off = ctx.bus.on((e) => { queue.push(e); wake?.(); });
    let open = true;
    stream.onAbort(() => { open = false; off(); wake?.(); });
    await stream.writeSSE({ event: "hello", data: JSON.stringify({ running_run: ctx.runner.current }) });
    while (open) {
      if (!queue.length) {
        await Promise.race([new Promise<void>((r) => (wake = r)), new Promise<void>((r) => setTimeout(r, 25_000))]);
        wake = null;
        if (!queue.length && open) { await stream.writeSSE({ event: "ping", data: "{}" }); continue; }
      }
      while (queue.length && open) { const e = queue.shift()!; await stream.writeSSE({ event: e.type, data: JSON.stringify(e.data) }); }
    }
  }));

  // ---- sync
  const startSync = (mode: "refresh" | "fetch_all", dry: boolean, limit?: number) => ctx.runner.start(dry ? "dry_run" : mode, "manual", { mode, dry, ...(limit ? { limit } : {}) }, (run) => runSync(ctx, run, mode, dry, limit));
  app.post("/api/sync/refresh", (c) => started(c, startSync("refresh", false)));
  app.post("/api/sync/fetch-all", async (c) => {
    const { limit } = await body(c, z.object({ limit: z.number().int().min(1).max(X_WINDOW).optional() }));
    const id = startSync("fetch_all", false, limit);
    resumeSetup(ctx);
    return started(c, id);
  });
  app.post("/api/sync/dry-run", async (c) => {
    const b = await body(c, z.object({ mode: z.enum(["refresh", "fetch_all"]).default("refresh") }));
    return started(c, startSync(b.mode, true));
  });

  // ---- classify
  const ReclassifyBody = z.object({ item_ids: z.array(z.string()).max(1000).optional(), folder: z.string().optional(), scope: z.enum(["to_sort", "all_sync", "unlabelled"]).optional(), dry: z.boolean().optional() });
  app.post("/api/classify/estimate", async (c) => c.json(reclassifyEstimate(reclassifyTargets(ctx, await body(c, ReclassifyBody)).length)));
  app.post("/api/classify/reclassify", async (c) => {
    const b = await body(c, ReclassifyBody);
    return started(c, ctx.runner.start("reclassify", "manual", b, (run) => runReclassify(ctx, run, b)));
  });
  app.post("/api/classify/apply/:runId", async (c) => {
    const b = await body(c, z.object({ item_ids: z.array(z.string()) }));
    return c.json({ items: applyPreview(ctx, Number(c.req.param("runId")), b.item_ids) });
  });

  app.get("/api/review", (c) => {
    const rows = ctx.db.prepare("SELECT * FROM items WHERE state='to_sort' AND status!='archived' ORDER BY save_seq DESC").all() as ItemRow[];
    const pile = new Set(otherPile(ctx));
    return c.json(rows.map((r) => {
      const d = r.current_decision_id ? ctx.db.prepare("SELECT * FROM decisions WHERE id=?").get(r.current_decision_id) as DecisionRow & { luna_json: string; jev_json: string; knn_json: string } : undefined;
      const top3 = d ? (() => {
        const m = JSON.parse((d as any).models_json || "{}");
        const k = d.knn_json ? JSON.parse(d.knn_json) : null;
        return ((m.top3 ?? k?.top3) as { slug: string; p: number }[]) ?? [];
      })() : [];
      const rank = (ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE status!='archived' AND save_seq > ?").get(r.save_seq) as { n: number }).n;
      return { item: toApiItem(r, rank, d), decision: compactDecision(d), top3, other_pile: pile.has(r.id) };
    }));
  });

  // ---- items
  const FileBody = z.object({ slug: z.string().min(1), make_rule: z.object({ type: z.enum(["author", "domain"]), value: z.string().min(1).max(200) }).optional() });
  app.post("/api/items/:id/file", async (c) => { const b = await body(c, FileBody); return c.json({ item: fileItem(ctx, c.req.param("id"), b.slug, b.make_rule) }); });
  app.post("/api/items/:id/move", async (c) => { const b = await body(c, z.object({ slug: z.string().min(1) })); return c.json({ item: fileItem(ctx, c.req.param("id"), b.slug) }); });
  app.post("/api/items/:id/seen", (c) => {
    const r = ctx.db.prepare("UPDATE items SET is_new=0 WHERE id=? AND is_new=1").run(c.req.param("id"));
    if (r.changes) { ctx.settings.touch(); ctx.bus.emit("item.updated", { item: itemById(ctx, c.req.param("id")) }); }
    return c.body(null, 204);
  });
  app.post("/api/items/:id/unbookmark", (c) => {
    const id = c.req.param("id");
    if (!ctx.db.prepare("SELECT 1 FROM items WHERE id=? AND status!='archived'").get(id)) throw new HttpError(404, "not_found", "Item not found");
    // another job running (or others already waiting): queue it, it runs right after
    if (ctx.runner.current || ctx.db.prepare("SELECT 1 FROM items WHERE unbookmark_queued_at IS NOT NULL").get()) return c.json(queueUnbookmark(ctx, id), 202);
    return started(c, ctx.runner.start("unbookmark", "manual", { item: id }, (run) => runUnbookmark(ctx, run, id)));
  });
  app.delete("/api/items/:id/unbookmark", (c) => c.json(cancelQueued(ctx, c.req.param("id"))));
  app.post("/api/items/:id/keep", (c) => {
    const id = c.req.param("id");
    const r = ctx.db.prepare("UPDATE items SET status='active', removed_detected_at=NULL WHERE id=? AND status='removed_on_x'").run(id);
    if (!r.changes) throw new HttpError(404, "not_found", "No removed-on-X item with that id");
    ctx.settings.touch();
    const item = itemById(ctx, id); ctx.bus.emit("item.updated", { item });
    return c.json({ item });
  });
  app.post("/api/items/:id/drop", (c) => {
    const id = c.req.param("id");
    const r = ctx.db.prepare("UPDATE items SET status='archived', archived_at=? WHERE id=? AND status='removed_on_x'").run(nowIso(), id);
    if (!r.changes) throw new HttpError(404, "not_found", "No removed-on-X item with that id");
    ctx.settings.touch();
    const item = itemById(ctx, id); ctx.bus.emit("item.updated", { item, archived: true });
    return c.json({ item });
  });
  app.post("/api/items/:id/restore", (c) => {
    const id = c.req.param("id");
    const r = ctx.db.prepare("UPDATE items SET status='active', archived_at=NULL WHERE id=? AND status='archived'").run(id);
    if (!r.changes) throw new HttpError(404, "not_found", "No archived item with that id");
    ctx.settings.touch();
    const item = itemById(ctx, id); ctx.bus.emit("item.added", { item });
    return c.json({ item });
  });
  app.post("/api/items/:id/retry", (c) => {
    const id = c.req.param("id");
    if (!ctx.db.prepare("SELECT 1 FROM items WHERE id=?").get(id)) throw new HttpError(404, "not_found", "Item not found");
    const p = { item_ids: [id], retry: true, dry: false };
    return started(c, ctx.runner.start("reclassify", "manual", p, (run) => runReclassify(ctx, run, p)));
  });
  app.post("/api/items/retry-errors", (c) => {
    const ids = (ctx.db.prepare("SELECT i.id FROM items i JOIN decisions d ON d.id=i.current_decision_id WHERE d.outcome='error' AND i.state='to_sort' AND i.status!='archived'").all() as { id: string }[]).map((r) => r.id);
    if (!ids.length) throw new HttpError(400, "nothing", "No items with errors");
    const p = { item_ids: ids, retry: true, dry: false };
    return started(c, ctx.runner.start("reclassify", "manual", p, (run) => runReclassify(ctx, run, p)));
  });
  app.get("/api/items/:id/decisions", (c) => {
    const rows = ctx.db.prepare("SELECT * FROM decisions WHERE item_id=? ORDER BY id DESC LIMIT 20").all(c.req.param("id")) as any[];
    return c.json(rows.map((d) => ({ ...d, rules: JSON.parse(d.rules_json || "null"), knn: JSON.parse(d.knn_json || "null"), luna: JSON.parse(d.luna_json || "null"), jev: JSON.parse(d.jev_json || "null"),
      reasons: JSON.parse(d.reasons_json), models: JSON.parse(d.models_json), rules_json: undefined, knn_json: undefined, luna_json: undefined, jev_json: undefined, reasons_json: undefined, models_json: undefined })));
  });
  app.get("/api/archive", (c) => {
    const rows = ctx.db.prepare("SELECT * FROM items WHERE status='archived' ORDER BY archived_at DESC").all() as ItemRow[];
    return c.json(rows.map((r) => ({ ...toApiItem(r, -1), archivedAt: r.archived_at })));
  });

  // ---- folders
  const FolderBody = z.object({ name: z.string().min(1).max(25), description: z.string().min(1).max(400), typical: z.string().max(200).default(""), not_for: z.string().max(300).optional() });
  app.get("/api/folders", (c) => c.json(folderList(ctx).map(({ _pos, ...f }) => ({ ...f, position: _pos }))));
  app.post("/api/folders", async (c) => {
    const b = await body(c, FolderBody);
    const slug = createFolder(ctx, b, "manual");
    return c.json(folderList(ctx).find((f) => f.slug === slug));
  });
  app.patch("/api/folders/:slug", async (c) => {
    const slug = c.req.param("slug");
    const b = await body(c, FolderBody.partial());
    const f = ctx.db.prepare("SELECT * FROM folders WHERE slug=? AND active=1").get(slug);
    if (!f) throw new HttpError(404, "not_found", "Folder not found");
    if (b.name && ctx.db.prepare("SELECT 1 FROM folders WHERE lower(name)=lower(?) AND slug!=? AND active=1").get(b.name, slug)) throw new HttpError(400, "duplicate", "Another folder has that name");
    ctx.db.prepare("UPDATE folders SET name=COALESCE(?,name), description=COALESCE(?,description), typical=COALESCE(?,typical), not_for=COALESCE(?,not_for) WHERE slug=?").run(b.name ?? null, b.description ?? null, b.typical ?? null, b.not_for ?? null, slug);
    bumpTaxonomy(ctx);
    return c.json(folderList(ctx).find((x) => x.slug === slug));
  });
  // folder-matching tags: rename (posts keep it under the new name) or switch off; doesn't change the taxonomy version
  app.patch("/api/folders/:slug/tag", async (c) => {
    const slug = c.req.param("slug");
    const b = await body(c, z.object({ label: z.string().trim().min(1).max(30).nullable().optional(), enabled: z.boolean().optional() }));
    const before = folderTags(ctx).find((t) => t.slug === slug);
    if (!before) throw new HttpError(404, "not_found", "Folder not found");
    if (b.label !== undefined) {
      const next = b.label ?? before.derived;
      if (folderTags(ctx).some((t) => t.slug !== slug && t.label.toLowerCase() === next.toLowerCase())) throw new HttpError(400, "duplicate", "Another folder's tag has that name");
      ctx.db.transaction(() => {
        ctx.db.prepare("UPDATE folders SET tag_label=? WHERE slug=?").run(b.label && b.label !== before.derived ? b.label : null, slug);
        renameTag(ctx, before.label, next);
      })();
    }
    if (b.enabled !== undefined) ctx.db.prepare("UPDATE folders SET tag_enabled=? WHERE slug=?").run(b.enabled ? 1 : 0, slug);
    ctx.settings.touch();
    ctx.bus.emit("data.changed", { reason: "tags" });
    return c.json(folderTags(ctx).find((t) => t.slug === slug));
  });
  app.get("/api/tags", (c) => c.json({ folder_tags: folderTags(ctx), questions: tagQuestions(ctx).map(([key, label, , kind]) => ({ key, label, kind: kind ?? "fixed" })), tag_min_p: ctx.settings.get("tag_min_p") }));
  // Re-tag library: estimate → run (dry or apply; resumable) → preview / apply stored answers
  app.get("/api/tags/retag/estimate", (c) => { const { preview, ...e } = retagEstimate(ctx); const { adds, ...p } = preview; return c.json({ ...e, preview: p }); });
  app.post("/api/tags/retag", async (c) => {
    const b = await body(c, z.object({ apply: z.boolean().default(true) }));
    return started(c, ctx.runner.start("reclassify", "manual", { purpose: "retag", apply: b.apply }, (run) => runRetag(ctx, run, { apply: b.apply })));
  });
  app.post("/api/tags/retag/apply", (c) => {
    if (ctx.runner.current) throw new HttpError(409, "busy", `A ${ctx.runner.current.kind} run is in progress`);
    const r = applyRetag(ctx);
    if (r.posts_affected) ctx.bus.emit("data.changed", { reason: "retag" });
    return c.json(r);
  });
  // update 4: taxonomy restore (Misc + Indie tools / apps back) — list, per-post undo, undo all, dismiss the banner
  app.get("/api/taxonomy/restore", (c) => {
    const info = restoreInfo(ctx);
    return c.json({ ...info, moves: (info.moves as any[]).map((m) => ({ ...m, item: itemById(ctx, m.item_id) })) });
  });
  app.post("/api/taxonomy/restore/moves/:id/undo", (c) => {
    const id = undoMove(ctx, Number(c.req.param("id")));
    ctx.bus.emit("item.updated", { item: itemById(ctx, id) });
    return c.json({ ok: true, item: itemById(ctx, id) });
  });
  app.post("/api/taxonomy/restore/undo", (c) => { const r = undoRestore(ctx); ctx.bus.emit("data.changed", { reason: "restore_undo" }); return c.json(r); });
  app.post("/api/taxonomy/restore/dismiss", (c) => {
    const st = ctx.settings.get("taxonomy_restore");
    if (st) ctx.settings.set("taxonomy_restore", { ...st, dismissed: true });
    return c.json({ ok: true });
  });
  app.get("/api/taxonomy", (c) => c.json(loadTaxonomy(ctx.db, ctx.settings.get("taxonomy_version"))));

  // ---- review labels (label disagreements from the latest accuracy test)
  const emitItems = (ids: string[]) => { for (const id of ids) ctx.bus.emit("item.updated", { item: itemById(ctx, id) }); };
  app.get("/api/labels", (c) => {
    const { cands, ...rest } = labelCandidates(ctx, { withItems: c.req.query("summary") !== "1" });
    return c.json(rest);
  });
  // ---- teach: the fuzzy posts, one tap each
  app.get("/api/teach", (c) => c.json(teachList(ctx, { withItems: c.req.query("summary") !== "1" })));
  app.post("/api/teach/learn", (c) => started(c, ctx.runner.start("reclassify", "manual", { purpose: "learn" }, (run) => runLearn(ctx, run))));
  app.get("/api/guide", (c) => c.json(readGuideParts(ctx)));
  app.put("/api/guide", async (c) => { const b = await body(c, z.object({ base: z.string().max(40000) })); return c.json(writeGuideBase(ctx, b.base)); });
  app.delete("/api/guide/learned/:index", (c) => { if (!deleteLearned(ctx, Number(c.req.param("index")))) throw new HttpError(404, "not_found", "No such rule"); return c.json(readGuideParts(ctx)); });
  app.post("/api/teach/regenerate", async (c) => { const b = await body(c, z.object({ n: z.number().int().min(5).max(1000).optional() })); buildTeachSet(ctx, b.n ?? 1000); return c.json(teachList(ctx)); });
  app.post("/api/teach/:id", async (c) => {
    const b = await body(c, z.object({ slug: z.string().min(1) }));
    const r = teachAnswer(ctx, c.req.param("id"), b.slug); emitItems(r.ids);
    return c.json({ ...r, item: itemById(ctx, c.req.param("id")) });
  });
  app.post("/api/labels/bulk-accept", async (c) => {
    const b = await body(c, z.object({ tiers: z.array(z.union([z.literal(1), z.literal(2), z.literal(3)])).min(1).default([1]) }));
    const r = bulkAccept(ctx, b.tiers); emitItems(r.ids); return c.json(r);
  });
  app.post("/api/labels/undo", async (c) => {
    const b = await body(c, z.object({ batch: z.string().max(40).optional() }));
    const r = undoLabels(ctx, b.batch); emitItems(r.ids); return c.json({ ...r, items: r.ids.map((id) => itemById(ctx, id)) });
  });
  app.post("/api/labels/:id", async (c) => {
    const b = await body(c, z.object({ action: z.enum(["accept", "keep", "other"]), slug: z.string().min(1).optional() }).refine((x) => x.action !== "other" || !!x.slug, "Pick a folder"));
    const r = reviewLabel(ctx, c.req.param("id"), b.action, b.slug); emitItems(r.ids);
    return c.json({ ...r, item: itemById(ctx, c.req.param("id")) });
  });

  // ---- taxonomy change (folders → tags), reviewable
  // ?plan=<id> picks a plan; the default is the newest plan whose folders still exist
  app.get("/api/taxonomy/change", (c) => { const q = c.req.query("plan"); return c.json({ plan: planSummary(ctx, q ? planById(q) : defaultPlan(ctx)), change: latestChange(ctx) }); });
  app.post("/api/taxonomy/change/preview", async (c) => {
    const b = await body(c, z.object({ plan: z.string().max(40).optional() }));
    const plan = b.plan ? planById(b.plan) : defaultPlan(ctx);
    const s = planSummary(ctx, plan);
    if (!s.applicable) throw new HttpError(400, "nothing", "This change is already applied");
    return started(c, ctx.runner.start("reclassify", "manual", { purpose: "taxonomy_preview", plan: s.id, posts: s.affected }, (run) => runTaxonomyPreview(ctx, run, plan)));
  });
  app.patch("/api/taxonomy/change/:id", async (c) => {
    const b = await body(c, z.object({ overrides: z.record(z.string(), z.string().nullable()) }));
    return c.json({ overrides: setOverrides(ctx, Number(c.req.param("id")), b.overrides) });
  });
  app.post("/api/taxonomy/change/:id/apply", (c) => {
    if (ctx.runner.current) throw new HttpError(409, "busy", `A ${ctx.runner.current.kind} run is in progress`);
    const r = applyChange(ctx, Number(c.req.param("id")));
    ctx.bus.emit("data.changed", { reason: "taxonomy" });
    return c.json(r);
  });
  app.post("/api/taxonomy/change/:id/rollback", (c) => {
    if (ctx.runner.current) throw new HttpError(409, "busy", `A ${ctx.runner.current.kind} run is in progress`);
    const r = rollbackChange(ctx, Number(c.req.param("id")));
    ctx.bus.emit("data.changed", { reason: "taxonomy" });
    return c.json(r);
  });
  app.post("/api/taxonomy/change/:id/discard", (c) => { discardChange(ctx, Number(c.req.param("id"))); return c.json({ ok: true }); });

  // ---- suggestions
  app.post("/api/suggestions/generate", (c) => {
    if (otherPile(ctx).length < OTHER_PILE_MIN) throw new HttpError(400, "small_pile", `Needs at least ${OTHER_PILE_MIN} posts in the Other pile`);
    return started(c, ctx.runner.start("suggest", "manual", {}, (run) => runSuggest(ctx, run)));
  });
  app.get("/api/suggestions", (c) => c.json(listSuggestions(ctx)));
  app.post("/api/suggestions/:id/approve", async (c) => {
    const b = await body(c, z.object({ name: z.string().min(1).max(25).optional(), description: z.string().max(300).optional(), typical: z.string().max(200).optional() }));
    return c.json(approveSuggestion(ctx, Number(c.req.param("id")), b));
  });
  app.post("/api/suggestions/:id/dismiss", (c) => { dismissSuggestion(ctx, Number(c.req.param("id"))); return c.json({ ok: true }); });

  // ---- rules
  const RuleBody = z.object({ id: z.string().optional(), when: z.object({ author: z.string().optional(), domain: z.string().optional(), keyword: z.string().optional() }).refine((w) => !!(w.author || w.domain || w.keyword), "One of author, domain or keyword"), folder: z.string(), enabled: z.boolean().default(true), note: z.string().optional(), suggested: z.boolean().optional() });
  app.get("/api/rules", (c) => c.json(readRules(ctx.paths.rules)));
  app.put("/api/rules", async (c) => {
    const b = await body(c, z.object({ rules: z.array(RuleBody) }));
    const slugs = new Set((ctx.db.prepare("SELECT slug FROM folders WHERE active=1").all() as { slug: string }[]).map((r) => r.slug));
    for (const r of b.rules) {
      if (!slugs.has(r.folder)) throw new HttpError(400, "bad_folder", `Unknown folder ${r.folder}`);
      if (r.when.keyword?.startsWith("/")) { const m = r.when.keyword.match(/^\/(.*)\/([a-z]*)$/); try { if (!m) throw 0; new RegExp(m[1], m[2]); } catch { throw new HttpError(400, "bad_regex", `Bad regex ${r.when.keyword}`); } }
    }
    const rules: Rule[] = b.rules.map((r, i) => ({ ...r, id: r.id || `r-${Date.now().toString(36)}-${i}` }));
    writeRules(ctx.paths.rules, { version: 1, rules });
    return c.json(readRules(ctx.paths.rules));
  });

  // ---- runs
  app.get("/api/runs", (c) => {
    const limit = Math.min(200, Number(c.req.query("limit") || 50));
    const kind = c.req.query("kind");
    const rows = (kind ? ctx.db.prepare("SELECT * FROM runs WHERE kind=? ORDER BY id DESC LIMIT ?").all(kind, limit) : ctx.db.prepare("SELECT * FROM runs ORDER BY id DESC LIMIT ?").all(limit)) as any[];
    return c.json(rows.map(runSummary));
  });
  app.get("/api/runs/:id", (c) => {
    const r = ctx.db.prepare("SELECT * FROM runs WHERE id=?").get(Number(c.req.param("id"))) as any;
    if (!r) throw new HttpError(404, "not_found", "Run not found");
    const calls = ctx.db.prepare(`SELECT provider, endpoint, http_status, COUNT(*) n, ROUND(AVG(ms)) avg_ms, SUM(cost_usd) cost, MAX(attempt) max_attempt
      FROM api_calls WHERE run_id=? GROUP BY provider, endpoint, http_status ORDER BY provider, endpoint`).all(r.id);
    const recent = ctx.db.prepare("SELECT provider, endpoint, http_status, ms, attempt, units_json, cost_usd, created_at FROM api_calls WHERE run_id=? ORDER BY id LIMIT 300").all(r.id) as any[];
    const decisions = (ctx.db.prepare("SELECT d.item_id, d.outcome, d.final_slug, d.confidence, d.reasons_json, d.cost_usd FROM decisions d WHERE d.run_id=? ORDER BY d.id").all(r.id) as any[])
      .map((d) => ({ ...d, reasons: JSON.parse(d.reasons_json), reasons_json: undefined }));
    return c.json({ ...runSummary(r), result: r.result_json ? JSON.parse(r.result_json) : null, calls, api_calls: recent.map((x) => ({ ...x, units: JSON.parse(x.units_json), units_json: undefined })), decisions });
  });

  // ---- settings & secrets
  app.get("/api/settings", (c) => c.json(publicSettings(ctx)));
  app.put("/api/settings", async (c) => {
    const b = await body(c, SettingsPut);
    if (b.thresholds) ctx.settings.set("thresholds", { ...ctx.settings.get("thresholds"), ...b.thresholds });
    for (const k of ["policy_mode", "unsure_mode", "decision_model", "decision_engine", "decision_reasoning", "decision_images", "decision_guide", "decision_user_examples", "decision_author_history", "luna_image_detail", "schedule_hours", "schedule_minutes", "budget_monthly_usd", "public_base_url", "tag_min_p"] as const) {
      if (b[k] !== undefined) ctx.settings.set(k, (k === "public_base_url" ? String(b[k]).replace(/\/$/, "") : b[k]) as never);
    }
    // the older hours setting still works: it sets the minutes too
    if (b.schedule_hours !== undefined && b.schedule_minutes === undefined) ctx.settings.set("schedule_minutes", b.schedule_hours * 60);
    return c.json(publicSettings(ctx));
  });
  const secretName = (c: Context) => {
    const n = c.req.param("name") as SecretName;
    if (!SECRET_NAMES.includes(n)) throw new HttpError(404, "not_found", "Unknown key name");
    return n;
  };
  app.put("/api/secrets/:name", async (c) => {
    const name = secretName(c);
    const b = await body(c, z.object({ value: z.string().trim().min(8, "Looks too short").max(500).refine((s) => !/\s/.test(s), "Keys have no spaces") }));
    ctx.secrets.set(name, b.value);
    const k = ({ x_client_id: "x", openai_api_key: "openai", gemini_api_key: "gemini", typesafe_api_key: "typesafe" } as const)[name];
    const ks = ctx.settings.get("key_status"); delete ks[k]; ctx.settings.set("key_status", ks);
    if (name === "x_client_id") ctx.settings.set("x_user", null);
    return c.json(ctx.secrets.status(name));
  });
  app.delete("/api/secrets/:name", (c) => {
    const name = secretName(c);
    ctx.secrets.delete(name);
    const k = ({ x_client_id: "x", openai_api_key: "openai", gemini_api_key: "gemini", typesafe_api_key: "typesafe" } as const)[name];
    const ks = ctx.settings.get("key_status"); delete ks[k]; ctx.settings.set("key_status", ks);
    if (name === "x_client_id") ctx.settings.set("x_user", null);
    return c.json({ set: false });
  });
  app.post("/api/secrets/:name/test", async (c) => c.json(await testKey(ctx, secretName(c))));

  // ---- update 5: real API credits per provider (cached 10 min; keys never leave the server)
  app.get("/api/credits", async (c) => c.json(await getCredits(ctx, false)));
  app.post("/api/credits/refresh", async (c) => c.json(await getCredits(ctx, true)));
  app.put("/api/credits/openai-admin-key", async (c) => {
    const b = await body(c, z.object({ value: z.string().trim().min(20, "Looks too short").max(500).refine((s) => !/\s/.test(s), "Keys have no spaces").refine((s) => s.startsWith("sk-admin-"), "OpenAI admin keys start with sk-admin-") }));
    ctx.secrets.setExtra("openai_admin_key", b.value);
    invalidateCredits(ctx);
    return c.json({ set: true, last4: b.value.slice(-4) });
  });
  app.delete("/api/credits/openai-admin-key", (c) => { ctx.secrets.setExtra("openai_admin_key", null); invalidateCredits(ctx); return c.json({ set: false }); });

  // ---- diagnostics / setup / eval
  app.get("/api/diagnostics", (c) => {
    const res = ctx.settings.get("diagnostics");
    return c.json(DIAGNOSTICS.map((d) => ({ ...d, last: res[d.id] ?? null })));
  });
  app.post("/api/diagnostics/:check", (c) => {
    const id = c.req.param("check") as DiagId;
    if (!DIAGNOSTICS.some((d) => d.id === id)) throw new HttpError(404, "not_found", "Unknown check");
    return started(c, ctx.runner.start("test", "manual", { diagnostic: id }, (run) => runDiagnostic(ctx, run, id)));
  });
  // first-time setup (web: #setup)
  app.get("/api/setup/folders", (c) => c.json(setupFolders(ctx)));
  app.put("/api/setup/folders", async (c) => {
    const b = await body(c, z.object({ keep: z.array(z.string().max(60)).max(60), add: z.array(z.object({ name: FolderBody.shape.name, description: FolderBody.shape.description })).max(20).default([]) }));
    return c.json(chooseFolders(ctx, b.keep, b.add));
  });
  app.post("/api/setup/skip", (c) => { skipSetup(ctx); return c.json({ ok: true }); });
  app.post("/api/setup/close", (c) => { closeSetup(ctx); return c.json({ ok: true }); });
  app.post("/api/setup/seed", async (c) => {
    const b = await body(c, z.object({ batch: z.boolean().optional() }));
    if (b.batch) throw new HttpError(400, "not_supported", "Batch mode isn't implemented; the normal run costs about $0.24 and is resumable");
    return started(c, ctx.runner.start("seed_setup", "manual", {}, (run) => runSeedSetup(ctx, run)));
  });
  app.post("/api/eval/run", async (c) => {
    const b = await body(c, z.object({
      limit: z.number().int().min(1).max(5000).optional(), variants: z.boolean().optional(), exclude_ids: z.array(z.string()).max(5000).optional(),
      /** score only these posts (a subset run) */
      ids: z.array(z.string()).max(5000).optional(),
      /** decision v2 overrides for this run only */
      decision: z.object({ engine: z.enum(["v1", "v2"]), model: z.enum(JUDGE_MODELS), reasoning: z.enum(["none", "low", "medium"]), images: z.boolean(), guide: z.boolean(), user_examples: z.boolean(), author: z.boolean(), examples_n: z.number().int().min(0).max(12) }).partial().optional(),
      label: z.string().max(80).optional(), fresh: z.boolean().optional(),
    }));
    return started(c, ctx.runner.start("eval", "manual", b, (run) => runEval(ctx, run, b)));
  });
  app.get("/api/eval/latest", (c) => {
    const le = ctx.settings.get("latest_eval");
    if (!le) return c.json(null);
    const f = path.join(ctx.paths.eval, le.dir, "report.json");
    if (!fs.existsSync(f)) return c.json(null);
    return c.json({ ...le, html: `/eval/${le.dir}/report.html`, report: JSON.parse(fs.readFileSync(f, "utf8")), simple: evalSummary(ctx, le.dir), live: moveRate(ctx) });
  });
  app.post("/api/eval/apply", async (c) => {
    const le = ctx.settings.get("latest_eval");
    const f = le && path.join(ctx.paths.eval, le.dir, "report.json");
    if (!f || !fs.existsSync(f)) throw new HttpError(404, "not_found", "No report yet");
    const rec = JSON.parse(fs.readFileSync(f, "utf8")).recommended;
    if (!rec) throw new HttpError(400, "none", "The report has no recommended thresholds");
    ctx.settings.set("thresholds", { ...ctx.settings.get("thresholds"), ...rec.thresholds });
    return c.json(publicSettings(ctx));
  });
  app.get("/eval/:dir/:file", (c) => {
    const dir = c.req.param("dir"), file = c.req.param("file");
    if (!/^[\w.-]+$/.test(dir) || !/^report\.(html|json)$/.test(file)) return c.notFound();
    return sendFile(c, path.join(ctx.paths.eval, dir, file), "no-cache") ?? c.notFound();
  });

  // ---- export (no secrets: built from SQLite only)
  app.get("/api/export", (c) => {
    const data = buildData(ctx);
    const corrections = ctx.db.prepare("SELECT item_id, from_slug, to_slug, made_rule_id, created_at FROM corrections ORDER BY id").all();
    c.header("Content-Disposition", `attachment; filename="x-cache-export-${dayIn(ctx.cfg.timeZone)(Date.now())}.json"`);
    return c.json({ exported_at: nowIso(), version: ctx.cfg.version, settings: publicSettings(ctx), rules: readRules(ctx.paths.rules), ...data, corrections });
  });

  // ---- X OAuth
  app.get("/auth/x/start", (c) => {
    const back = c.req.query("from") === "setup" ? "setup" : "settings";
    try { return c.redirect(startAuth(ctx, currentOrigin(ctx, c), back), 302); }
    catch (e) { return c.redirect(`/#${back}?x_error=${encodeURIComponent((e as Error).message)}`, 302); }
  });
  app.get("/auth/x/callback", async (c) => {
    const err = c.req.query("error");
    const back = ctx.oauthStates.get(c.req.query("state") ?? "")?.back ?? "settings"; // the page Connect X was pressed on
    if (err) return c.redirect(`/#${back}?x_error=${encodeURIComponent(err === "access_denied" ? "You cancelled on x.com" : err)}`, 302);
    const code = c.req.query("code"), state = c.req.query("state");
    if (!code || !state) return c.redirect(`/#${back}?x_error=missing%20code`, 302);
    const runId = ctx.runner.createRun("test", "manual", { key: "x", step: "connect" });
    try {
      const me = await handleCallback(ctx, code, state, runId);
      ctx.runner.finishRun(runId, { status: "ok", stats: { key: "x", connected: me.username } });
      return c.redirect(`/#${back}?x=connected`, 302);
    } catch (e) {
      const msg = e instanceof ProviderError && e.message === "state mismatch" ? "Login expired or state mismatch. Press Connect X again" : (e as Error).message;
      ctx.runner.finishRun(runId, { status: "failed", error: msg });
      return c.redirect(`/#${back}?x_error=${encodeURIComponent(msg)}`, 302);
    }
  });
  app.get("/api/x/callback-url", (c) => {
    const pub = (ctx.settings.get("public_base_url") || process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
    return c.json({ current: currentOrigin(ctx, c) + "/auth/x/callback", local: `http://127.0.0.1:${ctx.cfg.port}/auth/x/callback`, public: pub ? pub + "/auth/x/callback" : null });
  });
  app.post("/api/x/disconnect", async (c) => { await revoke(ctx); return c.json({ ok: true }); });

  // ---- media + SPA
  app.get("/media/*", (c) => {
    const rel = c.req.path.slice("/media/".length);
    const f = safeJoin(ctx.paths.media, rel);
    return (f && sendFile(c, f, "public, max-age=2592000")) || c.notFound();
  });
  app.get("/api/*", (c) => c.json({ error: "not_found", message: "No such endpoint" }, 404));
  app.get("*", (c) => {
    const p = c.req.path;
    if (p !== "/" && !p.endsWith("/")) {
      const f = safeJoin(ctx.cfg.webDist, p.slice(1));
      const r = f && sendFile(c, f, p.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "public, max-age=3600");
      if (r) return r;
      if (path.extname(p)) return c.notFound();
    }
    return sendFile(c, path.join(ctx.cfg.webDist, "index.html"), "no-cache") ?? c.text("Web UI not built (run npm run build)", 503);
  });
  return app;
}
