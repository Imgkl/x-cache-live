/**
 * Read-only MCP endpoint (Streamable HTTP, stateless JSON responses) at POST /mcp.
 * Off until a token is made in Settings › MCP for agents; every request needs "Authorization: Bearer <token>".
 * Speaks 2026-07-28 and the versions before it (protocol.ts).
 */
import type { Context } from "hono";
import type { Ctx } from "../context.js";
import { searchBookmarks, getBookmark, getBookmarks, lastSynced, listFolders, listTags, recentBookmarks, type ToolOut } from "./tools.js";
import { parseArgs, ToolInputError, type ToolName } from "./args.js";
import { INVALID_PARAMS, INVALID_REQUEST, LEGACY, MCP_PROTOCOLS, MODERN, NO_METHOD, readVersion, SERVER_INFO, type Rpc, type RpcError } from "./protocol.js";
import { mcpOn, tokenFor } from "./tokens.js";
import { dayIn } from "../time.js";

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const FILTERS = {
  folder: { type: "string", description: "Folder name or slug (see list_folders)" },
  tag: { type: "string", description: "Tag, e.g. Claude Code, Launch, Tool, Motion (see list_tags)" },
  author: { type: "string", description: "X handle, with or without @" },
  since: { type: "string", description: "Posted on or after this date, YYYY-MM-DD" },
  until: { type: "string", description: "Posted on or before this date, YYYY-MM-DD" },
  limit: { type: "integer", minimum: 1, maximum: 50, description: "Results per page (default 10)" },
  offset: { type: "integer", minimum: 0, description: "Where to start: use next_offset from the previous answer to get the rest" },
  pictures: { type: "integer", minimum: 0, maximum: 10, description: "Attach small pictures of the first N results that have one (default 4, 0 for none)" },
};

export const TOOLS = [
  { name: "search_bookmarks", title: "Search bookmarks",
    description: "Search the owner's saved X bookmarks by meaning and keywords. Returns only posts that are close, best first, with author, folder, tags, a text excerpt, an image description the post URL and a score (0 to 1; under 0.2 is a loose match), plus small pictures of the top ones (each result's picture number says which attached image is its own). Use get_bookmark for a full post and larger pictures.",
    inputSchema: { type: "object", required: ["query"], properties: { query: { type: "string", description: "What to look for, in plain words" }, mode: { type: "string", enum: ["auto", "keyword", "semantic"], description: "auto (default) ranks by meaning and boosts matching words" }, ...FILTERS } },
    annotations: RO, run: (ctx: Ctx, a: any) => searchBookmarks(ctx, a) },
  { name: "get_bookmark", title: "Get bookmark",
    description: "One saved post in full: text, links, quoted post, link card, image description, folder, tags, why it is filed there, and its pictures (a still for videos).",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "Post id" }, url: { type: "string", description: "x.com status URL" }, pictures: { type: "integer", minimum: 0, maximum: 10, description: "How many of its pictures to attach (default 4, 0 for none)" } } },
    annotations: RO, run: (ctx: Ctx, a: any) => getBookmark(ctx, a) },
  { name: "get_bookmarks", title: "Get several bookmarks",
    description: "Up to 25 saved posts in full in one call, like get_bookmark. Use this instead of many single calls.",
    inputSchema: { type: "object", required: ["ids"], properties: { ids: { type: "array", minItems: 1, maxItems: 25, items: { type: "string" }, description: "Post ids or x.com status URLs" }, pictures: { type: "integer", minimum: 0, maximum: 10, description: "Attach a small picture of the first N posts that have one (default 0)" } } },
    annotations: RO, run: (ctx: Ctx, a: any) => getBookmarks(ctx, a) },
  { name: "list_folders", title: "List folders", description: "The owner's folders with what each is for and how many posts it holds.",
    inputSchema: { type: "object", properties: {} }, annotations: RO, run: async (ctx: Ctx) => listFolders(ctx) },
  { name: "list_tags", title: "List tags", description: "Tags in use across the library with counts (topic tags and kinds like Launch, Tool, Claude Code).",
    inputSchema: { type: "object", properties: {} }, annotations: RO, run: async (ctx: Ctx) => listTags(ctx) },
  { name: "recent_bookmarks", title: "Recent bookmarks", description: "Saved posts, newest save first, optionally within a folder, tag, author or date range. To read a whole folder, page through with offset.",
    inputSchema: { type: "object", properties: { ...FILTERS } }, annotations: RO, run: (ctx: Ctx, a: any) => recentBookmarks(ctx, a) },
] as const;

const INSTRUCTIONS = "Read-only access to the owner's X bookmarks, sorted into folders with tags. Start with search_bookmarks; use list_folders / list_tags to learn the vocabulary; get_bookmark or get_bookmarks for full posts. Every answer has last_synced: posts saved on X after that aren't here yet, so say so if it matters. saved_at is when X-Cache first saw a save, \"unknown\" for posts imported at the start; order is always by save. Nothing here can change the library.";

