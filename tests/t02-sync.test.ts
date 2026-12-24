import { describe, it, expect, afterEach } from "vitest";
import { setup, json, runJob, snapshot, type T } from "./helpers.js";
import { SAMPLE_SIZE, sampleId } from "../mocks/sample.js";

let t: T;
afterEach(async () => { await t?.close(); });

const bookmarkCalls = (t: T, full = false) => t.mock.state.calls.filter((c) => c.route === "x.bookmarks" && c.url!.includes("expansions=") === full);
/** What X bills for the extras of these posts: everything in `includes`. */
const extras = (run: any) => run.api_calls.filter((c: any) => c.provider === "x").reduce((s: number, c: any) => s + (c.units.extras ?? 0), 0);
const xCost = (run: any) => run.cost_x;

describe("Refresh / Fetch all / Dry run", () => {
  it("T2 refresh: 3 new then known → 1 page, 3 stored, order, last_refresh_at", async () => {
    t = await setup();
    const ids = t.mock.addNew(3);
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    expect(bookmarkCalls(t)).toHaveLength(1);
    expect(new URL(bookmarkCalls(t)[0].url!).searchParams.get("max_results")).toBe("10");
    expect(run.stats.new).toBe(3);
    const top = t.ctx.db.prepare("SELECT id, save_seq, source FROM items ORDER BY save_seq DESC LIMIT 4").all() as any[];
    expect(top.map((r) => r.id)).toEqual([...ids, sampleId(SAMPLE_SIZE)]);
    expect(top[0].save_seq).toBe(SAMPLE_SIZE + 3);
    expect(t.ctx.settings.get("last_refresh_at")).toBeTruthy();
    // 10 posts, then the 3 new ones once more with their authors and pictures: X bills a post once a day, and each extra like a post
    expect(bookmarkCalls(t, true).map((c) => new URL(c.url!).searchParams.get("max_results"))).toEqual(["3"]);
    expect(extras(run)).toBeGreaterThanOrEqual(3);
    expect(xCost(run)).toBeCloseTo(0.01 + extras(run) * 0.001, 6);
    const d = await json(t, "GET", "/api/data");
    expect(d.body.items.slice(0, 3).map((i: any) => i.id)).toEqual(ids);
    expect(d.body.items[0].isNew).toBe(true);
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM decisions").get() as any).n).toBe(3);
  });

  it("T3 refresh: 25 new → 3 pages, 25 stored", async () => {
    t = await setup();
    t.mock.addNew(25);
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    expect(bookmarkCalls(t)).toHaveLength(3);
    expect(run.stats.new).toBe(25);
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE source='sync'").get() as any).n).toBe(25);
    const seqs = (t.ctx.db.prepare("SELECT id FROM items ORDER BY save_seq DESC LIMIT 25").all() as any[]).map((r) => r.id);
    expect(seqs).toEqual(t.mock.state.bookmarks.slice(0, 25));
  });

  it("T4 refresh: 0 new → 1 page, nothing stored, cost = 10 resources", async () => {
    t = await setup();
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    expect(bookmarkCalls(t)).toHaveLength(1);
    expect(run.stats.new).toBe(0);
    expect(bookmarkCalls(t, true)).toHaveLength(0);
    expect(run.cost_x).toBeCloseTo(0.01, 6);
  });

  it("T5 refresh: no known id within 800 → stops at 80 pages with a warning", async () => {
    t = await setup();
    t.mock.state.bookmarks = Array.from({ length: 900 }, (_, i) => String(2108000000000000000n + BigInt(i)));
    // nothing is stored for these made-up posts: a dry run is enough
    const run = await runJob(t, "POST", "/api/sync/dry-run", { mode: "refresh" });
    expect(bookmarkCalls(t)).toHaveLength(80);
    expect(run.stats.warnings?.[0]).toMatch(/800/);
  }, 120000);

  it("T6 fetch all: adds missing, flags removed only under the window rule", async () => {
    t = await setup();
    const removedRecent = t.mock.state.bookmarks[5];   // inside the window → flagged
    const removedOld = t.mock.state.bookmarks[600];    // also inside (total < 800) → flagged
    t.mock.state.bookmarks = t.mock.state.bookmarks.filter((x) => x !== removedRecent && x !== removedOld);
    // a post saved on x.com long ago that the app never saw: inserted mid-list
    const [mid] = t.mock.addNew(1);
    t.mock.state.bookmarks = [...t.mock.state.bookmarks.slice(1, 40), mid, ...t.mock.state.bookmarks.slice(40)];
    const before = t.ctx.db.prepare("SELECT id, status FROM items").all() as any[];
    const run = await runJob(t, "POST", "/api/sync/fetch-all");
    expect(run.status).toBe("ok");
    expect(run.stats.new).toBe(1);
    expect(bookmarkCalls(t)).toHaveLength(7 + 1); // 7 pages, and one step over the posts above the new one
    expect(bookmarkCalls(t, true)).toHaveLength(1);
    const st = (id: string) => (t.ctx.db.prepare("SELECT status FROM items WHERE id=?").get(id) as any).status;
    expect(st(removedRecent)).toBe("removed_on_x");
    expect(st(removedOld)).toBe("removed_on_x");
    const changed = before.filter((b) => st(b.id) !== b.status).map((b) => b.id).sort();
    expect(changed).toEqual([removedRecent, removedOld].sort());
    // the mid-list item sits right after its X neighbour
    const order = (t.ctx.db.prepare("SELECT id FROM items WHERE status!='archived' ORDER BY save_seq DESC").all() as any[]).map((r) => r.id);
    expect(order.indexOf(mid)).toBe(order.indexOf(t.mock.state.bookmarks[38]) + 1);
  });

  it("T6b fetch all over 800: nothing older than the window is flagged", async () => {
    t = await setup();
    const extra = t.mock.addNew(200); // 820 in total → X only returns 800
    const lastVisible = t.mock.state.bookmarks[799];
    const run = await runJob(t, "POST", "/api/sync/fetch-all");
    expect(run.stats.new).toBe(200);
    expect(run.stats.removed_flagged).toBe(0);
    expect(extra.length).toBe(200);
    expect(lastVisible).toBeTruthy();
  }, 180000);

  it("T7 dry run writes nothing but runs/api_calls", async () => {
    t = await setup();
    t.mock.addNew(4);
    const before = snapshot(t);
    const run = await runJob(t, "POST", "/api/sync/dry-run", { mode: "refresh" });
    expect(run.status).toBe("ok");
    expect(run.result.proposals).toHaveLength(4);
    const after = snapshot(t);
    if (after !== before) {
      const a = JSON.parse(before), b = JSON.parse(after);
      for (const k of Object.keys(b)) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) console.log("DIFF", k, JSON.stringify(b[k]).slice(0, 300), (a[k]||[]).length, b[k].length);
    }
    expect(after).toBe(before);
    const fa = await runJob(t, "POST", "/api/sync/dry-run", { mode: "fetch_all" });
    expect(fa.status).toBe("ok");
    expect(snapshot(t)).toBe(before);
  });
  it("X 401 on a token we think is valid → one refresh + retry; failed refresh → disconnected", async () => {
    t = await setup();
    t.mock.addNew(1);
    for (const k of t.mock.state.tokens.access.keys()) t.mock.state.tokens.access.set(k, 0); // X dropped the access token
    let run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    expect(run.stats.new).toBe(1);
    expect(t.mock.state.calls.filter((c) => c.route === "x.token").length).toBeGreaterThanOrEqual(1);
    expect(t.ctx.secrets.tokens()).toBeTruthy();
    // app revoked on x.com: the refresh token is rejected too
    for (const k of t.mock.state.tokens.access.keys()) t.mock.state.tokens.access.set(k, 0);
    t.mock.state.faults["x.token"] = [{ status: 400, body: { error: "invalid_grant" }, times: 1 }];
    run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/Reconnect X/);
    expect(t.ctx.secrets.tokens()).toBeFalsy();
    const st = await json(t, "GET", "/api/status");
    expect(st.body.keys.x_connected).toBe(false);
  });
});
