/** First-time setup: what the flow is told, bringing in a few first and the rest later, the folder choice, and older libraries never seeing it. */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { setup, json, req, runJob, cfgFor, type T } from "./helpers.js";
import { createContext } from "../server/src/context.js";
import { samplePosts } from "../mocks/sample.js";
import { loadTaxonomy } from "../server/src/taxonomy.js";
import { addressHelp, estimate, timeLeft } from "../web/src/lib/setup.js";

let t: T;
afterEach(async () => { await t?.close(); });
const NEW = { seedDir: null, configDefaultsDir: path.resolve("config") };
const start = (connect = true) => setup({ connect, seedSetup: false, over: NEW });
const POSTS = samplePosts().filter((p) => p.raw.__typename === "Tweet" && ["flutter-dart", "fonts-type", "misc"].includes(p.folder)).map((p) => p.id);
const n = (sql: string) => (t.ctx.db.prepare(sql).get() as any).n;
const flow = async () => (await json(t, "GET", "/api/status")).body.setup;
const wall = () => (t.ctx.db.prepare("SELECT id FROM items WHERE status!='archived' ORDER BY save_seq DESC").all() as { id: string }[]).map((r) => r.id);
/** The library after each saved post, so the order can be checked while a run is going. */
const watch = () => { const seen: string[][] = []; t.ctx.bus.on((e) => { if (e.type === "item.added") seen.push(wall()); }); return seen; };
const inOrder = (ids: string[]) => t.mock.state.bookmarks.filter((id) => ids.includes(id));