/** How many results a tool answer carries (for the log). */
const countOf = (out: any): number | null => out?.id ? 1 : Array.isArray(out?.results) ? out.results.length : Array.isArray(out?.folders) ? out.folders.length : Array.isArray(out?.tags) ? out.tags.length : null;
/** Arguments kept for the log: short strings and numbers; a list as its length. */
const argsForLog = (a: any) => Object.fromEntries(Object.entries(a && typeof a === "object" ? a : {}).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v) || Array.isArray(v)).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 200) : Array.isArray(v) ? `${v.length} listed` : v]));

type Caller = { client: string | null; token: string };
function logCall(ctx: Ctx, tool: string, args: unknown, t0: number, by: Caller, res: { ok: true; out: unknown } | { ok: false; error: string }) {
  try {
    ctx.db.prepare("INSERT INTO mcp_calls (at, tool, args_json, results, ms, ok, error, client, token) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(new Date().toISOString(), tool, JSON.stringify(argsForLog(args)), res.ok ? countOf(res.out) : null, Date.now() - t0, res.ok ? 1 : 0, res.ok ? null : res.error.slice(0, 300), by.client, by.token);
  } catch (e) { ctx.log.warn(`mcp log failed: ${(e as Error).message}`); }
}

/** Usage for Settings › MCP: calls per day, per tool, and the latest calls. */
export function mcpUsage(ctx: Ctx, days = 30) {
  const day = dayIn(ctx.cfg.timeZone), today = Date.parse(day(Date.now()));
  const byDay = new Map<string, number>();
  for (let i = 0; i < days; i++) byDay.set(new Date(today - (days - 1 - i) * 86400_000).toISOString().slice(0, 10), 0);
  // read a day more than needed, since a day starts at a different moment in every zone
  const rows = (ctx.db.prepare("SELECT at, tool, ok FROM mcp_calls WHERE at >= ?").all(new Date(today - days * 86400_000).toISOString()) as { at: string; tool: string; ok: number }[])
    .map((r) => ({ ...r, day: day(r.at) })).filter((r) => byDay.has(r.day));
  const byTool = new Map<string, number>();
  let errors = 0;
  for (const r of rows) { byDay.set(r.day, byDay.get(r.day)! + 1); byTool.set(r.tool, (byTool.get(r.tool) ?? 0) + 1); if (!r.ok) errors++; }
  const recent = (ctx.db.prepare("SELECT at, tool, args_json, results, ms, ok, error, client, token FROM mcp_calls ORDER BY id DESC LIMIT 50").all() as { at: string; tool: string; args_json: string; results: number | null; ms: number; ok: number; error: string | null; client: string | null; token: string | null }[])
    .map((r) => ({ ...r, args: JSON.parse(r.args_json), ok: !!r.ok, args_json: undefined }));
  const last = ctx.db.prepare("SELECT MAX(at) at, COUNT(*) n FROM mcp_calls").get() as { at: string | null; n: number };
  return { days: [...byDay].map(([date, count]) => ({ date, count })), by_tool: [...byTool].sort((a, b) => b[1] - a[1]).map(([tool, count]) => ({ tool, count })),
    total: rows.length, errors, all_time: last.n, last_at: last.at, recent };
}

const info = (ctx: Ctx) => ({ name: "x-cache", title: "X-Cache bookmarks", version: ctx.cfg.version });
const CAPABILITIES = { tools: { listChanged: false } };
/** The tools only change with an app update, so an agent may keep the list for an hour. */
const CACHE = { ttlMs: 3600_000, cacheScope: "private" };

type Answer = { result: Record<string, unknown> } | { error: RpcError };
const no = (code: number, message: string): Answer => ({ error: { code, message } });

/** What the versions share: the tools. */
async function common(ctx: Ctx, m: Rpc, by: Caller): Promise<Answer> {
  if (m.method === "tools/list") return { result: { tools: TOOLS.map(({ run, ...t }) => t) } };
  if (m.method !== "tools/call") return no(NO_METHOD, `Method not found: ${m.method}`);
  const t = TOOLS.find((x) => x.name === m.params?.name);
  if (!t) return no(INVALID_PARAMS, `Unknown tool: ${m.params?.name}`);
  const t0 = Date.now(), args = m.params?.arguments ?? {};
  try {
    const { args: checked, unknown } = parseArgs(t.name as ToolName, args);
    const out: ToolOut = await t.run(ctx, checked), pictures = out.pictures ?? [];
    const data = { ...lastSynced(ctx), ...(unknown.length ? { ignored_arguments: unknown } : {}), ...out.data };
    logCall(ctx, t.name, args, t0, by, { ok: true, out: data });
    return { result: { content: [{ type: "text", text: JSON.stringify(data) }, ...pictures.flatMap((p) => [{ type: "text", text: p.label }, { type: "image", data: p.data, mimeType: "image/jpeg" }])], structuredContent: data, isError: false } };
  } catch (e) {
    // expected problems say what to do; anything else is a bug: into the server log, not to the agent
    const known = e instanceof ToolInputError;
    if (!known) ctx.log.error(`mcp ${t.name} failed`, e);
    const text = known ? e.message : "Something went wrong inside X-Cache (see its log).";
    logCall(ctx, t.name, args, t0, by, { ok: false, error: known ? text : (e as Error).message });
    return { result: { content: [{ type: "text", text }], isError: true } };
  }
}

/** 2026-07-28: no handshake and no ping; every result says it is complete and who sent it. */
async function modern(ctx: Ctx, m: Rpc, by: Caller): Promise<Answer> {
  const a: Answer = m.method === "server/discover" ? { result: { supportedVersions: MCP_PROTOCOLS, capabilities: CAPABILITIES, instructions: INSTRUCTIONS } } : await common(ctx, m, by);
  if ("error" in a) return a;
  return { result: { resultType: "complete", ...a.result, ...(m.method === "tools/call" ? {} : CACHE), _meta: { [SERVER_INFO]: info(ctx) } } };
}

/** 2025-11-25 and before: agreed once with initialize. Nothing is remembered between requests, so there is no session id. */
async function legacy(ctx: Ctx, m: Rpc, by: Caller): Promise<Answer> {
  if (m.method === "initialize") {
    const asked = m.params?.protocolVersion;
    return { result: { protocolVersion: LEGACY.includes(asked) ? asked : LEGACY[0], capabilities: CAPABILITIES, serverInfo: info(ctx), instructions: INSTRUCTIONS } };
  }
  return m.method === "ping" ? { result: {} } : common(ctx, m, by);
}

/** Web pages have no business here, and a page elsewhere could be steered at this address (DNS rebinding): only the app's own address may send an Origin. Agents send none. */
function originOk(ctx: Ctx, origin: string | undefined) {
  if (origin === undefined) return true;
  const own = ctx.settings.get("public_base_url") || process.env.PUBLIC_BASE_URL || "";
  try { return !!own && new URL(own).origin === new URL(origin).origin; } catch { return false; }
}

export async function mcpPost(ctx: Ctx, c: Context) {
  const reply = (status: 200 | 400 | 401 | 403 | 404 | 500, id: Rpc["id"], a: Answer, headers?: Record<string, string>) => c.json({ jsonrpc: "2.0", id: id ?? null, ...a }, status, headers);
  if (!originOk(ctx, c.req.header("origin"))) return reply(403, null, no(INVALID_REQUEST, "Not from a web page"));
  if (!mcpOn(ctx)) return reply(404, null, no(INVALID_REQUEST, "MCP is off. Turn it on in X-Cache, Settings › MCP for agents."));
  const token = tokenFor(ctx, c.req.header("authorization"));
  if (!token) return reply(401, null, no(INVALID_REQUEST, "Unauthorized: this token isn't one of X-Cache's. Make one in Settings › MCP for agents."), { "WWW-Authenticate": 'Bearer realm="x-cache-mcp"' });
  let body: unknown;
  try { body = await c.req.json(); } catch { return reply(400, null, no(-32700, "Parse error")); }

  const agent = (c.req.header("user-agent") || "").slice(0, 120) || null;
  const isRpc = (m: any): m is Rpc => !!m && typeof m === "object" && typeof m.method === "string";
  const old = async (m: unknown) => {
    if (!isRpc(m)) return { jsonrpc: "2.0", id: null, ...no(INVALID_REQUEST, "Invalid request") };
    if (m.id === undefined) return null; // a notification (initialized, cancelled, …) gets no answer
    return { jsonrpc: "2.0", id: m.id, ...(await legacy(ctx, m, { client: agent, token: token.name })) };
  };
  if (Array.isArray(body) && !MODERN.includes(c.req.header("mcp-protocol-version") ?? "")) { // several at once: only 2025-03-26 had it
    const out = (await Promise.all(body.map(old))).filter(Boolean);
    return out.length ? c.json(out) : c.body(null, 202);
  }
  if (!isRpc(body)) return reply(400, null, no(INVALID_REQUEST, "Invalid request"));
  const v = readVersion((n) => c.req.header(n), body);
  if ("error" in v) return reply(400, body.id, v);
  if (body.id === undefined) return c.body(null, 202);
  if (!v.modern) return c.json(await old(body));
  if (typeof body.id !== "string" && !Number.isInteger(body.id)) return reply(400, null, no(INVALID_REQUEST, "id must be a string or a whole number"));
  const a = await modern(ctx, body, { client: v.client ?? agent, token: token.name });
  return reply("error" in a && a.error.code === NO_METHOD ? 404 : 200, body.id, a);
}
