/** Update 4: forward taxonomy restore (Misc + Indie tools / apps back) on a DB in the user's state, and the unbookmark queue. */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { setup, json, runJob, cfgFor, LATEST, type T } from "./helpers.js";
import { createContext } from "../server/src/context.js";
import { createApp } from "../server/src/app.js";
import { startMock } from "../mocks/server.js";
import { PLAN_V2 } from "../server/src/labels/plan.js";
import { applyChange, runTaxonomyPreview } from "../server/src/labels/taxonomyChange.js";
import { restoreTaxonomy } from "../server/src/labels/restore.js";
import { decisionPrefix } from "../server/src/classify/luna.js";
import { jevRequest } from "../server/src/classify/jev.js";
import { loadTaxonomy } from "../server/src/taxonomy.js";
import { tagQuestions } from "../server/src/tags/folderTags.js";
import { drainUnbookmarks } from "../server/src/jobs/unbookmarkQueue.js";
import { disabledReason } from "../web/src/lib/reasons.js";

let t: T;
afterEach(async () => { await t?.close(); });
const rows = (db: any, sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as any[];
const one = (db: any, sql: string, ...a: unknown[]) => db.prepare(sql).get(...a) as any;
const USER_COLS = "id, folder_slug, state, label_source, tags_json, status";

/** The user's Pi: update 2, ~80 labels confirmed, the topics-v2 change applied (Misc removed, Indie → tag), some ex-Misc posts labelled by hand. */
async function userState(t: T) {
  const ctx = t.ctx;
  const exMisc = rows(ctx.db, "SELECT id FROM items WHERE folder_slug='misc' AND status!='archived' ORDER BY id").map((r) => r.id);
  const exIndie = rows(ctx.db, "SELECT id FROM items WHERE folder_slug='indie-tools-apps' AND status!='archived' ORDER BY id").map((r) => r.id);
  // preview + apply with the OLD plan (what the user did)
  const id = ctx.runner.start("reclassify", "manual", { purpose: "taxonomy_preview" }, (run) => runTaxonomyPreview(ctx, run, PLAN_V2));
  await ctx.runner.wait(id);
  const ch = one(ctx.db, "SELECT id, proposals_json FROM taxonomy_changes WHERE status='preview' ORDER BY id DESC LIMIT 1");
  const props = JSON.parse(ch.proposals_json) as { id: string; from: string; target: string | null }[];
  // one ex-Misc post: the user chose its folder in the Taxonomy screen (an override → label_source 'user')
  const overridden = props.find((p) => p.from === "misc" && p.target)!.id;
  ctx.db.prepare("UPDATE taxonomy_changes SET overrides_json=? WHERE id=?").run(JSON.stringify({ [overridden]: "creative-coding" }), ch.id);
  const r = applyChange(ctx, ch.id, { anyPlan: true });
  expect(r.folders_removed).toEqual(expect.arrayContaining(["misc", "indie-tools-apps", "open-source", "dev-tips"]));
  // after the change, Review labels: the user confirmed ~80 labels, including some ex-Misc / ex-Indie posts
  const movedMisc = rows(ctx.db, `SELECT id FROM items WHERE label_source='taxonomy' AND id IN (SELECT value FROM json_each(?))`, JSON.stringify(exMisc)).map((x) => x.id);
  const movedIndie = rows(ctx.db, `SELECT id FROM items WHERE label_source='taxonomy' AND id IN (SELECT value FROM json_each(?))`, JSON.stringify(exIndie)).map((x) => x.id);
  expect(movedMisc.length).toBeGreaterThan(3);
  expect(movedIndie.length).toBeGreaterThan(3);
  const userMisc = movedMisc.slice(0, 2), userIndie = movedIndie.slice(0, 1);
  for (const x of [...userMisc, ...userIndie]) expect((await json(t, "POST", `/api/items/${x}/move`, { slug: "dev-tools-cli" })).status).toBe(200);
  const others = rows(ctx.db, "SELECT id FROM items WHERE source='seed' AND label_source IS NULL AND folder_slug NOT IN ('misc','indie-tools-apps') ORDER BY id LIMIT 76").map((x) => x.id);
  for (const x of others) ctx.db.prepare("UPDATE items SET label_source='user', state='confirmed' WHERE id=?").run(x);
  // one ex-Misc post moved by the change was archived (unbookmarked) since; one waits in To sort
  const archived = movedMisc[2];
  ctx.db.prepare("UPDATE items SET status='archived', archived_at=? WHERE id=?").run(new Date().toISOString(), archived);
  const waiting = rows(ctx.db, `SELECT id FROM items WHERE state='to_sort' AND id IN (SELECT value FROM json_each(?))`, JSON.stringify([...exMisc, ...exIndie])).map((x) => x.id);
  return { exMisc, exIndie, movedMisc, movedIndie, userMisc, userIndie, overridden, archived, waiting, change: ch.id };
}

function expectRestored(db: any, s: Awaited<ReturnType<typeof userState>>, userBefore: string, tagsBefore: Map<string, string[]>) {
  // folders
  const act = new Map(rows(db, "SELECT slug, active FROM folders").map((r) => [r.slug, r.active]));
  expect(act.get("misc")).toBe(1); expect(act.get("indie-tools-apps")).toBe(1);
  expect(act.get("open-source")).toBe(0); expect(act.get("dev-tips")).toBe(0); expect(act.get("dev-tools-cli")).toBe(1);
  expect(one(db, "SELECT description FROM folders WHERE slug='misc'").description).toMatch(/^Memes, jokes, reaction posts/);
  expect(one(db, "SELECT not_for FROM folders WHERE slug='media-visual'").not_for).toMatch(/Memes, jokes/);
  expect(one(db, "SELECT not_for FROM folders WHERE slug='indie-tools-apps'").not_for).toMatch(/Apple/);
  // user labels: byte-for-byte unchanged (including the ex-Misc ones and the Taxonomy-screen override)
  expect(JSON.stringify(rows(db, `SELECT ${USER_COLS} FROM items WHERE label_source='user' ORDER BY id`))).toBe(userBefore);
  for (const x of [...s.userMisc, ...s.userIndie]) expect(one(db, "SELECT folder_slug FROM items WHERE id=?", x).folder_slug).toBe("dev-tools-cli");
  expect(one(db, "SELECT folder_slug, label_source FROM items WHERE id=?", s.overridden)).toMatchObject({ folder_slug: "creative-coding", label_source: "user" });
  // moved by the change → back home
  for (const x of s.movedMisc.filter((x) => !s.userMisc.includes(x) && x !== s.archived)) expect(one(db, "SELECT folder_slug, state, label_source FROM items WHERE id=?", x)).toMatchObject({ folder_slug: "misc", state: "filed", label_source: null });
  for (const x of s.movedIndie.filter((x) => !s.userIndie.includes(x))) expect(one(db, "SELECT folder_slug FROM items WHERE id=?", x).folder_slug).toBe("indie-tools-apps");
  for (const x of s.waiting) expect(["misc", "indie-tools-apps"]).toContain(one(db, "SELECT folder_slug FROM items WHERE id=?", x).folder_slug);
  // archived stays archived where it was
  expect(one(db, "SELECT status, folder_slug FROM items WHERE id=?", s.archived).status).toBe("archived");
  expect(one(db, "SELECT folder_slug FROM items WHERE id=?", s.archived).folder_slug).not.toBe("misc");
  // Open source / Dev tips posts keep their topic folder + tag
  expect(rows(db, "SELECT id FROM items WHERE folder_slug IN ('open-source','dev-tips')").length).toBe(0);
  // no tag lost
  for (const r of rows(db, "SELECT id, tags_json FROM items")) for (const tg of tagsBefore.get(r.id) ?? []) expect(JSON.parse(r.tags_json)).toContain(tg);
}

describe("taxonomy restore on the user's state", () => {
  for (const variant of ["update-3 installed", "update-2 only (update-3 migrations not run yet)"] as const) {
    it(`restores Misc + Indie, never touches your labels, records every move; idempotent — ${variant}`, async () => {
      t = await setup();
      const s = await userState(t);
      const userBefore = JSON.stringify(rows(t.ctx.db, `SELECT ${USER_COLS} FROM items WHERE label_source='user' ORDER BY id`));
      const nUser = rows(t.ctx.db, "SELECT id FROM items WHERE label_source='user'").length;
      expect(nUser).toBe(80);
      const tagsBefore = new Map(rows(t.ctx.db, "SELECT id, tags_json FROM items").map((r) => [r.id, JSON.parse(r.tags_json) as string[]]));
      const v0 = t.ctx.settings.get("taxonomy_version");
      // turn the data dir back into the state before update 4 (and before update 3 for the second variant), then "restart"
      t.ctx.db.close();
      const db = new Database(path.join(t.dir, "xcache.db"));
      db.exec("DROP TABLE restore_moves; ALTER TABLE items DROP COLUMN unbookmark_queued_at; DELETE FROM schema_migrations WHERE version=5; DELETE FROM settings WHERE key='taxonomy_restore';");
      if (variant !== "update-3 installed") db.exec("DROP TABLE retag_answers; ALTER TABLE folders DROP COLUMN tag_label; ALTER TABLE folders DROP COLUMN tag_enabled; ALTER TABLE label_reviews DROP COLUMN added_tag; DELETE FROM schema_migrations WHERE version=4; DELETE FROM settings WHERE key='tags_upgrade';");
      db.close();
      const mock = await startMock();
      for (let pass = 0; pass < 2; pass++) {
        const ctx = createContext(cfgFor(t.dir, mock.url), { quietLog: true });
        expect(one(ctx.db, "SELECT MAX(version) v FROM schema_migrations").v).toBe(LATEST);
        expectRestored(ctx.db, s, userBefore, tagsBefore);
        const st = ctx.settings.get("taxonomy_restore")!;
        expect(st).toMatchObject({ status: "applied", change_id: s.change, user_labels: 80 });
        expect(st.misc! + st.indie!).toBe(one(ctx.db, "SELECT COUNT(*) n FROM restore_moves").n);
        expect(st.misc).toBeGreaterThan(0); expect(st.indie).toBeGreaterThan(0);
        expect(st.kept_user).toBe(4); // 3 relabelled by hand + the Taxonomy-screen override
        expect(ctx.settings.get("taxonomy_version")).toBe(v0 + 1); // once, not twice
        expect(fs.existsSync(path.join(path.dirname(ctx.paths.taxonomy), st.backup!))).toBe(true);
        expect(fs.readFileSync(ctx.paths.taxonomy, "utf8")).toContain("slug: misc");
        const run = one(ctx.db, "SELECT * FROM runs WHERE id=?", st.run_id);
        expect(JSON.parse(run.params_json).purpose).toBe("taxonomy_restore");
        expect(run.cost_typesafe ?? 0).toBe(0);
        expect(one(ctx.db, "SELECT COUNT(*) n FROM api_calls WHERE run_id=?", st.run_id).n).toBe(0);
        // Indie is a folder (with its folder tag) again, not a converted tag; Open source / Dev tips stay tags
        expect(ctx.settings.get("converted_tags").map((c) => c.from)).toEqual(["open-source", "dev-tips"]);
        const labels = tagQuestions(ctx).map((q) => q[1]);
        expect(labels.filter((l) => l === "Indie tool").length).toBe(1);
        expect(labels).toContain("Open source");
        // prompts list Misc (and Indie), Other means "not even Misc"; pass 2 order still shuffled
        const tax = loadTaxonomy(ctx.db, ctx.settings.get("taxonomy_version"));
        expect(tax.folders.map((f) => f.slug)).toEqual(expect.arrayContaining(["misc", "indie-tools-apps", "dev-tools-cli"]));
        const pre = decisionPrefix(tax);
        expect(pre).toContain("= Misc: Memes, jokes");
        expect(pre).toContain("go to Misc, not Media / visual");
        const jr = jevRequest(tax, "123", "post", null, tagQuestions(ctx));
        expect(Object.keys((jr.body.questions as any).folder_pass1.criteria)).toContain("misc");
        expect((jr.body.questions as any).folder_pass1.criteria.other).toMatch(/not even Misc/);
        expect(jr.order2).not.toEqual(jr.order1);
        // the Taxonomy change screen no longer offers to remove them; the old change can't be rolled back on top
        const app = createApp(ctx);
        const H = { Host: "127.0.0.1:8080", "X-XCache": "1", Origin: "http://127.0.0.1:8080" };
        const plan = await (await app.request("http://127.0.0.1:8080/api/taxonomy/change", { headers: H })).json() as any;
        const v3 = await (await app.request("http://127.0.0.1:8080/api/taxonomy/change?plan=topics-v3", { headers: H })).json() as any;
        expect(v3.plan.dissolve).toEqual([]);
        expect(v3.plan.convert.map((c: any) => c.slug)).toEqual(["open-source", "dev-tips"]);
        expect(plan.plan.id).toBe("kinds-v4"); // topics-v3 is done here, so the screen offers the next plan
        expect((await app.request(`http://127.0.0.1:8080/api/taxonomy/change/${s.change}/rollback`, { method: "POST", headers: H })).status).toBe(409);
        const status = await (await app.request("http://127.0.0.1:8080/api/status", { headers: H })).json() as any;
        expect(status.restore).toMatchObject({ misc: st.misc, indie: st.indie, user_labels: 80 });
        const data = await (await app.request("http://127.0.0.1:8080/api/data", { headers: H })).json() as any;
        expect(data.folders.map((f: any) => f.slug)).toEqual(expect.arrayContaining(["misc", "indie-tools-apps"]));
        ctx.db.close();
      }
      await mock.close();
    }, 300000);
  }

  it("per-post Undo, 'moved since' protection, undo all; banner dismiss", async () => {
    t = await setup();
    const s = await userState(t);
    t.ctx.settings.set("taxonomy_restore", null);
    const st = restoreTaxonomy(t.ctx)!;
    expect(st.status).toBe("applied");
    expect(restoreTaxonomy(t.ctx)).toBeNull();
    let info = (await json(t, "GET", "/api/taxonomy/restore")).body;
    expect(info.moves.length).toBe(st.misc! + st.indie!);
    expect(info.moves[0].item.id).toBe(info.moves[0].item_id);
    const [m1, m2] = info.moves;
    expect((await json(t, "POST", `/api/taxonomy/restore/moves/${m1.id}/undo`)).status).toBe(200);
    expect(one(t.ctx.db, "SELECT folder_slug, label_source FROM items WHERE id=?", m1.item_id)).toMatchObject({ folder_slug: m1.prev_folder, label_source: m1.prev_label_source });
    expect((await json(t, "POST", `/api/taxonomy/restore/moves/${m1.id}/undo`)).status).toBe(400);
    await json(t, "POST", `/api/items/${m2.item_id}/move`, { slug: "fonts-type" });
    expect((await json(t, "POST", `/api/taxonomy/restore/moves/${m2.id}/undo`)).status).toBe(409);
    expect((await json(t, "GET", "/api/status")).body.restore).toBeTruthy();
    await json(t, "POST", "/api/taxonomy/restore/dismiss");
    expect((await json(t, "GET", "/api/status")).body.restore).toBeNull();
    // you file a post into Indie tools / apps by hand after the restore → undo all keeps that folder (and your label)
    const handFiled = one(t.ctx.db, "SELECT id FROM items WHERE folder_slug='flutter-dart' AND label_source IS NULL AND status!='archived' LIMIT 1").id;
    expect((await json(t, "POST", `/api/items/${handFiled}/move`, { slug: "indie-tools-apps" })).status).toBe(200);
    const userBefore = JSON.stringify(rows(t.ctx.db, `SELECT ${USER_COLS} FROM items WHERE label_source='user' ORDER BY id`));
    const u = (await json(t, "POST", "/api/taxonomy/restore/undo")).body;
    expect(u.kept_folders).toEqual(["indie-tools-apps"]);
    expect(one(t.ctx.db, "SELECT active FROM folders WHERE slug='indie-tools-apps'").active).toBe(1);
    expect(one(t.ctx.db, "SELECT folder_slug FROM items WHERE id=?", handFiled).folder_slug).toBe("indie-tools-apps");
    expect(u.undone).toBe(info.moves.length - 2);
    expect(u.kept_yours).toBe(1);
    expect(one(t.ctx.db, "SELECT active FROM folders WHERE slug='misc'").active).toBe(0);
    expect(JSON.stringify(rows(t.ctx.db, `SELECT ${USER_COLS} FROM items WHERE label_source='user' ORDER BY id`))).toBe(userBefore);
    expect(t.ctx.settings.get("taxonomy_restore")!.status).toBe("undone");
    info = (await json(t, "GET", "/api/taxonomy/restore")).body;
    expect(info.state.status).toBe("undone");
    void s;
  }, 300000);

  it("fresh install / change never applied: only the sharper descriptions; nothing moves", async () => {
    t = await setup({ connect: false });
    const st = t.ctx.settings.get("taxonomy_restore")!;
    expect(st.status).toBe("skipped");
    expect(t.ctx.settings.get("taxonomy_version")).toBe(1); // brand-new install: no bump
    expect(one(t.ctx.db, "SELECT COUNT(*) n FROM restore_moves").n).toBe(0);
    expect(one(t.ctx.db, "SELECT description FROM folders WHERE slug='media-visual'").description).toMatch(/^Genuinely visual work/);
    expect((await json(t, "GET", "/api/status")).body.restore).toBeNull();
    // a new Taxonomy change keeps Misc and Indie
    const plan = (await json(t, "GET", "/api/taxonomy/change")).body.plan;
    expect(plan.convert.map((c: any) => c.slug)).toEqual(["open-source", "dev-tips"]);
    expect(plan.folders_after.map((f: any) => f.slug)).toEqual(expect.arrayContaining(["misc", "indie-tools-apps", "dev-tools-cli"]));
  }, 120000);
});

describe("unbookmark queue", () => {
  it("queues while another job runs, shows Queued, cancellable, runs right after", async () => {
    t = await setup();
    const ids = rows(t.ctx.db, "SELECT id FROM items WHERE status='active' AND source='seed' ORDER BY save_seq DESC LIMIT 3").map((r) => r.id);
    // hold the runner with a slow job
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const runId = t.ctx.runner.start("test", "manual", {}, async () => { await hold; return { status: "ok" }; });
    let r = await json(t, "POST", `/api/items/${ids[0]}/unbookmark`);
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ queued: true, position: 1, waiting_for: "test" });
    r = await json(t, "POST", `/api/items/${ids[1]}/unbookmark`);
    expect(r.body.position).toBe(2);
    await json(t, "POST", `/api/items/${ids[2]}/unbookmark`);
    const d = (await json(t, "GET", "/api/data")).body;
    expect(d.items.find((i: any) => i.id === ids[0]).unbookmarkQueued).toBe(true);
    expect((await json(t, "GET", "/api/status")).body.unbookmark_queue).toBe(3);
    // cancel one
    expect((await json(t, "DELETE", `/api/items/${ids[1]}/unbookmark`)).status).toBe(200);
    expect((await json(t, "DELETE", `/api/items/${ids[1]}/unbookmark`)).status).toBe(404);
    // the running job finishes → queued ones run one after another
    release();
    await t.ctx.runner.wait(runId);
    for (let i = 0; i < 100 && (one(t.ctx.db, "SELECT COUNT(*) n FROM items WHERE id IN (?,?) AND status='archived'", ids[0], ids[2]).n < 2); i++) {
      await new Promise((res) => setTimeout(res, 50));
      const cur = t.ctx.runner.current; if (cur) await t.ctx.runner.wait(cur.id);
    }
    expect(one(t.ctx.db, "SELECT status FROM items WHERE id=?", ids[0]).status).toBe("archived");
    expect(one(t.ctx.db, "SELECT status FROM items WHERE id=?", ids[2]).status).toBe("archived");
    expect(one(t.ctx.db, "SELECT status, unbookmark_queued_at q FROM items WHERE id=?", ids[1])).toMatchObject({ status: "active", q: null });
    expect(drainUnbookmarks(t.ctx)).toBeNull();
    // nothing running → immediate job as before
    const ids2 = rows(t.ctx.db, "SELECT id FROM items WHERE status='active' AND source='seed' ORDER BY save_seq DESC LIMIT 1").map((x) => x.id);
    const run = await runJob(t, "POST", `/api/items/${ids2[0]}/unbookmark`);
    expect(run.status).toBe("ok");
  }, 120000);
});

describe("disabled buttons explain why (web/src/lib/reasons.ts)", () => {
  it("names the running job, missing X, missing seed", () => {
    expect(disabledReason({ running: { kind: "eval" } })).toBe("Waiting for the accuracy test to finish");
    expect(disabledReason({ running: { kind: "refresh" } })).toBe("Waiting for Refresh to finish");
    expect(disabledReason({ running: { kind: "reclassify", stage: "Re-tagging 3/600" } })).toBe("Waiting for Re-tag library to finish");
    expect(disabledReason({ needsX: true, xConnected: false })).toBe("Connect X in Settings");
    expect(disabledReason({ needsSeed: true, seedDone: false })).toBe("Prepare seed first (Settings › Classifier)");
    expect(disabledReason({ needsX: true, xConnected: true, running: null })).toBeNull();
    // the most useful reason first: X before a running job
    expect(disabledReason({ needsX: true, xConnected: false, running: { kind: "eval" } })).toBe("Connect X in Settings");
  });
});
