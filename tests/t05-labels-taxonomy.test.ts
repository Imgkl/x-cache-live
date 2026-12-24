import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { setup, json, runJob, template, cfgFor, LATEST, type T } from "./helpers.js";
import { createContext } from "../server/src/context.js";
import { startMock } from "../mocks/server.js";
import { SAMPLE_SIZE } from "../mocks/sample.js";
import { candidateFor, type EvalItemRec } from "../server/src/labels/review.js";
import { proposalFrom } from "../server/src/labels/taxonomyChange.js";
import { decisionPrefix } from "../server/src/classify/luna.js";
import { loadTaxonomy } from "../server/src/taxonomy.js";
import { execSync } from "node:child_process";
import os from "node:os";

let t: T;
afterEach(async () => { await t?.close(); });

const item = (t: T, id: string) => t.ctx.db.prepare("SELECT * FROM items WHERE id=?").get(id) as any;
const rows = (t: T, sql: string, ...a: unknown[]) => t.ctx.db.prepare(sql).all(...a) as any[];
const n = (t: T, sql: string, ...a: unknown[]) => (t.ctx.db.prepare(sql).get(...a) as { n: number }).n;

const rec = (over: Partial<EvalItemRec> & { L: string; j1: string; j2: string; K: string; mp?: Record<string, number> }): EvalItemRec => ({
  id: "x", truth: "flutter-dart",
  knn: { "10": { top: over.K, share: 0.6, vote_share: { [over.K]: 0.6 } } },
  luna: { choice: over.L, p: null },
  jev: { agree: over.j1 === over.j2, choice: over.j1 === over.j2 ? over.j1 : null, p: 0.8, mean_prob: over.mp ?? { [over.L]: 0.7, "flutter-dart": 0.1 }, pass1: { choice: over.j1 }, pass2: { choice: over.j2 } },
});

