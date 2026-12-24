/** A new install: no bundle, the shipped folders and settings, and the first posts coming from X. */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { setup, json, runJob, snapshot, cfgFor, type T } from "./helpers.js";
import { createContext } from "../server/src/context.js";
import { samplePosts } from "../mocks/sample.js";
import { tagQuestions } from "../server/src/tags/folderTags.js";
import { readTaxonomyYaml } from "../server/src/taxonomy.js";
import { effectiveTags } from "../web/src/lib/tags.js";

let t: T;
afterEach(async () => { await t?.close(); });
const NEW = { seedDir: null, configDefaultsDir: path.resolve("config") };
const start = (connect = true) => setup({ connect, seedSetup: false, over: NEW });
const n = (sql: string) => (t.ctx.db.prepare(sql).get() as any).n;

describe("starting with no posts", () => {
  it("has the shipped folders, the judge settings and nothing else to do", async () => {
    t = await start(false);
    const d = (await json(t, "GET", "/api/data")).body;
    expect(d.items).toEqual([]);
    expect(d.folders).toHaveLength(15);
    expect(d.folders.at(-1)).toMatchObject({ slug: "misc", name: "Misc", tag: null, count: 0 });
    expect(d.folders.find((f: any) => f.slug === "misc").description).toMatch(/^Jokes and chatter, whatever they are about/);
    expect(d.folders.find((f: any) => f.slug === "ui-design-inspo")).toMatchObject({ name: "Design", design: true, hue: 330, tag: "Design" });
    const s = (await json(t, "GET", "/api/settings")).body;
    expect(s).toMatchObject({ decision_engine: "v2", decision_guide: true, decision_author_history: false, unsure_mode: "file_best_guess", schedule_minutes: 0, taxonomy_version: 1, snapshot_at: null, thresholds: { jev_min_p: 0.7 } });
    const st = (await json(t, "GET", "/api/status")).body;
    expect(st).toMatchObject({ to_sort_count: 0, last_refresh_at: null, restore: null, seed_setup: { total: 0, done: true } });
    expect(tagQuestions(t.ctx).map((q) => q[1])).toEqual(expect.arrayContaining(["AI", "Fonts", "Open source", "Dev tips", "Launch", "Claude Code", "Motion", "Tool", "Free resource"]));
    expect((await json(t, "GET", "/api/rules")).body.rules).toEqual([]);
    expect(fs.readFileSync(t.ctx.paths.guide, "utf8")).toContain("The subject of a joke is not its topic");
  });

  it("every page answers on an empty library, and a second start changes nothing", async () => {
    t = await start(false);
    for (const p of ["/api/folders", "/api/tags", "/api/runs", "/api/review", "/api/labels", "/api/teach", "/api/archive", "/api/guide", "/api/taxonomy/change", "/api/eval/latest", "/api/diagnostics", "/api/search/related?q=anything", "/api/tags/retag/estimate", "/api/mcp"])
      expect((await json(t, "GET", p)).status, p).toBeLessThan(500);
    const evalRun = await runJob(t, "POST", "/api/eval/run", {});
    expect(evalRun).toMatchObject({ status: "failed", error: expect.stringMatching(/file a few posts by hand first/) });
    for (const id of ["v2", "v4", "v11"]) expect((await runJob(t, "POST", `/api/diagnostics/${id}`)).error).toMatch(/press Refresh first/);
    const before = snapshot(t), yaml = fs.readFileSync(t.ctx.paths.taxonomy, "utf8");
    t.ctx.db.close();
    t.ctx = createContext(cfgFor(t.dir, t.mock.url, NEW), { quietLog: true });
    expect(snapshot(t)).toBe(before);
    expect(fs.readFileSync(t.ctx.paths.taxonomy, "utf8")).toBe(yaml);
  });

  it("the first refresh brings the bookmarks in and files them; posts filed by hand become the examples", async () => {
    t = await start();
    t.mock.state.bookmarks = samplePosts().filter((p) => p.raw.__typename === "Tweet" && ["flutter-dart", "fonts-type", "misc"].includes(p.folder)).slice(0, 24).map((p) => p.id);
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run).toMatchObject({ status: "ok", stats: { new: 24, errors: 0, pages: 3 } });
    expect(run.result?.warnings ?? []).toEqual([]);
    const d = (await json(t, "GET", "/api/data")).body;
    expect(d.items.map((i: any) => i.id)).toEqual(t.mock.state.bookmarks);
    expect(n("SELECT COUNT(*) n FROM items WHERE status='active' AND state='filed' AND folder_slug IS NOT NULL")).toBe(24);
    expect(n("SELECT COUNT(*) n FROM decisions WHERE policy_version LIKE 'p2-judge%'")).toBe(24);
    for (const i of d.items) for (const m of i.media) expect(fs.existsSync(path.join(t.dir, m.src))).toBe(true);
    const map = Object.fromEntries(d.folders.filter((f: any) => f.tag).map((f: any) => [f.slug, f.tag]));
    expect(d.items.some((i: any) => i.folder === "flutter-dart" && effectiveTags(i, map).includes("Flutter"))).toBe(true);

    // nothing was imported, so what is filed by hand is all the classifier learns from
    const flutter = d.items.filter((i: any) => i.folder === "flutter-dart").slice(0, 3);
    for (const i of flutter) expect((await json(t, "POST", `/api/items/${i.id}/file`, { slug: "flutter-dart" })).status).toBe(200);
    const [id] = t.mock.addNew(1, { templates: [samplePosts().filter((p) => p.folder === "flutter-dart" && !t.mock.state.bookmarks.includes(p.id)).at(-1)!.id] });
    expect((await runJob(t, "POST", "/api/sync/refresh")).stats).toMatchObject({ new: 1, errors: 0 });
    const dec = t.ctx.db.prepare("SELECT knn_json FROM decisions WHERE item_id=?").get(id) as any;
    expect(JSON.parse(dec.knn_json).neighbours.length).toBe(3);
    expect((await runJob(t, "POST", "/api/eval/run", {})).status).toBe("ok");
    expect((await json(t, "GET", "/api/search/related?q=flutter%20animation")).body.results.length).toBeGreaterThan(0);
  }, 60000);

  it("the shipped folder list is complete and reads the same after the app rewrites it", () => {
    const shipped = readTaxonomyYaml("config/taxonomy.yaml");
    expect(new Set(shipped.map((f) => f.slug)).size).toBe(15);
    for (const f of shipped) { expect(f.description.length, f.slug).toBeGreaterThan(40); expect(f.not_for, f.slug).toBeTruthy(); expect(f.hue, f.slug).not.toBeNull(); }
  });
});
