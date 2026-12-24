/**
 * One Hono mock server for X (OAuth + bookmarks), its picture server, OpenAI, Gemini and TypeSafe (§16.1).
 * Deterministic: every behaviour is seeded by the tweet id, and tests can script overrides and faults.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Hono, type Context } from "hono";
import { serve, type ServerType } from "@hono/node-server";
import sharp from "sharp";
import { postBlock } from "../server/src/classify/textblock.js";
import { TASK_PREFIX } from "../server/src/classify/gemini.js";
import { CAPTION_INSTRUCTIONS } from "../server/src/classify/luna.js";
import { seeded } from "../server/src/util.js";
import { lunaImageTokens } from "../server/src/jobs/diagnostics.js";
import { PLAN_V2 } from "../server/src/labels/plan.js";
import { readTaxonomyYaml } from "../server/src/taxonomy.js";
import { SAMPLE_CONFIG, sampleDir } from "./sample.js";
import { apiPost, bare, mergeIncludes } from "./xShape.js";

export type Fault =
  | { status: number; headers?: Record<string, string>; body?: unknown; times?: number }
  | { type: "timeout"; ms?: number; times?: number }
  | { type: "malformed"; times?: number }
  | { type: "partial"; times?: number };
export type Route = "x.token" | "x.me" | "x.bookmarks" | "x.delete" | "x.revoke" | "x.credits" | "pbs" | "openai.responses" | "openai.models" | "openai.costs" | "gemini.embed" | "typesafe.systemone" | "typesafe.models";

export type Override = {
  /** Luna's letter choice (slug) and probability */
  luna?: { slug: string; p?: number };
  jev?: { pass1?: string; pass2?: string; p?: number; /** answer with this HTTP status */ status?: number };
  /** Gemini vector cluster (slug) */
  gemini?: string;
  caption?: string;
  /** Jev yes/no answers by question key, e.g. { tag_open_source: 0.9 } */
  tags?: Record<string, number>;
};

export type MockState = {
  user: { id: string; username: string; name: string };
  bookmarks: string[];
  tokens: { access: Map<string, number>; refresh: Set<string>; n: number; expiresIn: number };
  faults: Partial<Record<Route, Fault[]>>;
  overrides: Map<string, Override>;
  noLogprobs: boolean;
  /** requests being answered at once, highest so far, per route */
  busy: Partial<Record<Route, { now: number; peak: number }>>;
  calls: { route: Route; at: number; body?: any; url?: string; auth?: string | null }[];
  /** new post id → the sample post it copies */
  clones: Map<string, string>;
  /** posts X lists without saying who wrote them */
  noDetails: Set<string>;
  maxImages: number;
};

type SeedInfo = { id: string; author: string; folder: string; block: string; text: string; long: string | null; created: string };
type Sample = { dir: string; byId: Map<string, SeedInfo>; byBlock: Map<string, SeedInfo>; order: string[]; names: Map<string, string>; slugs: string[]; pics: Map<string, string>; raw: Map<string, any> };

let SEED: Sample | null = null;

/** The made-up library (mocks/sample.ts), indexed the ways the mock needs it. */
async function loadSeed(): Promise<Sample> {
  if (SEED) return SEED;
  const S = await sampleDir(), read = (f: string) => fs.readFileSync(path.join(S, f), "utf8");
  const bm = JSON.parse(read("bookmarks.json"));
  const jl = new Map<string, any>(read("x-bookmarks-full.jsonl").split("\n").filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.id, r]; }));
  const byId = new Map<string, SeedInfo>(), byBlock = new Map<string, SeedInfo>();
  const items = [...bm.items].sort((a: any, b: any) => a.saved - b.saved);
  for (const it of items) {
    const { folder, saved, tags, ...rest } = it;
    const long = jl.get(it.id)?.text || null;
    const block = postBlock(rest, long);
    const info = { id: it.id, author: String(it.author?.handle ?? "1"), folder, block, text: long || "", long, created: it.createdAt || "2026-01-01T00:00:00.000Z" };
    byId.set(it.id, info);
    if (!byBlock.has(block)) byBlock.set(block, info);
    const short = postBlock(rest, null); // the same post when X sends no note_tweet
    if (!byBlock.has(short)) byBlock.set(short, info);
  }
  const names = new Map<string, string>(bm.folders.map((f: any) => [f.name, f.slug]));
  for (const a of PLAN_V2.add) names.set(a.name, a.slug); // folders a taxonomy change adds
  // pbs pathname → the sample's local copy, so cloned posts get their own pictures from the mock "CDN"
  const pics = new Map<string, string>();
  const addPic = (u?: string | null, src?: string | null) => { if (u && src) pics.set(new URL(u).pathname.replace(/\.(jpg|jpeg|png|webp)$/, ""), path.join(S, src)); };
  for (const it of items) for (const m of [...it.media ?? [], ...it.quote?.media ?? []]) addPic(m.large, m.src);
  const order = items.map((i: any) => i.id), slugs = readTaxonomyYaml(path.join(SAMPLE_CONFIG, "taxonomy.yaml")).map((f) => f.slug);
  SEED = { dir: S, byId, byBlock, order, names, slugs, pics, raw: new Map(Object.entries(JSON.parse(read("raw.json")))) };
  return SEED;
}