describe("label review", () => {
  it("ranks disagreements: all three > Luna + Jev > Luna with Jev leaning; nothing when they agree with the label", () => {
    expect(candidateFor(rec({ L: "swiftui-ios", j1: "swiftui-ios", j2: "swiftui-ios", K: "swiftui-ios" }), "flutter-dart")?.tier).toBe(1);
    expect(candidateFor(rec({ L: "swiftui-ios", j1: "swiftui-ios", j2: "swiftui-ios", K: "flutter-dart" }), "flutter-dart")?.tier).toBe(2);
    expect(candidateFor(rec({ L: "swiftui-ios", j1: "swiftui-ios", j2: "fonts-type", K: "flutter-dart" }), "flutter-dart")?.tier).toBe(3);
    expect(candidateFor(rec({ L: "swiftui-ios", j1: "fonts-type", j2: "fonts-type", K: "flutter-dart", mp: { "swiftui-ios": 0.05, "flutter-dart": 0.2 } }), "flutter-dart")).toBeNull();
    expect(candidateFor(rec({ L: "flutter-dart", j1: "swiftui-ios", j2: "swiftui-ios", K: "swiftui-ios" }), "flutter-dart")).toBeNull();
    expect(candidateFor(rec({ L: "other", j1: "other", j2: "other", K: "other" }), "flutter-dart")).toBeNull();
  });

  it("candidates come from the latest eval; accept / keep / other folder / undo; bulk accept + undo; the next eval grades against your labels", async () => {
    t = await setup({ connect: false });
    let l = (await json(t, "GET", "/api/labels")).body;
    expect(l).toMatchObject({ available: false, reason: "no_eval" });
    await runJob(t, "POST", "/api/eval/run", {});
    const le = t.ctx.settings.get("latest_eval")!;
    expect(fs.existsSync(path.join(t.ctx.paths.eval, le.dir, "items.json"))).toBe(true);
    l = (await json(t, "GET", "/api/labels")).body;
    expect(l.available).toBe(true);
    expect(l.counts.total).toBeGreaterThan(5);
    expect(l.counts[1]).toBeGreaterThan(0);
    expect(l.items.length).toBe(l.counts.total);
    // tiers are sorted and consistent
    const tiers = l.items.map((c: any) => c.tier);
    expect([...tiers].sort()).toEqual(tiers);
    for (const c of l.items) {
      expect(c.suggested).not.toBe(c.current);
      expect(c.item.id).toBe(c.id);
      if (c.tier === 1) expect(c.agree).toMatchObject({ luna: true, jev: true, knn: true });
      if (c.tier === 2) expect(c.agree).toMatchObject({ luna: true, jev: true, knn: false });
    }
    const [a, b, c] = l.items;
    // accept
    let r = await json(t, "POST", `/api/labels/${a.id}`, { action: "accept" });
    expect(r.status).toBe(200);
    expect(item(t, a.id)).toMatchObject({ folder_slug: a.suggested, state: "confirmed", label_source: "user" });
    expect(n(t, "SELECT COUNT(*) n FROM corrections WHERE item_id=?", a.id)).toBe(1);
    // undo restores everything
    r = await json(t, "POST", "/api/labels/undo", {});
    expect(r.body).toMatchObject({ n: 1, ids: [a.id] });
    expect(item(t, a.id)).toMatchObject({ folder_slug: a.current, state: "filed", label_source: null });
    expect(n(t, "SELECT COUNT(*) n FROM corrections WHERE item_id=?", a.id)).toBe(0);
    // keep current: confirmed, unchanged folder, no correction, leaves the list
    r = await json(t, "POST", `/api/labels/${b.id}`, { action: "keep" });
    expect(item(t, b.id)).toMatchObject({ folder_slug: b.current, state: "confirmed", label_source: "user" });
    expect(n(t, "SELECT COUNT(*) n FROM corrections WHERE item_id=?", b.id)).toBe(0);
    // other folder
    r = await json(t, "POST", `/api/labels/${c.id}`, { action: "other", slug: "fonts-type" });
    expect(item(t, c.id).folder_slug).toBe("fonts-type");
    expect((await json(t, "POST", `/api/labels/${c.id}`, { action: "other" })).status).toBe(400);
    expect((await json(t, "POST", `/api/labels/${c.id}`, { action: "other", slug: "nope" })).status).toBe(400);
    l = (await json(t, "GET", "/api/labels")).body;
    expect(l.items.some((x: any) => x.id === b.id || x.id === c.id)).toBe(false);
    expect(l.confirmed).toBe(2);
    // bulk: all three agree
    const tier1 = l.items.filter((x: any) => x.tier === 1);
    r = await json(t, "POST", "/api/labels/bulk-accept", { tiers: [1] });
    expect(r.body.n).toBe(tier1.length);
    for (const x of tier1) expect(item(t, x.id)).toMatchObject({ folder_slug: x.suggested, label_source: "user" });
    const batch = r.body.batch;
    const u = await json(t, "POST", "/api/labels/undo", { batch });
    expect(u.body.n).toBe(tier1.length);
    for (const x of tier1) expect(item(t, x.id)).toMatchObject({ folder_slug: x.current, label_source: null });
    expect((await json(t, "POST", "/api/labels/undo", { batch })).status).toBe(404);
    // accept again; the next eval uses the new labels as truth and says how many you confirmed
    await json(t, "POST", "/api/labels/bulk-accept", { tiers: [1] });
    const confirmed = n(t, "SELECT COUNT(*) n FROM items WHERE source='seed' AND label_source='user'");
    expect(confirmed).toBe(2 + tier1.length);
    await runJob(t, "POST", "/api/eval/run", {});
    const rep = (await json(t, "GET", "/api/eval/latest")).body.report;
    expect(rep.user_labels).toBe(confirmed);
    const le2 = t.ctx.settings.get("latest_eval")!;
    const recs = JSON.parse(fs.readFileSync(path.join(t.ctx.paths.eval, le2.dir, "items.json"), "utf8")).items as any[];
    for (const x of tier1) expect(recs.find((q) => q.id === x.id)).toMatchObject({ truth: x.suggested, label: "user" });
    const html = fs.readFileSync(path.join(t.ctx.paths.eval, le2.dir, "report.html"), "utf8");
    expect(html).toContain(`${confirmed} labels confirmed by you`);
    // an eval from before this update has no per-post answers
    fs.rmSync(path.join(t.ctx.paths.eval, le2.dir, "items.json"));
    expect((await json(t, "GET", "/api/labels")).body).toMatchObject({ available: false, reason: "no_records" });
  }, 300000);
});

