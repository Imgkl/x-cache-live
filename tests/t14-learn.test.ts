import fs from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { setup, json, runJob, type T } from "./helpers.js";
import { buildTaxonomy, loadTaxonomy } from "../server/src/taxonomy.js";
import { decisionPrefix } from "../server/src/classify/luna.js";
import { PLAN_V4 } from "../server/src/labels/plan.js";

let t: T;
afterAll(async () => { await t?.close(); });

describe("learn from Teach", () => {
  it("answers become rules in the guide; the guide base is editable; learned rules can be deleted; the unlabelled re-file runs", async () => {
    t = await setup({ connect: false });
    const ids = (t.ctx.db.prepare("SELECT id FROM items WHERE folder_slug='flutter-dart' ORDER BY save_seq DESC LIMIT 4").all() as { id: string }[]).map((r) => r.id);
    for (const id of ids) t.ctx.db.prepare("UPDATE items SET unsure=1, suggested_slug='misc' WHERE id=?").run(id);
    await json(t, "GET", "/api/teach");
    expect((await json(t, "POST", `/api/teach/${ids[0]}`, { slug: "misc" })).status).toBe(200);
    expect((await json(t, "POST", `/api/teach/${ids[1]}`, { slug: "flutter-dart" })).status).toBe(200);
    t.ctx.db.prepare("UPDATE items SET status='archived' WHERE id=?").run(ids[2]); // unbookmarked: teaches nothing
    const run = await runJob(t, "POST", "/api/teach/learn", {});
    expect(run.status).toBe("ok");
    expect(run.stats.lessons).toBe(2);
    expect(run.stats.boundaries).toBe(1);
    expect(run.stats.rules).toBe(1);
    const guide = fs.readFileSync(t.ctx.paths.guide, "utf8");
    expect(guide).toContain("## Learned from you");
    expect(guide).toContain("### Flutter / Dart or Misc");
    expect(guide).not.toContain("Not worth keeping");
    expect(guide).toMatch(/Mock rule from 2 examples/);
    // learning again with nothing new asks nothing and changes nothing
    const calls = () => (t.ctx.db.prepare("SELECT COUNT(*) n FROM api_calls WHERE endpoint LIKE '%(learn%'").get() as { n: number }).n;
    const before = calls();
    expect(before).toBe(1);
    const run2 = await runJob(t, "POST", "/api/teach/learn", {});
    expect(run2.status).toBe("ok");
    expect(run2.stats).toMatchObject({ boundaries: 0, rules: 0, total: 1 });
    expect(calls()).toBe(before);
    expect(fs.readFileSync(t.ctx.paths.guide, "utf8")).toBe(guide);
    // a new answer rewrites that boundary's rules (replaced, not added) and leaves the other boundaries alone
    t.ctx.settings.set("learned_rules", [...t.ctx.settings.get("learned_rules"), { at: "2026-01-01T00:00:00.000Z", pair: "fonts-type|misc", rule: "Font teasers are Fonts.", ids: [] }]);
    expect((await json(t, "POST", `/api/teach/${ids[3]}`, { slug: "flutter-dart" })).status).toBe(200);
    const run3 = await runJob(t, "POST", "/api/teach/learn", {});
    expect(run3.stats).toMatchObject({ lessons: 3, boundaries: 1, rules: 1, total: 2 });
    expect(t.ctx.settings.get("learned_rules").map((r) => r.rule)).toEqual(["Mock rule from 3 examples", "Font teasers are Fonts."]);
    // guide editor: base is the hand-written part; saving keeps the learned section
    const g = (await json(t, "GET", "/api/guide")).body;
    expect(g.base).not.toContain("Learned from you");
    expect(g.learned.length).toBe(2);
    const put = await json(t, "PUT", "/api/guide", { base: g.base + "\n- Flutter jokes are Misc.\n" });
    expect(put.status).toBe(200);
    const guide2 = fs.readFileSync(t.ctx.paths.guide, "utf8");
    expect(guide2).toContain("Flutter jokes are Misc.");
    expect(guide2).toContain("## Learned from you");
    expect((await json(t, "DELETE", "/api/guide/learned/0")).body.learned.length).toBe(1);
    const guide3 = fs.readFileSync(t.ctx.paths.guide, "utf8");
    expect(guide3).not.toContain("### Flutter / Dart or Misc");
    expect(guide3).toContain("Font teasers are Fonts.");
    // the re-file of everything not hand-labelled
    await json(t, "PUT", "/api/settings", { decision_engine: "v2" });
    const est = (await json(t, "POST", "/api/classify/estimate", { scope: "unlabelled" })).body;
    expect(est.items).toBeGreaterThan(600);
    const rf = await runJob(t, "POST", "/api/classify/reclassify", { scope: "unlabelled", dry: false, item_ids: undefined });
    expect(rf.status).toBe("ok");
    expect(rf.stats.items).toBe(est.items);
    expect(rf.stats.auto_filed + rf.stats.unsure + rf.stats.to_sort + rf.stats.rule_filed).toBe(est.items);
    expect((t.ctx.db.prepare("SELECT label_source FROM items WHERE id=?").get(ids[0]) as any).label_source).toBe("user"); // untouched
  });
});

describe("accuracy summary + teach freshness", () => {
  it("latest report carries plain per-100 numbers and the live move rate; teach says when a re-file is due", async () => {
    const tt = await setup({ connect: false });
    try {
      await runJob(tt, "POST", "/api/eval/run", { limit: 12, decision: { engine: "v2" } });
      const l = (await json(tt, "GET", "/api/eval/latest")).body;
      expect(l.simple.all.n).toBe(12);
      expect(l.simple.all.silent + l.simple.all.unsure).toBeCloseTo(1, 5);
      expect(l.simple.all.right_no_action).toBeLessThanOrEqual(l.simple.all.right_first);
      expect(l.live).toMatchObject({ days: 30, rate: null });
      const tch = (await json(tt, "GET", "/api/teach?summary=1")).body;
      expect(tch.refile_due).toBe(false);
      tt.ctx.settings.set("learned_rules", [{ at: new Date().toISOString(), pair: "a|b", rule: "r", ids: [] }]);
      expect((await json(tt, "GET", "/api/teach?summary=1")).body.refile_due).toBe(true);
    } finally { await tt.close(); }
  });
});

describe("the guide sends jokes to Misc and real things to their topic", () => {
  it("the prompt and the shipped guide say a joke is Misc whatever it is about", async () => {
    const tt = await setup({ connect: false });
    try {
      const tax = loadTaxonomy(tt.ctx.db, 1);
      const now = buildTaxonomy(5, tax.folders.filter((f) => f.slug !== "media-visual").concat(tax.folders.some((f) => f.slug === "misc") ? [] : [{ slug: "misc", name: "Misc", description: PLAN_V4.describe.misc!.description!, typical: "x", letter: "Z" }]));
      expect(decisionPrefix(now)).toContain("A joke, meme, funny story or chatter goes to Misc, whatever it is about; a real thing (a tool, product, site, screen, artwork, tutorial or tip) goes to its topic's folder, even when the post is short or unexplained.");
      expect(decisionPrefix(now)).not.toContain("Memes, jokes, reaction posts and articles");
      expect(fs.readFileSync(tt.ctx.paths.guide, "utf8")).toContain("The subject of a joke is not its topic: a joke about Claude");
    } finally { await tt.close(); }
  });
});