describe("first-time setup", () => {
  it("is open on a new install, can be put off, and is over when closed", async () => {
    t = await start(false);
    expect(await flow()).toEqual({ folders: false, skipped: false, import: null, front: true });
    expect((await json(t, "GET", "/api/auth/me")).body.setup).toBe(true);
    expect((await json(t, "POST", "/api/setup/skip")).status).toBe(200);
    expect(await flow()).toMatchObject({ skipped: true, front: false });
    expect((await json(t, "GET", "/api/auth/me")).body.setup).toBe(false);
    expect((await json(t, "POST", "/api/setup/close")).status).toBe(200);
    expect(await flow()).toBeNull();
    // closed for good: not reopened by a restart, a skip or a folder choice
    t.ctx.db.close();
    t.ctx = createContext(cfgFor(t.dir, t.mock.url, NEW), { quietLog: true });
    expect(t.ctx.settings.get("setup")).toBeNull();
  });

  it("never shows for a library that already has posts", async () => {
    t = await setup();
    expect(await flow()).toBeNull();
    expect((await json(t, "GET", "/api/auth/me")).body.setup).toBe(false);
    for (const [m, p, b] of [["POST", "/api/setup/skip"], ["PUT", "/api/setup/folders", { keep: ["misc"], add: [] }]] as const) expect((await json(t, m, p, b)).status, p).toBe(409);
    expect((await json(t, "GET", "/api/folders")).body.length).toBeGreaterThan(10);
  });

  it("brings in the latest few, then the rest underneath, each post in its place as soon as it is saved", async () => {
    t = await start();
    t.mock.state.bookmarks = POSTS.slice(0, 30);
    const seen = watch();
    const first = await runJob(t, "POST", "/api/sync/fetch-all", { limit: 12 });
    expect(first).toMatchObject({ status: "ok", stats: { new: 12, pages: 1, x_seen: 12, more: true, window_complete: false, removed_flagged: 0 } });
    expect(wall()).toEqual(t.mock.state.bookmarks.slice(0, 12));
    expect(await flow()).toMatchObject({ front: false, import: { status: "ok", limit: 12, more: true } });

    const rest = await runJob(t, "POST", "/api/sync/fetch-all");
    expect(rest).toMatchObject({ status: "ok", stats: { new: 18, more: false, window_complete: true, removed_flagged: 0 } });
    expect(wall()).toEqual(t.mock.state.bookmarks);
    expect(await flow()).toMatchObject({ import: { limit: null, more: false } });
    expect(seen).toHaveLength(30);
    for (const s of seen) expect(s).toEqual(inOrder(s));
  });

  it("asks X for no more than the limit, over several pages", async () => {
    t = await start();
    t.mock.state.bookmarks = samplePosts().slice(0, 260).map((p) => p.id);
    t.mock.state.faults["openai.responses"] = [{ status: 401, times: 9 }]; // only the reading matters here
    await runJob(t, "POST", "/api/sync/fetch-all", { limit: 150 });
    const pages = t.mock.state.calls.filter((c) => c.route === "x.bookmarks" && !new URL(c.url!).searchParams.has("expansions")).map((c) => new URL(c.url!).searchParams.get("max_results"));
    expect(pages.slice(0, 2)).toEqual(["100", "50"]);
    for (const limit of [0, 801, 1.5]) expect((await json(t, "POST", "/api/sync/fetch-all", { limit })).status).toBe(400);
  });

  it("stopping halfway keeps the order, says why, and the same button goes on from there", async () => {
    t = await start();
    t.mock.state.bookmarks = POSTS.slice(0, 24);
    await runJob(t, "POST", "/api/sync/fetch-all", { limit: 8 });
    let saved = 0;
    const off = t.ctx.bus.on((e) => { if (e.type === "item.added" && ++saved === 5) t.mock.state.faults["openai.responses"] = [{ status: 401, times: 60 }]; });
    const cut = await runJob(t, "POST", "/api/sync/fetch-all");
    off();
    expect(cut).toMatchObject({ status: "failed", error: expect.stringMatching(/OpenAI/i) });
    const got = wall();
    expect(got.length).toBeGreaterThanOrEqual(13);
    expect(got.length).toBeLessThan(24);
    expect(got).toEqual(inOrder(got)); // the older ones that made it are below the first eight, not on top
    expect(await flow()).toMatchObject({ front: false, import: { status: "failed", error: cut.error } });
    t.mock.state.faults = {};
    expect(await runJob(t, "POST", "/api/sync/fetch-all")).toMatchObject({ status: "ok", stats: { new: 24 - got.length, more: false } });
    expect(wall()).toEqual(t.mock.state.bookmarks);
    // a new save still goes on top
    const [id] = t.mock.addNew(1);
    await runJob(t, "POST", "/api/sync/refresh");
    expect(wall()[0]).toBe(id);
  });

  it("with nothing brought in, a failed start leads back to the setup page with the reason", async () => {
    t = await start();
    await json(t, "POST", "/api/setup/skip"); // put off, then tried after all
    t.mock.state.faults["x.bookmarks"] = [{ status: 402, body: { title: "CreditsDepleted" } }];
    const run = await runJob(t, "POST", "/api/sync/fetch-all", { limit: 50 });
    expect(run.status).toBe("failed");
    expect(await flow()).toMatchObject({ front: true, import: { status: "failed", error: run.error, limit: 50 } });
    t.mock.state.faults["x.bookmarks"] = [{ status: 429, body: { title: "Too Many Requests" } }];
    expect((await runJob(t, "POST", "/api/sync/fetch-all", { limit: 50 })).status).toBe("partial");
    expect(await flow()).toMatchObject({ front: true, import: { status: "failed", error: expect.stringMatching(/^X rate limit/) } });
    // no bookmarks at all is an answer, not a failure
    t.mock.state.bookmarks = [];
    expect((await runJob(t, "POST", "/api/sync/fetch-all", { limit: 50 })).status).toBe("ok");
    expect(await flow()).toMatchObject({ front: false, import: { status: "ok", more: false } });
  });

  it("a limited fetch only marks posts removed on X when it read past them", async () => {
    t = await setup();
    const b = t.mock.state.bookmarks, inside = b[5], beyond = b[300];
    t.mock.state.bookmarks = b.filter((x) => x !== inside && x !== beyond);
    const run = await runJob(t, "POST", "/api/sync/fetch-all", { limit: 40 });
    expect(run.stats).toMatchObject({ new: 0, more: true, removed_flagged: 1 });
    expect((t.ctx.db.prepare("SELECT id FROM items WHERE status='removed_on_x'").all() as any[]).map((r) => r.id)).toEqual([inside]);
  });

  it("the folder choice switches folders off, adds new ones in one go, and tells the guide", async () => {
    t = await start(false);
    const list = (await json(t, "GET", "/api/setup/folders")).body;
    expect(list).toHaveLength(15);
    expect(list.at(-1)).toMatchObject({ slug: "misc", on: true, fixed: true });
    expect(list[0]).toMatchObject({ slug: "ai-agents", name: "AI", on: true, added: false, fixed: false, typical: expect.stringContaining("Codex") });
    const guide = fs.readFileSync(t.ctx.paths.guide, "utf8");
    const on = () => loadTaxonomy(t.ctx.db, 1).folders.map((f) => f.name);

    // keeping everything changes nothing but the step
    expect((await json(t, "PUT", "/api/setup/folders", { keep: list.map((f: any) => f.slug) })).status).toBe(200);
    expect(t.ctx.settings.get("taxonomy_version")).toBe(1);
    expect(await flow()).toMatchObject({ folders: true });

    const keep = ["ai-agents", "ui-design-inspo", "web-frontend"];
    const r = (await json(t, "PUT", "/api/setup/folders", { keep, add: [{ name: "Cooking", description: "Recipes and kitchen tips" }, { name: "Travel", description: "Places to go" }] })).body;
    expect(on()).toEqual(["AI", "Design", "Web / frontend", "Misc", "Cooking", "Travel"]);
    expect(t.ctx.settings.get("taxonomy_version")).toBe(2);
    expect(fs.readFileSync(t.ctx.paths.taxonomy, "utf8")).toContain("Cooking");
    const g2 = fs.readFileSync(t.ctx.paths.guide, "utf8");
    expect(g2.startsWith(guide.trimEnd())).toBe(true);
    expect(g2).toMatch(/These don't exist here: AI images, Flutter \/ Dart, .*Engineering\. Something about one of them/);
    expect(g2).toContain("- **Cooking**: Recipes and kitchen tips\n- **Travel**: Places to go\n"); // the guide wins over descriptions, so it has to know them
    expect((await json(t, "GET", "/api/data")).body.folders.map((f: any) => f.name)).toEqual(expect.arrayContaining(["Cooking", "Travel"]));

    // changing one's mind: an added folder goes, a shipped one comes back
    expect(r.filter((f: any) => f.added)).toHaveLength(2);
    const travel = r.find((f: any) => f.name === "Travel").slug;
    expect((await json(t, "PUT", "/api/setup/folders", { keep: [...list.map((f: any) => f.slug), travel] })).body).toHaveLength(16);
    expect(on()).toContain("Fonts");
    expect(on()).not.toContain("Cooking");
    const g3 = fs.readFileSync(t.ctx.paths.guide, "utf8");
    expect(g3).toMatch(/\*\*Travel\*\*/);
    expect(g3).not.toMatch(/Cooking|don't exist here/);
    expect(g3.match(/## Changes to the folders above/g)).toHaveLength(1);
    // back to the shipped list: the guide is the shipped one again
    await json(t, "PUT", "/api/setup/folders", { keep: list.map((f: any) => f.slug) });
    expect(fs.readFileSync(t.ctx.paths.guide, "utf8")).toBe(guide.trimEnd() + "\n");

    for (const bad of [{ keep: [] }, { keep: ["misc"] }, { keep, add: [{ name: "design", description: "twice" }] }, { keep, add: [{ name: "", description: "x" }] }])
      expect((await json(t, "PUT", "/api/setup/folders", bad)).status, JSON.stringify(bad)).toBe(400);
    expect(on()).toContain("Fonts"); // a refused choice changes nothing
  });

  it("posts go into the chosen folders, and the choice is closed once there are some", async () => {
    t = await start();
    t.mock.state.bookmarks = POSTS.slice(0, 10);
    await json(t, "PUT", "/api/setup/folders", { keep: ["flutter-dart", "ui-design-inspo"], add: [{ name: "Type", description: "Fonts and typography" }] });
    expect((await runJob(t, "POST", "/api/sync/fetch-all", { limit: 50 })).status).toBe("ok");
    const filed = (t.ctx.db.prepare("SELECT folder_slug s FROM items WHERE state='filed'").all() as any[]).map((r) => r.s);
    expect(filed.length).toBeGreaterThan(5);
    for (const s of filed) expect(["flutter-dart", "ui-design-inspo", "type", "misc"]).toContain(s);
    // one that fits none of the chosen folders waits in To sort instead of going to a switched-off one
    expect(n("SELECT COUNT(*) n FROM items WHERE state='to_sort' AND folder_slug IS NOT NULL")).toBe(0);
    expect((await json(t, "PUT", "/api/setup/folders", { keep: ["ai-agents"] })).body.error).toBe("has_posts");
  });

  it("connecting X from the setup page comes back to it, from Settings to Settings", async () => {
    t = await start(false);
    const go = async (from: string, cancel = false) => {
      const loc = new URL((await req(t, "GET", `/auth/x/start${from}`)).headers.get("location")!);
      const q = cancel ? `?error=access_denied&state=${loc.searchParams.get("state")}` : new URL((await fetch(loc, { redirect: "manual" })).headers.get("location")!).search;
      return (await req(t, "GET", `/auth/x/callback${q}`)).headers.get("location");
    };
    expect(await go("?from=setup", true)).toMatch(/^\/#setup\?x_error=You%20cancelled/);
    expect(await go("?from=setup")).toBe("/#setup?x=connected");
    expect(await go("")).toBe("/#settings?x=connected");
    expect(await go("?from=https://evil.example")).toBe("/#settings?x=connected");
    t.ctx.secrets.delete("x_client_id");
    expect((await req(t, "GET", "/auth/x/start?from=setup")).headers.get("location")).toMatch(/^\/#setup\?x_error=Add%20your/);
  });

  it("says what an import takes, how long is left, and when X may not come back to this address", () => {
    expect([50, 200, 800].map(estimate).map((e) => [e.minutes, +e.usd.toFixed(2)])).toEqual([[2, 0.3], [6, 1.2], [22, 4.8]]);
    expect(timeLeft(0, 50, null, 0)).toBe("about 1 minute left");
    expect(timeLeft(20, 200, { at: 0, done: 0 }, 60_000)).toBe("about 9 minutes left"); // 3 s each, as measured
    expect(timeLeft(195, 200, { at: 0, done: 0 }, 60_000)).toBe("less than a minute left");
    expect(addressHelp("https://pi.tail1234.ts.net")).toBeNull();
    expect(addressHelp("http://127.0.0.1:8080")).toBeNull();
    expect(addressHelp("http://localhost:8080")).toEqual({ kind: "localhost", open: "http://127.0.0.1:8080" });
    expect(addressHelp("http://192.168.1.10:1030")).toMatchObject({ kind: "plain", open: "http://127.0.0.1:1030", tunnel: "ssh -N -L 1030:192.168.1.10:1030 you@192.168.1.10" });
  });
});
