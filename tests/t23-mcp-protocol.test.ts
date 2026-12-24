import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MCP_PROTOCOLS } from "../server/src/mcp/protocol.js";
import { setup, json, type T } from "./helpers.js";

let t: T, token = "";
beforeAll(async () => { t = await setup({ connect: false }); token = (await json(t, "POST", "/api/mcp/token", { name: "Laptop" })).body.token; });
afterAll(async () => { await t?.close(); });

const NOW = "2026-07-28", K = "io.modelcontextprotocol/";
const post = async (body: unknown, headers: Record<string, string> = {}, tk = token) => {
  const r = await t.app.request("http://127.0.0.1:8080/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(tk ? { Authorization: `Bearer ${tk}` } : {}), ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null, headers: r.headers };
};
/** A well-formed 2026-07-28 request; `over` bends the headers (null leaves one out), `meta` the _meta fields. */
const ask = (method: string, params: Record<string, unknown> = {}, over: Record<string, string | null> = {}, meta: Record<string, unknown> = {}) => {
  const h: Record<string, string | null> = { "MCP-Protocol-Version": NOW, "Mcp-Method": method, ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}), ...over };
  return post({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { [K + "protocolVersion"]: NOW, [K + "clientCapabilities"]: {}, [K + "clientInfo"]: { name: "tester", version: "3" }, ...meta } } }, Object.fromEntries(Object.entries(h).filter(([, v]) => v !== null)) as Record<string, string>);
};

describe("MCP 2026-07-28", () => {
  it("answers without a handshake: discover, list and call", async () => {
    const d = await ask("server/discover");
    expect(d.status).toBe(200);
    expect(d.body.result).toMatchObject({ resultType: "complete", supportedVersions: MCP_PROTOCOLS, capabilities: { tools: {} }, cacheScope: "private", _meta: { [K + "serverInfo"]: { name: "x-cache" } } });
    expect(d.body.result.ttlMs).toBeGreaterThan(0);
    expect(d.body.result.instructions).toMatch(/search_bookmarks/);
    const l = (await ask("tools/list")).body.result;
    expect(l).toMatchObject({ resultType: "complete", cacheScope: "private", ttlMs: 3600_000 });
    expect(l.tools.length).toBe(6);
    const c = await ask("tools/call", { name: "recent_bookmarks", arguments: { limit: 2, pictures: 0 } });
    expect(c.body.result).toMatchObject({ resultType: "complete", isError: false, structuredContent: { count: 2 } });
    expect(c.body.result.ttlMs).toBeUndefined(); // your posts are never cached
    expect((await ask("tools/call", { name: "recent_bookmarks", arguments: { since: "soon" } })).body.result).toMatchObject({ resultType: "complete", isError: true });
    expect((await json(t, "GET", "/api/mcp/usage")).body.recent[0]).toMatchObject({ client: "tester/3", token: "Laptop" });
  });

  it("a name that isn't plain text may come encoded", async () => {
    const enc = `=?base64?${Buffer.from("list_folders").toString("base64")}?=`;
    expect((await ask("tools/call", { name: "list_folders" }, { "Mcp-Name": enc })).status).toBe(200);
  });

  it("refuses what doesn't add up, with the codes the protocol gives", async () => {
    const bad = async (r: Promise<Awaited<ReturnType<typeof post>>>, status: number, code: number) => { const x = await r; expect([x.status, x.body.error.code]).toEqual([status, code]); return x.body; };
    await bad(ask("tools/list", {}, { "MCP-Protocol-Version": null }), 400, -32020);
    await bad(ask("tools/list", {}, { "MCP-Protocol-Version": "2025-11-25" }), 400, -32020);
    await bad(ask("tools/list", {}, { "Mcp-Method": null }), 400, -32020);
    await bad(ask("tools/list", {}, { "Mcp-Method": "tools/call" }), 400, -32020);
    await bad(ask("tools/call", { name: "list_tags" }, { "Mcp-Name": null }), 400, -32020);
    await bad(ask("tools/call", { name: "list_tags" }, { "Mcp-Name": "list_folders" }), 400, -32020);
    await bad(ask("tools/list", {}, {}, { [K + "clientCapabilities"]: undefined }), 400, -32602);
    await bad(ask("tools/list", {}, {}, { [K + "protocolVersion"]: undefined }), 400, -32602);
    const v = await bad(ask("tools/list", {}, { "MCP-Protocol-Version": "2031-01-01" }, { [K + "protocolVersion"]: "2031-01-01" }), 400, -32022);
    expect(v).toMatchObject({ id: 1, error: { data: { supported: MCP_PROTOCOLS, requested: "2031-01-01" } } });
    for (const gone of ["ping", "initialize", "subscriptions/listen", "resources/list"]) await bad(ask(gone), 404, -32601);
    expect((await ask("tools/call", { name: "move_bookmark" })).body.error.code).toBe(-32602);
    await bad(post([{ jsonrpc: "2.0", id: 1, method: "tools/list" }], { "MCP-Protocol-Version": NOW }), 400, -32600);
    await bad(post("{nope", {}), 400, -32700);
  });
});

