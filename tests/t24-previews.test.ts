/** Previews come from X's own API since its embed service closed to apps (December 2026). */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { setup, runJob, json, type T } from "./helpers.js";
import { SAMPLE_SIZE, samplePosts } from "../mocks/sample.js";
import { apiPost, mergeIncludes } from "../mocks/xShape.js";
import { fromXApi } from "../server/src/enrich/fromXApi.js";
import { normalize } from "../server/src/enrich/normalize.js";

let t: T;
afterEach(async () => { await t?.close(); });

const row = (id: string) => t.ctx.db.prepare("SELECT * FROM items WHERE id=?").get(id) as any;
const item = (id: string) => JSON.parse(row(id).data_json);
const full = () => t.mock.state.calls.filter((c) => c.route === "x.bookmarks" && c.url!.includes("expansions="));
const vec = (id: string) => (t.ctx.db.prepare("SELECT input_hash h FROM embeddings WHERE item_id=?").get(id) as any)?.h;
/** Stores a post the way the 24 Dec refresh did: text only, filed on that alone. */
function breakPost(id: string, folder = "misc") {
  const d = item(id);
  const bad = { id, url: `https://x.com/i/status/${id}`, status: "unavailable", reason: "Couldn’t load the preview from X’s embed service", author: { name: "", handle: "", avatar: null, verified: null }, createdAt: d.createdAt, segments: [{ t: "text", v: "only text" }], media: [], counts: {}, kinds: ["text"], year: d.year };
  t.ctx.db.prepare("UPDATE items SET status='unavailable', data_json=?, text_block='@ ()\nonly text', model_images_json='[]', tags_json='[\"wrong\"]', caption=NULL, folder_slug=?, state='filed', suggested_slug=NULL, unsure=1 WHERE id=?").run(JSON.stringify(bad), folder, id);
  t.ctx.db.prepare("UPDATE embeddings SET input_hash='text-only' WHERE item_id=?").run(id);
}