describe("taxonomy change", () => {
  it("combines layers: 3 agree, 2 agree, none → To sort with a suggestion", () => {
    const v = new Set(["a", "b", "c"]);
    expect(proposalFrom({ luna: "a", jev: "a", knn: "a" }, { a: 2 }, v)).toMatchObject({ target: "a", agree: "all" });
    expect(proposalFrom({ luna: "a", jev: null, knn: "a" }, { a: 2 }, v)).toMatchObject({ target: "a", agree: "two" });
    expect(proposalFrom({ luna: "a", jev: "b", knn: "c" }, { b: 1.2, a: 1 }, v)).toMatchObject({ target: null, agree: "none", suggested: "b" });
    expect(proposalFrom({ luna: "other", jev: "other", knn: "z" }, {}, v)).toMatchObject({ target: null });
  });

  it("preview changes nothing; overrides; apply converts folders to tags, versions + backs up; classify asks the new tags; rollback restores", async () => {
    t = await setup();
    const plan = (await json(t, "GET", "/api/taxonomy/change")).body.plan;
    const waiting = rows(t, "SELECT id FROM items WHERE folder_slug IN ('open-source','dev-tips')").length;
    // update 4 (plan topics-v3): Misc and Indie tools / apps stay folders
    expect(plan.convert.map((c: any) => c.slug)).toEqual(["open-source", "dev-tips"]);
    expect(plan.dissolve).toEqual([]);
    expect(plan.affected).toBe(waiting);
    expect(plan.add[0].slug).toBe("dev-tools-cli");
    expect(plan.estimate_usd).toBeGreaterThan(0);
    const folderSnap = JSON.stringify(rows(t, "SELECT * FROM folders ORDER BY slug"));
    const itemSnap = JSON.stringify(rows(t, "SELECT id, folder_slug, state, tags_json, label_source FROM items ORDER BY id"));
    const ossIds = rows(t, "SELECT id FROM items WHERE folder_slug='open-source'").map((r) => r.id);

    const run = await runJob(t, "POST", "/api/taxonomy/change/preview");
    expect(run.status).toBe("ok");
    expect(run.stats.posts).toBe(waiting);
    // the preview asked Jev/Luna with the NEW folder list
    const lastJev = t.mock.state.calls.filter((c) => c.route === "typesafe.systemone").pop()!;
    expect(lastJev.body.options).toContain("dev-tools-cli");
    expect(lastJev.body.options).not.toContain("open-source");
    // nothing changed yet
    expect(JSON.stringify(rows(t, "SELECT * FROM folders ORDER BY slug"))).toBe(folderSnap);
    expect(JSON.stringify(rows(t, "SELECT id, folder_slug, state, tags_json, label_source FROM items ORDER BY id"))).toBe(itemSnap);
    expect(t.ctx.settings.get("taxonomy_version")).toBe(1);

    let ch = (await json(t, "GET", "/api/taxonomy/change")).body.change;
    expect(ch.status).toBe("preview");
    expect(ch.proposals.length).toBe(waiting);
    expect(ch.proposals.filter((p: any) => p.from === "open-source").every((p: any) => p.tags.includes("Open source"))).toBe(true);
    expect(ch.proposals.filter((p: any) => p.from === "misc").every((p: any) => p.tags.length === 0)).toBe(true);
    expect(ch.proposals.some((p: any) => p.target)).toBe(true);
    for (const p of ch.proposals) if (p.target) expect(["open-source", "dev-tips"]).not.toContain(p.target);
    const [p1, p2] = ch.proposals.filter((p: any) => p.target);
    expect((await json(t, "PATCH", `/api/taxonomy/change/${ch.id}`, { overrides: { [p1.id]: "to_sort", [p2.id]: "fonts-type" } })).status).toBe(200);
    expect((await json(t, "PATCH", `/api/taxonomy/change/${ch.id}`, { overrides: { [p1.id]: "open-source" } })).status).toBe(400);
    ch = (await json(t, "GET", "/api/taxonomy/change")).body.change;
    expect(ch.proposals.find((p: any) => p.id === p1.id).final).toBeNull();
    expect(ch.proposals.find((p: any) => p.id === p2.id).final).toBe("fonts-type");

    const ap = await json(t, "POST", `/api/taxonomy/change/${ch.id}/apply`);
    expect(ap.status).toBe(200);
    expect(ap.body.taxonomy_version).toBe(2);
    expect(fs.existsSync(path.join(path.dirname(t.ctx.paths.taxonomy), ap.body.backup))).toBe(true);
    expect(fs.readFileSync(path.join(path.dirname(t.ctx.paths.taxonomy), ap.body.backup), "utf8")).toContain("open-source");
    const yaml = fs.readFileSync(t.ctx.paths.taxonomy, "utf8");
    expect(yaml).toContain("version: 2");
    expect(yaml).toContain("dev-tools-cli");
    expect(yaml).not.toContain("slug: open-source");
    expect(yaml).toContain("not_for:");
    expect((await json(t, "POST", `/api/taxonomy/change/${ch.id}/apply`)).status).toBe(400);
    // folders
    const active = rows(t, "SELECT slug FROM folders WHERE active=1").map((r) => r.slug);
    for (const s of ["open-source", "dev-tips"]) expect(active).not.toContain(s);
    for (const s of ["indie-tools-apps", "misc"]) expect(active).toContain(s);
    expect(active).toContain("dev-tools-cli");
    expect(active).toContain("media-visual");
    expect(n(t, "SELECT COUNT(*) n FROM items WHERE folder_slug IN ('open-source','dev-tips')")).toBe(0);
    for (const id of ossIds) expect(JSON.parse(item(t, id).tags_json)).toContain("Open source");
    expect(item(t, p1.id)).toMatchObject({ state: "to_sort", folder_slug: null });
    expect(item(t, p2.id)).toMatchObject({ state: "confirmed", folder_slug: "fonts-type", label_source: "user" });
    expect(n(t, "SELECT COUNT(*) n FROM items WHERE label_source='taxonomy'")).toBe(ap.body.moved - 1);
    // descriptions sharpened; the decision prompt has "Not for" and no Open source letter
    const prefix = decisionPrefix(loadTaxonomy(t.ctx.db, 2));
    expect(prefix).toContain("Not for:");
    expect(prefix).not.toContain("= Open source:");
    expect(prefix).toContain("= Dev tools / CLI:");
    // home: no empty / removed folders, converted tags lead the chip row
    const d = (await json(t, "GET", "/api/data")).body;
    expect(d.folders.map((f: any) => f.slug)).not.toContain("open-source");
    expect(d.tags[0]).toBe("Open source");
    expect(d.featuredTags).toEqual(["Open source", "Dev tips"]);
    expect(d.items.find((i: any) => i.id === ossIds[0]).tags).toContain("Open source");
    const tsort = (await json(t, "GET", "/api/status")).body.to_sort_count;
    expect(tsort).toBe(ap.body.to_sort);

    // new posts: Jev is asked the converted tags, and they land on the item
    const tpl = [...t.mock.seed.byId.values()].find((s) => s.folder === "flutter-dart" && t.mock.seed.raw.get(s.id).__typename === "Tweet")!.id;
    const [nid] = t.mock.addNew(1, { templates: [tpl] });
    t.mock.state.overrides.set(nid, { luna: { slug: "flutter-dart", p: 0.97 }, jev: { pass1: "flutter-dart", pass2: "flutter-dart", p: 0.95 }, gemini: "flutter-dart", tags: { tag_open_source: 0.93, tag_dev_tips: 0.1, tag_indie_tool: 0.2 } });
    await runJob(t, "POST", "/api/sync/refresh");
    const jq = t.mock.state.calls.filter((c) => c.route === "typesafe.systemone").pop()!;
    expect(jq.body.questions).toEqual(expect.arrayContaining(["tag_open_source", "tag_dev_tips"]));
    const dec = t.ctx.db.prepare("SELECT d.jev_json FROM decisions d JOIN items i ON i.current_decision_id=d.id WHERE i.id=?").get(nid) as any;
    expect(JSON.parse(dec.jev_json).tags.tag_open_source).toBe(0.93);
    expect(JSON.parse(item(t, nid).tags_json)).toContain("Open source");
    expect(JSON.parse(item(t, nid).tags_json)).not.toContain("Dev tips");

    // rollback: folders and the original posts go back exactly; version keeps going forward
    const rb = await json(t, "POST", `/api/taxonomy/change/${ch.id}/rollback`);
    expect(rb.status).toBe(200);
    expect(rb.body.taxonomy_version).toBe(3);
    expect(JSON.stringify(rows(t, "SELECT * FROM folders WHERE slug!='dev-tools-cli' ORDER BY slug"))).toBe(JSON.stringify(JSON.parse(folderSnap).filter((f: any) => f.slug !== "dev-tools-cli")));
    expect(n(t, "SELECT COUNT(*) n FROM folders WHERE slug='dev-tools-cli' AND active=1")).toBe(0);
    expect(JSON.stringify(rows(t, "SELECT id, folder_slug, state, tags_json, label_source FROM items WHERE source='seed' ORDER BY id"))).toBe(JSON.stringify(JSON.parse(itemSnap)));
    expect(t.ctx.settings.get("converted_tags")).toEqual([]);
    expect((await json(t, "GET", "/api/taxonomy/change")).body.change.status).toBe("rolled_back");
    expect((await json(t, "GET", "/api/taxonomy/change")).body.plan.applicable).toBe(true);
  }, 300000);

  it("a preview goes stale when folders change", async () => {
    t = await setup();
    await runJob(t, "POST", "/api/taxonomy/change/preview");
    const ch = (await json(t, "GET", "/api/taxonomy/change")).body.change;
    await json(t, "PATCH", "/api/folders/fonts-type", { not_for: "Logos" });
    expect((await json(t, "GET", "/api/taxonomy/change")).body.change.stale).toBe(true);
    expect((await json(t, "POST", `/api/taxonomy/change/${ch.id}/apply`)).status).toBe(409);
    expect((await json(t, "POST", `/api/taxonomy/change/${ch.id}/discard`)).status).toBe(200);
    expect((await json(t, "GET", "/api/taxonomy/change")).body.change).toBeNull();
  }, 120000);
});

