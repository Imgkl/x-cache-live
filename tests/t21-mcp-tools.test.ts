import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setup, json, type T } from "./helpers.js";

let t: T, token: string;
beforeAll(async () => { t = await setup({ connect: false }); token = (await json(t, "POST", "/api/mcp/token")).body.token; });
afterAll(async () => { await t?.close(); });

const call = async (name: string, args: unknown = {}) => {
  const r = await t.app.request("http://127.0.0.1:8080/mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  return ((await r.json()) as any).result;
};
const data = async (name: string, args: unknown = {}) => { const r = await call(name, args); if (r.isError) throw new Error(r.content[0].text); return r.structuredContent; };
const err = async (name: string, args: unknown) => { const r = await call(name, args); expect(r.isError, JSON.stringify(args)).toBe(true); return r.content[0].text as string; };

describe("paging", () => {
  it("a whole folder can be read, each post once, newest save first", async () => {
    const f = (await data("list_folders")).folders.sort((a: any, b: any) => b.count - a.count)[0];
    expect(f.count).toBeGreaterThan(50);
    const ids: string[] = [];
    for (let offset: number | undefined = 0, n = 0; offset !== undefined; n++) {
      const p: any = await data("recent_bookmarks", { folder: f.slug, limit: 50, offset, pictures: 0 });
      expect(p.total).toBe(f.count);
      ids.push(...p.results.map((r: any) => r.id)); offset = p.next_offset;
      expect(n).toBeLessThan(10);
    }
    const want = t.ctx.db.prepare("SELECT id FROM items WHERE folder_slug=? AND status='active' AND state!='to_sort' ORDER BY save_seq DESC").all(f.slug).map((r: any) => r.id);
    expect(ids).toEqual(want);
  });
  it("says when more was asked for than a call gives, and when the offset is past the end", async () => {
    const p = await data("recent_bookmarks", { limit: 150, pictures: 0 });
    expect(p).toMatchObject({ count: 50, next_offset: 50 });
    expect(p.note).toMatch(/limit is 50 per call.*offset 50/);
    expect((await data("recent_bookmarks", { offset: 99999 })).note).toMatch(/past the end/);
  });
  it("search pages through the same ranking", async () => {
    const all = await data("search_bookmarks", { query: "flutter", limit: 20, pictures: 0 }), second = await data("search_bookmarks", { query: "flutter", limit: 10, offset: 10, pictures: 0 });
    expect(second.results.map((r: any) => r.id)).toEqual(all.results.slice(10, 20).map((r: any) => r.id));
  });
});

describe("several posts in one call", () => {
  it("takes ids and URLs, keeps the order, names the ones it doesn't have", async () => {
    const r = (await data("recent_bookmarks", { limit: 3, pictures: 0 })).results;
    const g = await data("get_bookmarks", { ids: [r[2].id, r[0].url, "123", r[2].id] });
    expect(g.results.map((x: any) => x.id)).toEqual([r[2].id, r[0].id]);
    expect(g.not_found).toEqual(["123"]);
    const one = await data("get_bookmark", { id: r[0].id, pictures: 0 });
    expect(g.results[1]).toMatchObject({ text: one.text, folder: one.folder, why_this_folder: one.why_this_folder });
    const pics = await call("get_bookmarks", { ids: (await data("search_bookmarks", { query: "flutter", pictures: 0 })).results.filter((x: any) => x.pictures).slice(0, 3).map((x: any) => x.id), pictures: 2 });
    expect(pics.content.filter((c: any) => c.type === "image").length).toBe(2);
  });
});

describe("bad input says what to send", () => {
  it.each([
    ["search_bookmarks", {}, /query is missing/],
    ["search_bookmarks", { query: "  " }, /query is missing/],
    ["search_bookmarks", { query: "x", mode: "fuzzy" }, /mode must be auto, keyword or semantic/],
    ["recent_bookmarks", { since: "last week" }, /since must be a date like \d{4}-\d\d-\d\d.*not "last week"/],
    ["recent_bookmarks", { until: "2026-02-31" }, /until must be a date/],
    ["recent_bookmarks", { since: "2026-11-05", until: "2026-10-01" }, /since \(2026-11-05\) is after until/],
    ["recent_bookmarks", { limit: "abc" }, /limit must be a whole number/],
    ["recent_bookmarks", { limit: 0 }, /limit must be 1 or more/],
    ["recent_bookmarks", { folder: "Nope" }, /Unknown folder "Nope"\. The folders are: .*Flutter/],
    ["recent_bookmarks", { tag: "nope" }, /Unknown tag "nope"/],
    ["get_bookmark", {}, /Give an id or an x\.com status URL/],
    ["get_bookmark", { id: 2100000000000000001 }, /as text in quotes/],
    ["get_bookmark", { url: "https://x.com/someone" }, /isn't a post id/],
    ["get_bookmarks", { ids: [] }, /ids is empty/],
    ["get_bookmarks", { ids: Array(26).fill("1") }, /At most 25/],
    ["list_folders", [1], /arguments must be an object/],
  ])("%s %j", async (tool, args, msg) => { expect(await err(tool, args)).toMatch(msg); });

  it("what's clear enough is accepted: numbers as text, empty strings, #tags, unknown extras named", async () => {
    expect((await data("recent_bookmarks", { limit: "3", folder: "", since: null })).count).toBe(3);
    const tag = (await data("list_tags")).tags[0].tag;
    expect((await data("recent_bookmarks", { tag: `#${tag.toUpperCase()}`, limit: 1 })).count).toBe(1);
    expect((await data("list_tags", { sort: "az" })).ignored_arguments).toEqual(["sort"]);
  });
  it("a bug inside doesn't leak its message", async () => {
    const real = t.ctx.db.prepare.bind(t.ctx.db);
    (t.ctx.db as any).prepare = (sql: string) => { if (sql.includes("FROM folders WHERE active=1 ORDER BY position")) throw new Error("SQLITE secret detail"); return real(sql); };
    const text = await err("list_folders", {});
    (t.ctx.db as any).prepare = real;
    expect(text).toMatch(/Something went wrong inside X-Cache/);
  });
});

describe("dates", () => {
  it("every answer says when the library was last synced", async () => {
    t.ctx.settings.set("last_refresh_at", new Date(Date.now() - 10.5 * 86400_000).toISOString());
    for (const [n, a] of [["list_folders", {}], ["list_tags", {}], ["recent_bookmarks", {}], ["search_bookmarks", { query: "flutter" }]] as const)
      expect((await data(n, a)).last_synced).toMatchObject({ ago: "10 days ago" });
    t.ctx.settings.set("last_refresh_at", new Date(Date.now() - 3600_000).toISOString());
    expect((await data("list_tags")).last_synced.ago).toBe("1 hour ago");
  });
  it("imported posts have no known save date; the ones synced since do", async () => {
    const [a, b] = (await data("recent_bookmarks", { limit: 2 })).results;
    expect(a.saved_at).toBe("unknown");
    t.ctx.db.prepare("UPDATE items SET source='sync', ingested_at='2026-12-01T00:00:00.000Z' WHERE id=?").run(b.id); t.ctx.settings.touch();
    const again = (await data("recent_bookmarks", { limit: 2 })).results;
    expect(again.map((r: any) => [r.id, r.saved_at])).toEqual([[a.id, "unknown"], [b.id, "2026-12-01T00:00:00.000Z"]]);
    expect((await data("get_bookmark", { id: b.id })).saved_at).toBe("2026-12-01T00:00:00.000Z");
  });
  it("since and until are inclusive days", async () => {
    const day = (await data("recent_bookmarks", { limit: 1 })).results[0].posted_at.slice(0, 10);
    const r = await data("recent_bookmarks", { since: day, until: day, limit: 50 });
    expect(r.count).toBeGreaterThan(0);
    expect(r.results.every((x: any) => x.posted_at.startsWith(day))).toBe(true);
  });
});