describe("earlier versions", () => {
  it("initialize agrees on the version asked for, or the newest that has a handshake", async () => {
    const init = async (v: string) => (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: v, capabilities: {}, clientInfo: { name: "x", version: "1" } } })).body.result;
    for (const v of ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]) expect((await init(v)).protocolVersion).toBe(v);
    expect((await init(NOW)).protocolVersion).toBe("2025-11-25");
    expect((await init("1999-01-01")).protocolVersion).toBe("2025-11-25");
  });
  it("then goes on as before, with or without the version header; a version nobody knows is refused", async () => {
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    for (const h of [{}, { "MCP-Protocol-Version": "2025-06-18" }, { "MCP-Protocol-Version": "2025-11-25" }] as Record<string, string>[]) {
      const r = await post(list, h);
      expect(r.status).toBe(200);
      expect(Object.keys(r.body.result)).toEqual(["tools"]); // nothing of the new version in an old answer
    }
    const no = await post(list, { "MCP-Protocol-Version": "2025-99-99" });
    expect([no.status, no.body.error.code]).toEqual([400, -32022]);
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" })).body.result).toEqual({});
    const both = await post([list, { ...list, id: 2, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }]);
    expect(both.body.map((x: any) => x.id)).toEqual([1, 2]);
  });
});

describe("who may call", () => {
  it("web pages can't, except the app's own address", async () => {
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    // steered here by DNS: Host and Origin agree with each other, but not with the app
    for (const o of ["https://evil.example", "http://127.0.0.1:8080", "null"]) expect((await post(list, { Origin: o, Host: "evil.example" })).status).toBe(403);
    t.ctx.settings.set("public_base_url", "https://pi.example.ts.net:8445");
    expect((await post(list, { Origin: "https://pi.example.ts.net:8445" })).status).toBe(200);
    expect((await post(list, { Origin: "https://pi.example.ts.net" })).status).toBe(403);
    t.ctx.settings.set("public_base_url", "");
  });

  it("each agent has its own token; removing one leaves the rest", async () => {
    const add = (name?: string) => json(t, "POST", "/api/mcp/token", name === undefined ? undefined : { name });
    const phone = (await add("  Codex   box ")).body;
    expect(phone.name).toBe("Codex box");
    expect((await add("codex BOX")).status).toBe(409);
    expect((await add("x".repeat(41))).status).toBe(400);
    expect([(await add()).body.name, (await add()).body.name]).toEqual(["Agent 1", "Agent 2"]);
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    expect((await post(list, {}, phone.token)).status).toBe(200);
    expect((await post(list, { Authorization: `bearer ${phone.token}` }, "")).status).toBe(200); // the scheme's case doesn't matter
    const left = (await json(t, "DELETE", `/api/mcp/token/${phone.id}`)).body;
    expect(left.tokens.map((x: any) => x.name)).toEqual(["Laptop", "Agent 1", "Agent 2"]);
    expect((await post(list, {}, phone.token)).status).toBe(401);
    expect((await post(list)).status).toBe(200);
    expect((await json(t, "DELETE", "/api/mcp/token/nope")).status).toBe(404);
  });

  it("tokens are kept only as hashes and never shown again", async () => {
    const file = fs.readFileSync(path.join(t.dir, "secrets.json"), "utf8"), shown = JSON.stringify((await json(t, "GET", "/api/mcp")).body);
    const { hash } = JSON.parse(file).mcp_tokens[0];
    expect(file).not.toContain(token);
    for (const s of [token, hash]) expect(shown).not.toContain(s);
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, {}, hash)).status).toBe(401);
  });

  it("the token from before there were several goes on working until it is removed", async () => {
    t.ctx.secrets.setExtra("mcp_token", "xc_from_before");
    const list = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_tags" } };
    expect((await post(list, {}, "xc_from_before")).status).toBe(200);
    expect((await json(t, "GET", "/api/mcp")).body.tokens[0]).toMatchObject({ id: "first", name: "First token", last4: "fore", reads: 1 });
    await json(t, "DELETE", "/api/mcp/token/first");
    expect((await post(list, {}, "xc_from_before")).status).toBe(401);
    expect((await post(list)).status).toBe(200);
    expect((await json(t, "DELETE", "/api/mcp/token")).body).toMatchObject({ enabled: false, tokens: [] });
    expect((await post(list)).status).toBe(404);
  });
});