describe("migration 003", () => {
  it("is forward-only and safe on an existing database (seed data, latest_eval, secrets untouched)", async () => {
    const tpl = await template();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xcache-mig-"));
    execSync(`cp -a ${tpl}/. ${dir}/`);
    // turn the template back into a pre-003 database, as on the Pi today
    const db = new Database(path.join(dir, "xcache.db"));
    db.exec(`DROP TABLE label_reviews; DROP TABLE taxonomy_changes; ALTER TABLE items DROP COLUMN label_source; ALTER TABLE items DROP COLUMN orig_folder_slug;
      ALTER TABLE folders DROP COLUMN not_for; DELETE FROM schema_migrations WHERE version=3;`);
    db.prepare("INSERT INTO settings(key, value_json) VALUES('latest_eval', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify({ run_id: 7, dir: "2026-10-09T10-49-58-887Z", at: "2026-10-09T10:49:58.887Z" }));
    const someId = (db.prepare("SELECT id FROM items WHERE folder_slug='swiftui-ios' LIMIT 1").get() as any).id;
    db.prepare("UPDATE items SET state='confirmed', folder_slug='swiftui-ios' WHERE id=?").run(someId);
    const before = JSON.stringify(db.prepare("SELECT id, folder_slug, state, tags_json, caption FROM items ORDER BY id").all());
    const embBefore = (db.prepare("SELECT COUNT(*) n FROM embeddings").get() as any).n;
    db.close();
    const secretsBefore = fs.readFileSync(path.join(dir, "secrets.json"), "utf8");
    const mock = await startMock();
    for (let pass = 0; pass < 2; pass++) {
      const ctx = createContext(cfgFor(dir, mock.url), { quietLog: true });
      expect((ctx.db.prepare("SELECT MAX(version) v FROM schema_migrations").get() as any).v).toBe(LATEST);
      expect(JSON.stringify(ctx.db.prepare("SELECT id, folder_slug, state, tags_json, caption FROM items ORDER BY id").all())).toBe(before);
      expect((ctx.db.prepare("SELECT COUNT(*) n FROM embeddings").get() as any).n).toBe(embBefore);
      expect(ctx.settings.get("latest_eval")).toMatchObject({ run_id: 7, dir: "2026-10-09T10-49-58-887Z" });
      expect((ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE source='seed' AND orig_folder_slug=folder_slug").get() as any).n).toBe(SAMPLE_SIZE);
      expect((ctx.db.prepare("SELECT label_source FROM items WHERE id=?").get(someId) as any).label_source).toBe("user");
      expect((ctx.db.prepare("SELECT COUNT(*) n FROM folders WHERE not_for=''").get() as any).n).toBe(20);
      ctx.db.close();
    }
    expect(fs.readFileSync(path.join(dir, "secrets.json"), "utf8")).toBe(secretsBefore);
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }, 120000);
});
