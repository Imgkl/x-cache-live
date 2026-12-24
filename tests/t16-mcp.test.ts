import sharp from "sharp";
import { indexItems, keywordSearch, rankResults, type SearchItem } from "../server/src/searchCore.js";
import { afterAll, describe, expect, it } from "vitest";
import { setup, json, req, type T } from "./helpers.js";

let t: T;
afterAll(async () => { await t?.close(); });

const rpc = async (token: string | null, body: unknown) => {
  const r = await t.app.request("http://127.0.0.1:8080/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};
const call = async (token: string, name: string, args: unknown = {}) => (await rpc(token, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } })).body.result;

describe("read-only MCP", () => {
  it("off until a token exists; token required; works without the browser CSRF header", async () => {
    t = await setup({ connect: false });
    expect((await rpc(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).status).toBe(404);
    const g = await json(t, "POST", "/api/mcp/token");
    expect(g.body.token).toMatch(/^xc_/);
    expect((await json(t, "GET", "/api/mcp")).body).toMatchObject({ enabled: true, tokens: [{ name: "Agent 1", last4: g.body.token.slice(-4), reads: 0 }] });
    expect((await rpc(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).status).toBe(401);
    expect((await rpc("xc_wrong", { jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).status).toBe(401);
    const init = await rpc(g.body.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    expect(init.status).toBe(200);
    expect(init.body.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "x-cache" }, capabilities: { tools: {} } });
    expect((await rpc(g.body.token, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    (globalThis as any).TOKEN = g.body.token;
  });

  it("lists its read-only tools and answers each", async () => {
    const tk = (globalThis as any).TOKEN as string;
    const list = (await rpc(tk, { jsonrpc: "2.0", id: 2, method: "tools/list" })).body.result.tools;
    expect(list.map((x: any) => x.name).sort()).toEqual(["get_bookmark", "get_bookmarks", "list_folders", "list_tags", "recent_bookmarks", "search_bookmarks"]);
    expect(list.every((x: any) => x.annotations.readOnlyHint === true && x.annotations.destructiveHint === false)).toBe(true);

    const folders = await call(tk, "list_folders");
    expect(folders.isError).toBe(false);
    expect(folders.structuredContent.folders.find((f: any) => f.slug === "flutter-dart").count).toBeGreaterThan(10);
    expect((await call(tk, "list_tags")).structuredContent.tags.length).toBeGreaterThan(3);

    const recent = (await call(tk, "recent_bookmarks", { folder: "Flutter / Dart", limit: 3 })).structuredContent;
    expect(recent.count).toBe(3);
    expect(recent.results.every((r: any) => r.folder === "Flutter / Dart")).toBe(true);

    const s = (await call(tk, "search_bookmarks", { query: "flutter animation", limit: 5 })).structuredContent;
    expect(s.results.length).toBe(5);
    expect(s.mode).toBe("keyword+semantic");
    const kw = (await call(tk, "search_bookmarks", { query: "flutter", mode: "keyword", limit: 5 })).structuredContent;
    expect(kw.mode).toBe("keyword");
    expect(kw.results.every((r: any) => r.score > 0)).toBe(true);

    const one = (await call(tk, "get_bookmark", { url: s.results[0].url })).structuredContent;
    expect(one.id).toBe(s.results[0].id);
    expect(typeof one.text).toBe("string");
    expect(one.folder).toBeTruthy();

    const bad = await call(tk, "get_bookmark", { id: "1" });
    expect(bad.isError).toBe(true);
    const badFolder = await call(tk, "recent_bookmarks", { folder: "Nope" });
    expect(badFolder.isError).toBe(true);
    expect((await rpc(tk, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "move_bookmark" } })).body.error.code).toBe(-32602);
  });

  it("search: same engine as the web app, weak matches dropped, no padding up to the limit", async () => {
    const tk = (globalThis as any).TOKEN as string;
    const s = (await call(tk, "search_bookmarks", { query: "flutter animation", limit: 50, pictures: 0 })).structuredContent;
    expect(s.count).toBe(Math.min(50, s.total));
    expect(s.total).toBeLessThan(150);
    // what the browser does with the same query: its own copy of the library, the shared engine, the same meaning scores
    const data = (await json(t, "GET", "/api/data")).body, rel = (await json(t, "GET", "/api/search/related?q=flutter%20animation")).body;
    const k = keywordSearch(indexItems(data.items as SearchItem[], data.folders), "flutter animation");
    const web = rankResults(k.hits, rel, data.items as SearchItem[], k.near).map((x) => x.item.id);
    expect(s.results.slice(0, 10).filter((x: any) => web.slice(0, 12).includes(x.id)).length).toBeGreaterThanOrEqual(9);
    const off = (await call(tk, "search_bookmarks", { query: "zzxxy qwvrt" })).structuredContent;
    expect(off).toMatchObject({ total: 0, count: 0, results: [] });
    expect(off.note).toMatch(/Nothing in the library is close/);
    // Gemini down: words still work, and the answer says so
    t.mock.state.faults["gemini.embed"] = [{ status: 500, times: 50 }];
    const down = (await call(tk, "search_bookmarks", { query: "flutter widgets", limit: 3 })).structuredContent;
    expect(down).toMatchObject({ mode: "keyword", count: 3 });
    expect(down.note).toMatch(/words only/);
    t.mock.state.faults["gemini.embed"] = [];
  });

  it("pictures: small ones with a search, larger ones with a post, numbered to match the JSON", async () => {
    const tk = (globalThis as any).TOKEN as string;
    const res = await call(tk, "search_bookmarks", { query: "flutter", limit: 10, pictures: 3 });
    const images = res.content.filter((c: any) => c.type === "image");
    expect(images.length).toBe(3);
    expect(res.structuredContent.results.filter((x: any) => x.picture).map((x: any) => x.picture)).toEqual([1, 2, 3]);
    const withPic = res.structuredContent.results.find((x: any) => x.picture === 1);
    expect(res.content.find((c: any) => c.type === "text" && c.text.startsWith("Picture 1:")).text).toContain(withPic.id);
    const small = await sharp(Buffer.from(images[0].data, "base64")).metadata();
    expect(small.format).toBe("jpeg");
    expect(Math.max(small.width!, small.height!)).toBeLessThanOrEqual(512);
    expect((await call(tk, "search_bookmarks", { query: "flutter", pictures: 0 })).content.length).toBe(1);
    const one = await call(tk, "get_bookmark", { id: withPic.id });
    expect(one.structuredContent.pictures_attached).toBe(one.content.filter((c: any) => c.type === "image").length);
    expect(one.structuredContent.pictures_attached).toBeGreaterThan(0);
  });

  it("every tool call is logged for the usage graph", async () => {
    const u = (await json(t, "GET", "/api/mcp/usage")).body;
    expect(u.days.length).toBe(30);
    expect(u.total).toBe(14); // the unknown tool is rejected before it counts as a read
    expect(u.days[u.days.length - 1].count).toBe(u.total);
    expect(u.by_tool.find((x: any) => x.tool === "search_bookmarks").count).toBe(7);
    expect(u.errors).toBe(2);
    const s = u.recent.filter((r: any) => r.tool === "search_bookmarks").at(-1);
    expect(s.args.query).toMatch(/flutter/);
    expect(s.results).toBe(5);
    expect(u.recent.find((r: any) => r.tool === "get_bookmark" && r.ok).results).toBe(1);
    expect(u.recent.find((r: any) => !r.ok).error).toBeTruthy();
  });

  it("nothing changes in the library; turning it off revokes the token", async () => {
    const tk = (globalThis as any).TOKEN as string;
    const before = t.ctx.db.prepare("SELECT COUNT(*) n, SUM(length(folder_slug)) f FROM items").get();
    await call(tk, "search_bookmarks", { query: "design" });
    expect(t.ctx.db.prepare("SELECT COUNT(*) n, SUM(length(folder_slug)) f FROM items").get()).toEqual(before);
    expect((await json(t, "DELETE", "/api/mcp/token")).status).toBe(200);
    expect((await rpc(tk, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(404);
    expect((await req(t, "GET", "/mcp")).status).toBe(405);
  });
});