const unit = (rnd: () => number, dim: number) => {
  const v = new Array(dim);
  let s = 0;
  for (let i = 0; i < dim; i++) { const g = Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()); v[i] = g; s += g * g; }
  const n = Math.sqrt(s);
  return v.map((x) => x / n);
};

export type Mock = { url: string; state: MockState; close: () => Promise<void>; seed: Sample; addNew: (n: number, opts?: { templates?: string[]; startId?: bigint }) => string[] };

function initialState(seed: Sample): MockState {
  return {
    user: { id: "1449000000000000001", username: "sample_owner", name: "Sample Owner" },
    bookmarks: [...seed.order],
    tokens: { access: new Map(), refresh: new Set(), n: 0, expiresIn: 7200 },
    faults: {}, overrides: new Map(), noLogprobs: false, calls: [], busy: {}, clones: new Map(), noDetails: new Set(), maxImages: 6,
  };
}

export async function startMock(port = 0): Promise<Mock> {
  const seed = await loadSeed();
  const state = initialState(seed);
  const jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 120, g: 140, b: 170 } } }).jpeg({ quality: 70 }).toBuffer();
  const webp = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 120, b: 90 } } }).webp().toBuffer();
  const app = new Hono();
  let latencyMs = 0;
  app.use("*", async (c, next) => {
    const b = c.req.path === "/v1/systemone" ? (state.busy["typesafe.systemone"] ??= { now: 0, peak: 0 }) : null;
    if (b) b.peak = Math.max(b.peak, ++b.now);
    try { if (latencyMs && !c.req.path.startsWith("/__")) await new Promise((r) => setTimeout(r, latencyMs)); await next(); }
    finally { if (b) b.now--; }
  });
  let nextId = 2107000000000000001n;

  /** Template seed info for a tweet id (clones resolve to their template). */
  const info = (id: string) => seed.byId.get(state.clones.get(id) ?? id);
  const truthOfBlock = (block: string): { id: string; folder: string } | null => {
    const b = seed.byBlock.get(block.trim());
    if (b) return b;
    const head = block.trim().slice(0, 160);
    for (const s of seed.byId.values()) if (s.block.slice(0, 160) === head) return s;
    return null;
  };
  /** Clone id (if any) whose template has this block, so per-id overrides apply to new tweets. */
  const overrideFor = (tid: string | null): Override => {
    if (!tid) return {};
    for (const [cid, t] of state.clones) if (t === tid && state.overrides.has(cid)) return state.overrides.get(cid)!;
    return state.overrides.get(tid) ?? {};
  };

  /** Profile per item: easy (80%), medium (12%), hard (8%). */
  const profile = (id: string, truth: string) => {
    const rnd = seeded("profile:" + id);
    const r = rnd();
    const others = seed.slugs.filter((s) => s !== truth);
    const confuse = others[Math.floor(rnd() * others.length)];
    if (r < 0.8) return { kind: "easy", luna: truth, lp: 0.9 + rnd() * 0.09, j1: truth, j2: truth, jp: 0.84 + rnd() * 0.14, confuse };
    if (r < 0.92) return { kind: "medium", luna: truth, lp: 0.6 + rnd() * 0.25, j1: truth, j2: rnd() < 0.5 ? confuse : truth, jp: 0.55 + rnd() * 0.3, confuse };
    return { kind: "hard", luna: confuse, lp: 0.5 + rnd() * 0.25, j1: rnd() < 0.5 ? confuse : truth, j2: confuse, jp: 0.5 + rnd() * 0.25, confuse };
  };

  /** The topic a post in a "type" folder (Open source, Dev tips, Indie tools, Misc) is really about, once that folder is gone. */
  const TOPIC_WORDS: [RegExp, string][] = [
    [/flutter|dart\b|pub\.dev|riverpod|widget/i, "flutter-dart"], [/swiftui|swift\b|xcode|uikit|\bios\b|glasseffect/i, "swiftui-ios"],
    [/claude|anthropic/i, "claude-code"], [/\bagents?\b|codex|cursor|\bmcp\b|skill|gpt|openai|\bllm/i, "ai-agents"],
    [/macos|menu ?bar|\bmac\b|apps\.apple|iphone/i, "apple-hardware"], [/react|css|tailwind|next\.?js|shadcn|\bweb\b|browser|chrome/i, "web-frontend"],
    [/terminal|\bcli\b|ghostty|\bgit\b|github|rust|\bgo\b|c\+\+|regex|cloudflare|crowdstrike|server|dependabot/i, "dev-tools-cli"],
    [/shader|webgpu|glsl|metal/i, "webgpu-shaders"], [/animat|motion|transition/i, "animations-motion"], [/font|typograph/i, "fonts-type"],
    [/palette|colou?r|gradient/i, "color-palettes"], [/icon|svg/i, "icons-assets"], [/figma|\bui\b|ux\b|design/i, "ui-design-inspo"],
    [/launch|audience|followers|interview|career|job\b|growth|analytics/i, "career-growth"],
  ];
  const topicOf = (s: SeedInfo | null, opts: Iterable<string>): string | null => {
    if (!s) return null;
    const o = new Set(opts);
    for (const [re, slug] of TOPIC_WORDS) if (re.test(s.block) && o.has(slug)) return slug;
    return o.has("media-visual") && ["misc", "media-visual"].includes(s.folder) ? "media-visual" : o.has("other") ? "other" : null;
  };

  const takeFault = (route: Route): Fault | null => {
    const q = state.faults[route];
    if (!q?.length) return null;
    const f = q[0];
    const t = (f as any).times ?? 1;
    if (t <= 1) q.shift(); else (f as any).times = t - 1;
    return f;
  };
  /** Applies a scripted fault; returns a Response or null to continue normally. "partial" is handled by the route. */
  const fault = async (c: Context, route: Route): Promise<Response | "partial" | null> => {
    const f = takeFault(route);
    if (!f) return null;
    if ("status" in f) return c.json((f.body ?? { error: `mock ${f.status}` }) as any, f.status as any, f.headers);
    if (f.type === "timeout") { await new Promise((r) => setTimeout(r, f.ms ?? 5000)); return c.json({ error: "late" }, 504); }
    if (f.type === "malformed") return c.body("{not json", 200, { "Content-Type": "application/json" });
    return "partial";
  };
  const log = (route: Route, c: Context, body?: any) => state.calls.push({ route, at: Date.now(), body, url: c.req.url, auth: c.req.header("authorization") ?? null });
  const bearerOk = (c: Context) => {
    const a = c.req.header("authorization") || "";
    const t = a.replace(/^Bearer /, "");
    const exp = state.tokens.access.get(t);
    return exp != null && exp > Date.now();
  };

  // ---------- X OAuth
  app.get("/i/oauth2/authorize", (c) => {
    const q = c.req.query();
    if (!q.client_id || !q.redirect_uri || !q.state || q.code_challenge_method !== "S256" || !q.code_challenge) return c.text("bad authorize request", 400);
    const code = "code-" + crypto.randomBytes(6).toString("hex");
    codes.set(code, { challenge: q.code_challenge, redirect: q.redirect_uri, client: q.client_id });
    const u = new URL(q.redirect_uri);
    u.searchParams.set("code", code); u.searchParams.set("state", q.state);
    return c.redirect(u.toString(), 302);
  });
  const codes = new Map<string, { challenge: string; redirect: string; client: string }>();
  const issue = () => {
    const n = ++state.tokens.n;
    const at = `mock-at-${n}-${crypto.randomBytes(4).toString("hex")}`, rt = `mock-rt-${n}-${crypto.randomBytes(4).toString("hex")}`;
    state.tokens.access.set(at, Date.now() + state.tokens.expiresIn * 1000);
    state.tokens.refresh.add(rt);
    return { token_type: "bearer", access_token: at, refresh_token: rt, expires_in: state.tokens.expiresIn, scope: "tweet.read users.read bookmark.read bookmark.write offline.access" };
  };
  app.post("/2/oauth2/token", async (c) => {
    const f = await fault(c, "x.token"); if (f && f !== "partial") return f;
    const form = new URLSearchParams(await c.req.text());
    log("x.token", c, Object.fromEntries([...form.entries()].map(([k, v]) => [k, k.includes("token") || k === "code_verifier" ? "…" : v])));
    if (form.get("grant_type") === "authorization_code") {
      const code = codes.get(form.get("code") || "");
      if (!code) return c.json({ error: "invalid_request", error_description: "bad code" }, 400);
      codes.delete(form.get("code")!);
      const chal = crypto.createHash("sha256").update(form.get("code_verifier") || "").digest("base64url");
      if (chal !== code.challenge || code.redirect !== form.get("redirect_uri") || code.client !== form.get("client_id")) return c.json({ error: "invalid_grant" }, 400);
      return c.json(issue());
    }
    if (form.get("grant_type") === "refresh_token") {
      const rt = form.get("refresh_token") || "";
      if (!state.tokens.refresh.has(rt)) return c.json({ error: "invalid_grant" }, 400);
      state.tokens.refresh.delete(rt); // rotating refresh tokens
      return c.json(issue());
    }
    return c.json({ error: "unsupported_grant_type" }, 400);
  });
  app.post("/2/oauth2/revoke", async (c) => { log("x.revoke", c); return c.json({ revoked: true }); });
  app.get("/2/users/me", async (c) => {
    log("x.me", c);
    const f = await fault(c, "x.me"); if (f && f !== "partial") return f;
    if (!bearerOk(c)) return c.json({ title: "Unauthorized", status: 401 }, 401);
    return c.json({ data: state.user });
  });

  // ---------- X usage credits (update 5): GET /2/usage/credits, shape from api.x.com/2/openapi.json (GetUsageCreditsResponse)
  app.get("/2/usage/credits", async (c) => {
    log("x.credits", c);
    const f = await fault(c, "x.credits"); if (f && f !== "partial") return f;
    if (!bearerOk(c)) return c.json({ title: "Unauthorized", status: 401 }, 401);
    return c.json({ data: { total_balance: 23.41, prepaid_balance: 4.41, free_balance: 19, free_grants: [{ amount: 19, expires_at: "2027-03-01T00:00:00Z" }] } });
  });

  // ---------- X bookmarks
  const raw = (id: string) => {
    const r = seed.raw.get(state.clones.get(id) ?? id);
    return r ? { ...structuredClone(r), id_str: id } : null;
  };
  const xPost = (id: string) => {
    const s = info(id), d = raw(id);
    if (d?.__typename === "Tweet") return apiPost(d, s?.long ?? null);
    const author_id = s?.author ?? "1";
    return { post: { id, text: (s?.text || "").slice(0, 280), created_at: s?.created ?? new Date().toISOString(), author_id, edit_history_tweet_ids: [id], lang: "en" }, includes: { users: [{ id: author_id, name: author_id, username: author_id }], media: [], tweets: [] } };
  };
  app.get("/2/users/:id/bookmarks", async (c) => {
    log("x.bookmarks", c);
    const f = await fault(c, "x.bookmarks");
    if (f && f !== "partial") return f;
    if (!bearerOk(c)) return c.json({ title: "Unauthorized", status: 401 }, 401);
    if (c.req.param("id") !== state.user.id) return c.json({ title: "Forbidden" }, 403);
    const max = Math.max(1, Math.min(100, Number(c.req.query("max_results") || 100)));
    const off = Number(c.req.query("pagination_token") || 0);
    const list = state.bookmarks.slice(0, 800);
    let take = list.slice(off, off + max);
    if (f === "partial") take = take.slice(0, Math.max(1, Math.floor(take.length / 2)));
    const next = off + take.length < list.length ? String(off + take.length) : undefined;
    if (!take.length) return c.json({ meta: { result_count: 0 } });
    const posts = take.map(xPost), full = !!c.req.query("expansions");
    const left = state.noDetails, shown = posts.map((p) => (left.has(p.post.id) ? { ...p, includes: { users: [], media: [], tweets: [] } } : p));
    return c.json({ data: full ? posts.map((p) => p.post) : posts.map((p) => bare(p.post)), ...(full ? { includes: mergeIncludes(shown.map((p) => p.includes)) } : {}), meta: { result_count: take.length, ...(next ? { next_token: next } : {}) } }, 200,
      { "x-rate-limit-limit": "180", "x-rate-limit-remaining": "179", "x-rate-limit-reset": String(Math.floor(Date.now() / 1000) + 900) });
  });
  app.delete("/2/users/:id/bookmarks/:tid", async (c) => {
    log("x.delete", c);
    const f = await fault(c, "x.delete"); if (f && f !== "partial") return f;
    if (!bearerOk(c)) return c.json({ title: "Unauthorized" }, 401);
    const tid = c.req.param("tid");
    const i = state.bookmarks.indexOf(tid);
    if (i < 0) return c.json({ title: "Not Found Error", detail: "Could not find tweet", status: 404 }, 404);
    state.bookmarks.splice(i, 1);
    return c.json({ data: { bookmarked: false } });
  });

  // ---------- pbs (pictures)
  app.get("/media/*", async (c) => {
    log("pbs", c);
    const f = await fault(c, "pbs"); if (f && f !== "partial") return f;
    const real = seed.pics.get(c.req.path.replace(/\.(jpg|jpeg|png|webp)$/, ""));
    if (real) return c.body(fs.readFileSync(real), 200, { "Content-Type": "image/webp" });
    if (c.req.query("format") === "webp") return c.body(webp, 200, { "Content-Type": "image/webp" });
    return c.body(jpeg, 200, { "Content-Type": "image/jpeg" });
  });
  app.get("/*", async (c, next) => {
    if (/^\/(ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb|card_img|profile_images|article_images|semantic_core_img)\//.test(c.req.path)) {
      log("pbs", c);
      const f = await fault(c, "pbs"); if (f && f !== "partial") return f;
      const real = seed.pics.get(c.req.path.replace(/\.(jpg|jpeg|png|webp)$/, ""));
      if (real) return c.body(fs.readFileSync(real), 200, { "Content-Type": "image/webp" });
      return c.body(jpeg, 200, { "Content-Type": "image/jpeg" });
    }
    return next();
  });

  // ---------- OpenAI
  /** Folder names the kinds-v4 plan gives to seed folders (the mock answers by seed slug). */
  const RENAMED: Record<string, string> = { AI: "ai-agents", "AI images": "ai-image-mj", Design: "ui-design-inspo", Engineering: "dev-tools-cli", Apple: "apple-hardware",
    Fonts: "fonts-type", Colors: "color-palettes", Icons: "icons-assets", "Shaders / GPU": "webgpu-shaders", Career: "career-growth" };
  const letterMap = (prefix: string) => {
    const m = new Map<string, string>(); // slug → letter
    for (const line of prefix.split("\n")) {
      const x = line.match(/^([A-Z]) = (.+?): /);
      if (!x) continue;
      if (x[2] === "Other") m.set("other", x[1]);
      else { const slug = seed.names.get(x[2]) ?? RENAMED[x[2]]; if (slug) m.set(slug, x[1]); }
    }
    return m;
  };
  const usage = (inp: number, out: number) => ({ input_tokens: inp, input_tokens_details: { cached_tokens: 0 }, output_tokens: out, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: inp + out });
  const message = (text: string, logprobs?: unknown) => ({ id: "msg_mock", type: "message", status: "completed", role: "assistant", content: [{ type: "output_text", text, annotations: [], ...(logprobs ? { logprobs } : {}) }] });
  app.post("/v1/responses", async (c) => {
    const f = await fault(c, "openai.responses"); if (f && f !== "partial") return f;
    if (!(c.req.header("authorization") || "").startsWith("Bearer ")) return c.json({ error: { message: "no key" } }, 401);
    const body = await c.req.json();
    log("openai.responses", c, { model: body.model, kind: body.text?.format?.name ?? (body.top_logprobs ? "decision" : "other") });
    const input = Array.isArray(body.input) ? body.input : [{ role: "user", content: [{ type: "input_text", text: String(body.input) }] }];
    const dev = input.find((m: any) => m.role === "developer")?.content?.[0]?.text ?? "";
    const userParts = input.find((m: any) => m.role === "user")?.content ?? [];
    const userText = userParts.filter((p: any) => p.type === "input_text").map((p: any) => p.text).join("\n");
    const images = userParts.filter((p: any) => p.type === "input_image").length;
    const textTokens = Math.ceil((dev.length + userText.length) / 4);
    let imgTokens = 0;
    for (const p of userParts.filter((x: any) => x.type === "input_image")) {
      if (p.detail === "low") { imgTokens += 85; continue; }
      try { const m = await sharp(Buffer.from(String(p.image_url).split(",")[1], "base64")).metadata(); imgTokens += lunaImageTokens(m.width!, m.height!); } catch { imgTokens += 1229; }
    }
    const model = body.model;
    // caption
    if (dev === CAPTION_INSTRUCTIONS || dev.startsWith("You describe images")) {
      const t = truthOfBlock(userText);
      const ov = overrideFor(t?.id ?? null);
      const cap = ov.caption ?? (t ? `Screenshot related to ${t.folder.replace(/-/g, " ")}, with on-screen text and UI.` : "A UI screenshot with on-screen text.");
      return c.json({ id: "resp_mock", object: "response", model, status: "completed", output: [message(cap)], usage: usage(textTokens + imgTokens, 24) });
    }
    // folder suggestions (structured)
    if (body.text?.format?.name === "folder_suggestions") {
      const ids = [...userText.matchAll(/^\[(\d+)\]/gm)].map((m) => m[1]);
      const groups = ids.length >= 3 ? [{ name: "Hardware / maker", slug: "hardware-maker", description: "DIY electronics, gadgets and maker projects", typical: "3D printing, keyboards, PCBs", item_ids: ids.slice(0, Math.max(3, Math.ceil(ids.length / 2))) }] : [];
      if (ids.length >= 6) groups.push({ name: "Productivity", slug: "productivity", description: "Personal productivity systems and note-taking", typical: "Notion, Obsidian, habits", item_ids: ids.slice(Math.ceil(ids.length / 2)) });
      return c.json({ id: "resp_mock", object: "response", model, status: "completed", output: [message(JSON.stringify({ groups }))], usage: usage(textTokens, 120) });
    }
    if (body.text?.format?.name === "guide_rules") {
      const n = (userText.match(/^\[\d+\]/gm) ?? []).length;
      const rules = n ? [{ rule: `Mock rule from ${n} examples`, evidence: ["1"] }] : [];
      return c.json({ id: "resp_mock", object: "response", model, status: "completed", output: [message(JSON.stringify({ rules }))], usage: usage(textTokens, 60 + 120) });
    }
    // decision
    const lm = letterMap(dev);
    if (!lm.size) {
      // diagnostic-style prompt ("A = cats, B = dogs")
      const lp = state.noLogprobs || !body.top_logprobs ? undefined : [{ token: "B", logprob: -0.02, bytes: [66], top_logprobs: [{ token: "B", logprob: -0.02 }, { token: "A", logprob: -4.1 }] }];
      return c.json({ id: "resp_mock", object: "response", model, status: "completed", output: [message("B", lp)], usage: usage(textTokens, 1) });
    }
    const np = userText.split("New post:\n").pop() ?? "";
    const block = np.split("\n[Image: ")[0];
    const t = truthOfBlock(block);
    let slug = "other", p = 0.62;
    if (t) {
      const pr = profile(t.id, t.folder);
      slug = pr.luna; p = pr.lp;
      const ov = overrideFor(t.id);
      if (ov.luna) { slug = ov.luna.slug; p = ov.luna.p ?? 0.95; }
      // the folder no longer exists (taxonomy change): answer with the post's real topic
      if (!lm.has(slug)) slug = topicOf(seed.byId.get(t.id) ?? null, lm.keys()) ?? "other";
    }
    const letter = lm.get(slug) ?? lm.get("other")!;
    const structured = body.text?.format?.type === "json_schema";
    if (structured && body.text?.format?.name === "folder_decision") {
      const runnerUp = [...lm.values()].find((l) => l !== letter) ?? letter;
      const reasoningTokens = body.reasoning?.effort && body.reasoning.effort !== "none" ? 180 : 0;
      return c.json({ id: "resp_mock", object: "response", model, status: "completed", output: [message(JSON.stringify({ folder: letter, runner_up: runnerUp, confidence: p > 0.8 ? "high" : "medium", reason: "mock judge" }))], usage: usage(textTokens + imgTokens, 30 + reasoningTokens) });
    }
    if (structured) return c.json({ id: "resp_mock", object: "response", model, status: "completed", output: [message(JSON.stringify({ folder: letter }))], usage: usage(textTokens, 6) });
    let logprobs: unknown;
    if (!state.noLogprobs && body.top_logprobs) {
      const rnd = seeded("lp:" + (t?.id ?? block));
      const rest = [...lm.values()].filter((l) => l !== letter);
      const tl = [{ token: letter, logprob: Math.log(p) }];
      let left = 1 - p;
      for (let i = 0; i < Math.min(5, rest.length); i++) { const share = i === 4 ? left : left * (0.4 + rnd() * 0.3); left -= share; tl.push({ token: rest[Math.floor(rnd() * rest.length)], logprob: Math.log(Math.max(share, 1e-6)) }); }
      const dedup = new Map<string, number>(); for (const x of tl) if (!dedup.has(x.token)) dedup.set(x.token, x.logprob);
      logprobs = [{ token: letter, logprob: Math.log(p), bytes: [letter.charCodeAt(0)], top_logprobs: [...dedup].map(([token, logprob]) => ({ token, logprob, bytes: [token.charCodeAt(0)] })) }];
    }
    return c.json({ id: "resp_mock", object: "response", model, status: "completed", output: [message(letter, logprobs)], usage: usage(textTokens, 1) });
  });
  app.get("/v1/models/:id", async (c) => {
    log("openai.models", c);
    const f = await fault(c, "openai.models"); if (f && f !== "partial") return f;
    if (!(c.req.header("authorization") || "").startsWith("Bearer ")) return c.json({ error: { message: "no key" } }, 401);
    return c.json({ id: c.req.param("id"), object: "model", created: 1780000000, owned_by: "openai" });
  });

  // ---------- Gemini
  const centroids = new Map<string, number[]>();
  const centroid = (slug: string, dim: number) => {
    const k = `${slug}:${dim}`;
    if (!centroids.has(k)) centroids.set(k, unit(seeded("centroid:" + slug), dim));
    return centroids.get(k)!;
  };
  app.post("/v1beta/models/:model", async (c) => {
    const f = await fault(c, "gemini.embed"); if (f && f !== "partial") return f;
    if (!c.req.header("x-goog-api-key")) return c.json({ error: { code: 403, message: "API key missing" } }, 403);
    const body = await c.req.json();
    const parts: any[] = body?.content?.parts ?? [];
    const imgs = parts.filter((p) => p.inline_data || p.inlineData);
    log("gemini.embed", c, { parts: parts.length, images: imgs.length, mimes: imgs.map((p) => (p.inline_data ?? p.inlineData).mime_type) });
    if (imgs.length > state.maxImages) return c.json({ error: { code: 400, message: `At most ${state.maxImages} images per request` } }, 400);
    if (imgs.some((p) => !["image/jpeg", "image/png"].includes((p.inline_data ?? p.inlineData).mime_type))) return c.json({ error: { code: 400, message: "Unsupported MIME type" } }, 400);
    const dim = Number(body.output_dimensionality || 3072);
    const text = String(parts.find((p) => typeof p.text === "string")?.text ?? "").replace(TASK_PREFIX, "");
    const t = text ? truthOfBlock(text) : null;
    let v: number[];
    if (t) {
      const pr = profile(t.id, t.folder);
      const ov = overrideFor(t.id);
      const cl = ov.gemini ?? (pr.kind === "hard" && seeded("g:" + t.id)() < 0.6 ? pr.confuse : t.folder);
      const a = centroid(cl, dim), b = centroid(pr.confuse, dim), n = unit(seeded("noise:" + t.id + ":" + imgs.length), dim);
      const mix = pr.kind === "medium" ? 0.35 : pr.kind === "hard" ? 0.5 : 0.12;
      v = a.map((x, i) => x + mix * b[i] + 0.55 * n[i]);
    } else if (text.startsWith("task: search result")) {
      // a search: lands near the folder it names ("flutter animation" → flutter-dart), or near nothing
      const words = text.toLowerCase().split(/[^a-z]+/), near = [...new Set([...seed.byId.values()].map((x) => x.folder))].find((f) => f.split("-").some((w) => w.length > 2 && words.includes(w)));
      const n = unit(seeded("text:" + text), dim);
      v = near ? centroid(near, dim).map((x, i) => x + 0.5 * n[i]) : n;} else {
      v = unit(seeded("text:" + text + imgs.length), dim);
    }
    const s = Math.sqrt(v.reduce((acc, x) => acc + x * x, 0));
    return c.json({ embedding: { values: v.map((x) => x / s) } });
  });

  // ---------- TypeSafe
  app.post("/v1/systemone", async (c) => {
    const f = await fault(c, "typesafe.systemone"); if (f && f !== "partial") return f;
    if (!(c.req.header("authorization") || "").startsWith("Bearer ")) return c.json({ error: "unauthorized" }, 401);
    const body = await c.req.json();
    log("typesafe.systemone", c, { model: body.model, questions: Object.keys(body.questions || {}), options: Object.keys(body.questions?.folder_pass1?.criteria || {}) });
    if (!body.state || !body.questions) return c.json({ error: "invalid request" }, 422);
    const post = String(body.state.post || "");
    const t = truthOfBlock(post);
    const answers: Record<string, unknown> = {};
    const pr = t ? profile(t.id, t.folder) : null;
    const ov = overrideFor(t?.id ?? null);
    if (ov.jev?.status) return c.json({ error: `mock ${ov.jev.status}` }, ov.jev.status as any);
    for (const [qid, q] of Object.entries<any>(body.questions)) {
      if (q.type === "choice") {
        const opts = Object.keys(q.criteria);
        let choice = qid === "folder_pass2" ? (ov.jev?.pass2 ?? pr?.j2) : (ov.jev?.pass1 ?? pr?.j1);
        if (choice && !opts.includes(choice)) choice = topicOf(t ? seed.byId.get(t.id) ?? null : null, opts) ?? undefined;
        if (!choice || !opts.includes(choice)) choice = opts.includes("other") ? "other" : opts[0];
        const p = ov.jev?.p ?? pr?.jp ?? 0.55;
        const rnd = seeded("jev:" + qid + (t?.id ?? post.slice(0, 50)));
        const probs: Record<string, number> = {};
        let left = 1 - p;
        for (const o of opts) if (o !== choice) { const s = left * rnd() * 0.5; probs[o] = s; left -= s; }
        probs[choice] = p + left;
        const tot = Object.values(probs).reduce((a, b) => a + b, 0);
        for (const k of Object.keys(probs)) probs[k] = probs[k] / tot;
        answers[qid] = { type: "choice", choice, probabilities: probs, confidence: probs[choice] };
      } else if (q.type === "noul") {
        const forced = ov.tags?.[qid];
        const r = seeded("noul:" + qid + (t?.id ?? ""))();
        let p = r * 0.8;
        if (qid.startsWith("ft_")) {
          // folder-matching tag: yes when the post is from that folder or plainly mentions the topic, otherwise a clear no
          const label = /"([^"]+)"/.exec(String(q.instructions || ""))?.[1] ?? "";
          const word = label.toLowerCase().replace(/s$/, "").split(/\s+/)[0];
          const hit = (t && qid === "ft_" + t.folder.replace(/-/g, "_")) || (word.length >= 4 && post.toLowerCase().includes(word));
          p = hit ? 0.7 + r * 0.29 : r * 0.45;
        }
        answers[qid] = { type: "noul", noul: forced ?? Math.round(p * 1000) / 1000 };
      }
    }
    // input tokens grow with the request (≈3.55 characters per token), like the real service
    const inTok = Math.round((JSON.stringify(body).length / 3.55) * (0.95 + (post.length % 100) / 1000));
    return c.json({ model: "jev-1.13.0", answers, usage: { input_tokens: inTok, output_tokens: 0 } });
  });
  // OpenAI Costs API (update 5): admin key only; buckets of { results: [{ amount: { value, currency } }] }
  app.get("/v1/organization/costs", async (c) => {
    log("openai.costs", c);
    const f = await fault(c, "openai.costs"); if (f && f !== "partial") return f;
    const a = c.req.header("authorization") || "";
    if (!a.startsWith("Bearer sk-admin-")) return c.json({ error: { message: "This endpoint requires an admin API key", type: "invalid_request_error" } }, 403);
    const start = Number(c.req.query("start_time") || 0);
    const page = c.req.query("page");
    const bucket = (i: number, v: number) => ({ object: "bucket", start_time: start + i * 86400, end_time: start + (i + 1) * 86400, results: [{ object: "organization.costs.result", amount: { value: v, currency: "usd" }, line_item: null, project_id: null }] });
    if (!page) return c.json({ object: "page", data: [bucket(0, 0.12), bucket(1, 0.2)], has_more: true, next_page: "p2" });
    return c.json({ object: "page", data: [bucket(2, 0.0275)], has_more: false, next_page: null });
  });
  app.get("/v1/models", async (c) => {
    if (c.req.header("x-goog-api-key")) return c.json({ models: [] });
    log("typesafe.models", c);
    const f = await fault(c, "typesafe.models"); if (f && f !== "partial") return f;
    if (!(c.req.header("authorization") || "").startsWith("Bearer ")) return c.json({ error: "unauthorized" }, 401);
    return c.json({ models: [{ name: "jev-1.13.0", description: "Jev 1.13", release_date: "2026-08-01" }, { name: "jev-latest", description: "alias", release_date: "2026-08-01" }] });
  });

  // ---------- control (for the e2e run and screenshots)
  app.get("/__state", (c) => c.json({ bookmarks: state.bookmarks.length, first: state.bookmarks.slice(0, 12), clones: [...state.clones.entries()], calls: state.calls.length, noLogprobs: state.noLogprobs, faults: state.faults }));
  app.post("/__control", async (c) => {
    const b = await c.req.json();
    if (b.reset) Object.assign(state, initialState(seed), { tokens: state.tokens, user: state.user });
    if (b.addNew) addNew(Number(b.addNew.n || 1), { templates: b.addNew.templates });
    if (b.removeIds) state.bookmarks = state.bookmarks.filter((x) => !b.removeIds.includes(x));
    if (b.faults) for (const [k, v] of Object.entries(b.faults)) state.faults[k as Route] = v as Fault[];
    if (b.clearFaults) state.faults = {};
    if (typeof b.noLogprobs === "boolean") state.noLogprobs = b.noLogprobs;
    if (b.overrides) for (const [k, v] of Object.entries(b.overrides)) state.overrides.set(k, v as Override);
    if (typeof b.latencyMs === "number") latencyMs = b.latencyMs;
    if (b.expiresIn) state.tokens.expiresIn = Number(b.expiresIn);
    if (b.expireAll) for (const k of state.tokens.access.keys()) state.tokens.access.set(k, 0);
    return c.json({ ok: true, bookmarks: state.bookmarks.length, first: state.bookmarks.slice(0, 10) });
  });

  function addNew(n: number, opts: { templates?: string[] } = {}) {
    const used = new Set(state.clones.values());
    const pool = opts.templates ?? seed.order.filter((id) => !used.has(id) && seed.raw.get(id).__typename === "Tweet" && seed.byId.get(id)!.folder !== "misc");
    const out: string[] = [];
    // spread templates over folders
    const picked: string[] = [];
    const rnd = seeded("pick:" + state.clones.size);
    const cand = [...pool];
    for (let i = 0; i < n && cand.length; i++) picked.push(opts.templates ? cand[i % cand.length] : cand.splice(Math.floor(rnd() * cand.length), 1)[0]);
    for (const t of picked) {
      const id = String(nextId++);
      state.clones.set(id, t);
      out.push(id);
    }
    // newest save first: the batch goes to the top, the last picked is the newest
    const top = [...out].reverse();
    state.bookmarks = [...top, ...state.bookmarks];
    return top;
  }

  const server: ServerType = await new Promise((resolve) => { const s = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => resolve(s)); });
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}`, state, seed,
    addNew: (n, o) => addNew(n, o),
    close: () => new Promise((r) => { (server as any).closeAllConnections?.(); server.close(() => r()); }),
  };
}
