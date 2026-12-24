import { afterAll, describe, expect, it } from "vitest";
import { setup, json, type T } from "./helpers.js";
import { indexItems, keywordSearch, rankResults, snippetFor } from "../web/src/lib/search.js";
import { indexItems as serverIndex } from "../server/src/searchCore.js";

let t: T;
afterAll(async () => { await t?.close(); });

const item = (id: string, text: string, extra: any = {}) => ({
  id, url: "", saved: Number(id), folder: "ai", status: "ok", author: { name: "Ann Lee", handle: "annlee", avatar: null, verified: null },
  segments: [{ t: "text", v: text }], media: [], counts: { likes: 0 }, tags: [], year: "2026", ...extra,
}) as any;
const items = [
  item("1", "Claude Code now has hooks for every tool call"),
  item("2", "A free shader playground for WebGPU", { tags: ["Motion"] }),
  item("3", "The maintenance plan for our servers"),
  item("4", "Short thread", { card: { title: "Figma plugin for mesh gradients", domain: "figma.com" } }),
  item("5", "Code review tips from Claude", { author: { name: "Bo", handle: "bodev", avatar: null, verified: null } }),
];
const docs = indexItems(items, [{ slug: "ai", name: "AI", description: "", count: 5, design: false, hue: 0 }]);
const ids = (q: string) => keywordSearch(docs, q).hits.map((h) => h.item.id);

describe("keyword search", () => {
  it("needs every word; the exact phrase ranks first", () => {
    expect(ids("claude code")).toEqual(["1", "5"]);
  });
  it("matches prefixes, one typo, link cards and tags", () => {
    expect(ids("shad")).toEqual(["2"]);
    expect(ids("shadr")).toEqual(["2"]);
    expect(ids("mesh gradient")).toEqual(["4"]);
    expect(ids("motion")).toEqual(["2"]);
  });
  it("short words match whole words only, and snippets don't mark them inside words", () => {
    expect(ids("ai").length).toBe(5); // the folder is AI
    expect(ids("pl")).toEqual([]);
    expect(snippetFor(items[2], ["ai"])).toBe("The maintenance plan for our servers");
  });
  it("@name narrows to the author", () => {
    expect(ids("@bod")).toEqual(["5"]);
    expect(ids("@annlee code")).toEqual(["1"]);
  });
  it("falls back to most of the words when nothing has all", () => {
    const r = keywordSearch(docs, "claude code hooks zebra");
    expect(r.hits[0]).toMatchObject({ partial: true });
    expect(r.hits[0].item.id).toBe("1");
  });
});

describe("whole words over fragments, rare words over common ones", () => {
  const some = [
    item("1", "Install skills from these experts: Paula Hudson", { author: { name: "Paula Hudson", handle: "hudson_demo", avatar: null, verified: null } }),
    item("2", "Use this instead of a paid app", { caption: "A product mockup of a laptop with a volume HUD" }),
    item("3", "App design tips for a nice app design"),
    item("4", "Remotion launch video breakdown"),
    ...Array.from({ length: 20 }, (_, i) => item(String(10 + i), `Another app design, number ${i}`)),
  ];
  const d = indexItems(some, []);
  it("HUD the word beats Hudson the name", () => {
    expect(keywordSearch(d, "HUD").hits.map((h) => h.item.id)).toEqual(["2", "1"]);
    expect(keywordSearch(d, "hudson").hits.map((h) => h.item.id)).toEqual(["1"]);
  });
  it("a long query is helped by its rare words, not its common ones", () => {
    const { hits, near } = keywordSearch(d, "remotion app design explainer film");
    expect(near[0].item.id).toBe("4");
    const rel = { available: true, top: 0.7, cut: 0.6, results: [{ id: "3", score: 0.66 }, { id: "4", score: 0.65 }] };
    expect(rankResults(hits, rel, some, near)[0].item.id).toBe("4");
  });
  it("the web app and the server run the same code", () => expect(serverIndex).toBe(indexItems));
});

describe("ranking", () => {
  it("filler words are left to meaning; meaning ranks, a full word match boosts", () => {
    expect(ids("how do I find a shader")).toEqual(["2"]);
    const rel = { available: true, top: 0.7, cut: 0.6, results: [{ id: "3", score: 0.7 }, { id: "1", score: 0.62 }] };
    const r = rankResults(keywordSearch(docs, "claude code").hits, rel, items).map((x) => x.item.id);
    expect(r[0]).toBe("1"); // meaning + words
    expect(r).toContain("3"); // meaning only
    expect(r).toContain("5"); // words only
    expect(rankResults(keywordSearch(docs, "claude code").hits, null, items).map((x) => x.item.id)).toEqual(["1", "5"]);
  });
});

describe("search by meaning", () => {
  it("returns stored-embedding neighbours for a query, nothing for one letter", async () => {
    t = await setup({ connect: false });
    const r = await json(t, "GET", "/api/search/related?q=design%20tools");
    expect(r.status).toBe(200);
    expect(r.body.available).toBe(true);
    expect(r.body.results.length).toBeGreaterThan(0);
    expect(r.body.results.length).toBeLessThanOrEqual(40);
    expect(r.body.top).toBeGreaterThanOrEqual(r.body.cut);
    expect((await json(t, "GET", "/api/search/related?q=a")).body.results).toEqual([]);
  });
});