describe("previews from X's API", () => {
  it("shows the same post whether it came from the embed service or from X's API", () => {
    const diffs: string[] = [], cards: string[] = [], cut: string[] = [];
    // the golden cards mix fields X never sends together; the sample has the real kinds
    const golden = JSON.parse(fs.readFileSync("tests/fixtures/golden.json", "utf8")).map((c: any) => c.raw).filter((d: any) => !d?.card || d.card.name === "unified_card");
    let n = 0;
    for (const d of [...samplePosts().map((p) => p.raw), ...golden]) {
      if (d?.__typename !== "Tweet") continue;
      n++;
      const { post, includes } = apiPost(d, null), rec = { id: d.id_str };
      const want: any = normalize(rec, d).item, got: any = normalize(rec, fromXApi(post, mergeIncludes([includes]))).item;
      for (const k of new Set([...Object.keys(want), ...Object.keys(got)])) {
        if (["card", "kinds"].includes(k)) continue; // link cards are compared below: X's API describes them differently
        if (JSON.stringify(want[k] ?? null) !== JSON.stringify(got[k] ?? null)) diffs.push(`${d.id_str} ${k}: ${JSON.stringify(want[k])?.slice(0, 200)} → ${JSON.stringify(got[k])?.slice(0, 200)}`);
      }
      const a = want.card, b = got.card;
      if (!(a?.title === b?.title && a?.href === b?.href && !!a?.image === !!b?.image)) cards.push(d.id_str);
      // the known losses: an advert card, and a long post whose link is past the cut (X's API sends no title or picture for those)
      if (d.card && a && (d.card.name === "unified_card" || !d.text.includes(d.card.url))) cut.push(d.id_str);
    }
    expect(n).toBeGreaterThan(SAMPLE_SIZE);
    expect(diffs).toEqual([]);
    expect(cut.length).toBeGreaterThan(1);
    expect(cards.sort()).toEqual(cut.sort());
  });

  it("a refresh stores author, pictures and text, and never asks the closed service", async () => {
    t = await setup();
    const ids = t.mock.addNew(6);
    expect((await runJob(t, "POST", "/api/sync/refresh")).status).toBe("ok");
    for (const id of ids) {
      const want = t.mock.seed.byId.get(t.mock.state.clones.get(id)!)!, it = item(id);
      expect(it.status).toBe("ok");
      expect(it.author.handle).toBe(want.author);
      expect(it.author.avatar).toMatch(/^media\/avatars\//);
      for (const m of it.media) expect(fs.existsSync(path.join(t.dir, m.src))).toBe(true);
      expect(row(id).status).toBe("active");
    }
    expect(full()).toHaveLength(1);
  });

  it("if X fails while sending the details, nothing is stored and the next refresh gets all of it", async () => {
    t = await setup();
    const ids = t.mock.addNew(3);
    t.mock.state.faults["x.bookmarks"] = [{ type: "partial", times: 1 }, { status: 503, times: 9 }];
    const n = (t.ctx.db.prepare("SELECT COUNT(*) n FROM items").get() as any).n;
    const bad = await runJob(t, "POST", "/api/sync/refresh");
    expect(bad.status).toBe("failed");
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM items").get() as any).n).toBe(n);
    t.mock.state.faults = {};
    expect((await runJob(t, "POST", "/api/sync/refresh")).stats.new).toBe(3);
    for (const id of ids) expect(item(id).status).toBe("ok");
  });

  it("a refresh repairs posts stored without details: content, meaning, folder and tags; a folder chosen by hand stays", async () => {
    t = await setup();
    const ids = t.mock.addNew(13); // more than one page
    await runJob(t, "POST", "/api/sync/refresh");
    const good = Object.fromEntries(ids.map((id) => [id, { item: item(id), folder: row(id).folder_slug, seq: row(id).save_seq, hash: vec(id) }]));
    for (const id of ids) breakPost(id);
    await json(t, "POST", `/api/items/${ids[4]}/file`, { slug: "career-growth" });
    const [fresh] = t.mock.addNew(1);
    const n = (t.ctx.db.prepare("SELECT COUNT(*) n FROM items").get() as any).n;
    t.mock.state.calls.length = 0;
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    expect(run.stats).toMatchObject({ new: 1, repaired: 13 });
    expect(full()).toHaveLength(1);
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM items").get() as any).n).toBe(n + 1);
    for (const id of ids) {
      const r = row(id);
      expect(item(id)).toEqual(good[id].item);
      expect(r.status).toBe("active");
      expect(r.save_seq).toBe(good[id].seq);
      expect(r.folder_slug).toBe(id === ids[4] ? "career-growth" : good[id].folder);
      expect(JSON.parse(r.tags_json)).not.toContain("wrong");
      expect(vec(id)).toBe(good[id].hash);
    }
    expect(row(ids[4])).toMatchObject({ state: "confirmed", label_source: "user" });
    expect(row(fresh).save_seq).toBeGreaterThan(good[ids[0]].seq);
    // all fixed: the next refresh stops at the first post again
    t.mock.state.calls.length = 0;
    expect((await runJob(t, "POST", "/api/sync/refresh")).stats).toMatchObject({ new: 0, repaired: 0, pages: 1 });
    expect(full()).toHaveLength(0);
  }, 60000);

  it("a repaired post the models can't sort goes to To sort with its real content, not marked unsure", async () => {
    t = await setup();
    const [id] = t.mock.addNew(1);
    await runJob(t, "POST", "/api/sync/refresh");
    breakPost(id);
    t.mock.state.faults["typesafe.systemone"] = [{ status: 500, times: 50 }];
    expect((await runJob(t, "POST", "/api/sync/refresh")).stats).toMatchObject({ repaired: 1, errors: 1 });
    expect(row(id)).toMatchObject({ state: "to_sort", unsure: 0, status: "active" });
    expect(item(id).status).toBe("ok");
  });

  it("a post X sends without its author is kept as text and repaired once X sends it", async () => {
    t = await setup();
    const [id] = t.mock.addNew(1);
    t.mock.state.noDetails.add(id);
    expect((await runJob(t, "POST", "/api/sync/refresh")).stats.new).toBe(1);
    expect(item(id)).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/Refresh or Fetch all tries again/) });
    const decisions = () => (t.ctx.db.prepare("SELECT COUNT(*) n FROM decisions WHERE item_id=?").get(id) as any).n;
    expect((await runJob(t, "POST", "/api/sync/refresh")).stats.repaired).toBe(0);
    expect(decisions()).toBe(1); // still nothing to show: not sorted (and paid for) again
    t.mock.state.noDetails.clear();
    expect((await runJob(t, "POST", "/api/sync/refresh")).stats.repaired).toBe(1);
    expect(item(id).status).toBe("ok");
  });

  it("fetch all asks for details only where a post is new, stepping over the ones in between", async () => {
    t = await setup();
    const [a, b] = t.mock.addNew(2);
    const rest = t.mock.state.bookmarks.slice(2);
    t.mock.state.bookmarks = [...rest.slice(0, 40), a, ...rest.slice(40, 330), b, ...rest.slice(330)];
    const run = await runJob(t, "POST", "/api/sync/fetch-all");
    expect(run.stats).toMatchObject({ new: 2, removed_flagged: 0 });
    expect(full().map((c) => new URL(c.url!).searchParams.get("max_results"))).toEqual(["1", "1"]);
    for (const id of [a, b]) expect(item(id).status).toBe("ok");
    expect(run.cost_x).toBeLessThan((SAMPLE_SIZE + 2) * 0.001 + 0.03);
  }, 60000);

  it("a post bookmarked between the two readings doesn't push another one out", async () => {
    t = await setup();
    const ids = t.mock.addNew(3);
    const { readFull } = await import("../server/src/x/readFull.js");
    const run = t.ctx.db.prepare("INSERT INTO runs (kind, trigger, status, started_at, params_json) VALUES ('refresh','manual','ok','2026-12-24T00:00:00Z','{}')").run();
    const page = { token: null, ids: t.mock.state.bookmarks.slice(0, 10) };
    t.mock.addNew(1); // lands on top
    const got = await readFull(t.ctx, Number(run.lastInsertRowid), [page], new Set(ids));
    expect([...got.keys()].sort()).toEqual([...ids].sort());
  });
});
