import http from "node:http";
import zlib from "node:zlib";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { setup, json, req, runJob, type T } from "./helpers.js";
import { AT_ONCE } from "../server/src/jobs/sync.js";
import { library } from "../server/src/search.js";

let t: T;
afterEach(async () => { await t?.close(); });
const latency = (ms: number) => fetch(`${t.mock.url}/__control`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ latencyMs: ms }) });
/** Templates by different authors (so posts don't wait for each other), oldest last like X lists them. */
const byAuthor = (n: number) => { const seen = new Set<string>(), out: string[] = []; for (const s of t.mock.seed.byId.values()) if (!seen.has(s.author)) { seen.add(s.author); out.push(s.id); if (out.length === n) break; } return out; };
const savedIds = () => (t.ctx.db.prepare("SELECT id FROM items WHERE source='sync' ORDER BY save_seq DESC").all() as { id: string }[]).map((r) => r.id);

describe("refresh prepares a few posts at once", () => {
  it("up to three together, saved in X's order", async () => {
    t = await setup();
    const ids = t.mock.addNew(9, { templates: byAuthor(9) });
    await latency(120);
    const arrived: string[] = [];
    t.ctx.bus.on((e: any) => { if (e.type === "item.added") arrived.push(e.data.item.id); });
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    const { peak } = t.mock.state.busy["typesafe.systemone"]!;
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(AT_ONCE);
    expect(savedIds()).toEqual(ids);
    expect(arrived).toEqual([...ids].reverse());
  });

  it("stopping halfway leaves no gap: only the oldest are in, and the next refresh brings the rest", async () => {
    t = await setup();
    const tpl = byAuthor(8), ids = t.mock.addNew(8, { templates: tpl });
    const bad = ids[4]; // the 4th oldest
    t.mock.state.overrides.set(bad, { jev: { status: 402 } });
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run).toMatchObject({ status: "failed" });
    expect(run.error).toMatch(/TypeSafe is out of credit/);
    expect(savedIds()).toEqual(ids.slice(5));
    const spent = t.ctx.db.prepare("SELECT COUNT(*) n FROM api_calls").get();
    await new Promise((r) => setTimeout(r, 200));
    expect(t.ctx.db.prepare("SELECT COUNT(*) n FROM api_calls").get()).toEqual(spent); // nothing still running
    t.mock.state.overrides.delete(bad);
    expect((await runJob(t, "POST", "/api/sync/refresh")).stats.new).toBe(5);
    expect(savedIds()).toEqual(ids);
  });

  it("posts by one author wait for each other, so each sees where the earlier ones went", async () => {
    t = await setup();
    t.mock.addNew(3, { templates: Array(3).fill(byAuthor(1)[0]) });
    await latency(20);
    expect((await runJob(t, "POST", "/api/sync/refresh")).status).toBe("ok");
    expect(t.mock.state.busy["typesafe.systemone"]!.peak).toBe(1);
  });
});

describe("accuracy tests reuse answers", () => {
  it("a repeat costs nothing and gives the same result; a changed question is asked again; fresh asks everything", async () => {
    t = await setup();
    const paid = () => (t.ctx.db.prepare("SELECT COUNT(*) n FROM api_calls WHERE provider IN ('openai','typesafe')").get() as { n: number }).n;
    const test = async (body: object) => { const before = paid(), run = await runJob(t, "POST", "/api/eval/run", body); expect(run.status).toBe("ok"); return { calls: paid() - before, run, report: (await json(t, "GET", "/api/eval/latest")).body.report }; };
    const a = await test({ limit: 30 });
    expect(a.calls).toBeGreaterThanOrEqual(60);
    const b = await test({ limit: 30 });
    expect(b.calls).toBe(0);
    expect(b.run.cost_total).toBe(0);
    expect(b.run.stats).toMatchObject({ answers_reused: 60, answers_asked: 0 });
    expect(b.report.summary).toEqual(a.report.summary);
    const one = (t.ctx.db.prepare("SELECT id FROM items WHERE status='active' ORDER BY save_seq DESC LIMIT 1").get() as { id: string }).id;
    t.ctx.db.prepare("UPDATE items SET caption='Something else entirely' WHERE id=?").run(one);
    const c = await test({ limit: 30 });
    expect(c.calls).toBeGreaterThanOrEqual(2);
    expect(c.calls).toBeLessThan(20); // that post, and any that use it as an example
    expect((await test({ limit: 30, fresh: true })).calls).toBeGreaterThanOrEqual(60);
  });
  it("a repeat doesn't hold up the app: other requests get in between posts", async () => {
    t = await setup();
    await runJob(t, "POST", "/api/eval/run", { limit: 60 });
    // posts finished in each turn of the event loop
    let turn = 0, going = true; const done: number[] = [];
    const next = () => { turn++; if (going) setImmediate(next); };
    next();
    t.ctx.bus.on((e) => { if (e.type === "run.progress" && /^Accuracy test \d/.test((e.data as { stage: string }).stage)) done[turn] = (done[turn] ?? 0) + 1; });
    await runJob(t, "POST", "/api/eval/run", { limit: 60 });
    going = false;
    const each = done.filter(Boolean);
    expect(each.reduce((a, n) => a + n, 0)).toBe(60);
    expect(Math.max(...each)).toBeLessThanOrEqual(t.cfg.concurrency);
  });
  it("an answer it couldn't use isn't reused for the retry", async () => {
    t = await setup();
    t.mock.state.faults["openai.responses"] = [{ status: 200, body: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }, times: 1 }];
    const run = await runJob(t, "POST", "/api/eval/run", { limit: 1 });
    expect(run).toMatchObject({ status: "ok", stats: { errors: 0 } });
  });
});

describe("compression", () => {
  it("JSON and app files are compressed, identical once unpacked; pictures, ranges and the event stream aren't touched", async () => {
    t = await setup({ connect: false });
    const plain = await req(t, "GET", "/api/data");
    expect(plain.headers.get("content-encoding")).toBeNull();
    const want = await plain.text();
    for (const [enc, open] of [["br", zlib.brotliDecompressSync], ["gzip", zlib.gunzipSync]] as const) {
      const r = await req(t, "GET", "/api/data", undefined, { "Accept-Encoding": enc });
      expect(r.headers.get("content-encoding")).toBe(enc);
      expect(r.headers.get("vary")).toMatch(/Accept-Encoding/);
      const body = Buffer.from(await r.arrayBuffer());
      expect(Number(r.headers.get("content-length"))).toBe(body.length);
      expect(body.length).toBeLessThan(want.length / 3);
      expect(open(body).toString()).toBe(want);
      expect((await req(t, "GET", "/api/data", undefined, { "Accept-Encoding": enc, "If-None-Match": r.headers.get("etag")! })).status).toBe(304);
    }
    const pic = JSON.parse(want).items.find((i: any) => i.media[0]?.src).media[0].src;
    const img = await req(t, "GET", `/${pic}`, undefined, { "Accept-Encoding": "br, gzip" });
    expect(img.headers.get("content-encoding")).toBeNull();
    expect((await req(t, "GET", "/api/health", undefined, { "Accept-Encoding": "br" })).headers.get("content-encoding")).toBeNull(); // too small to bother
    // over a real connection: the stream starts right away
    const srv = serve({ fetch: t.app.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise((r) => srv.once("listening", r));
    const first = await new Promise<{ type?: string; enc?: string; text: string }>((ok, no) => {
      const q = http.get({ port: (srv.address() as any).port, path: "/api/events", headers: { "accept-encoding": "br, gzip" } }, (r) => r.once("data", (d) => { ok({ type: r.headers["content-type"], enc: r.headers["content-encoding"], text: String(d) }); q.destroy(); }));
      q.on("error", no); setTimeout(() => no(new Error("no event in 5 s")), 5000).unref();
    });
    srv.close();
    expect(first).toMatchObject({ enc: undefined }); expect(first.type).toMatch(/event-stream/); expect(first.text).toMatch(/hello/);
  });
});

describe("after a post moves folder", () => {
  it("the folder tiles come on their own, the same as in the library", async () => {
    t = await setup({ connect: false });
    const it0 = (await json(t, "GET", "/api/data")).body.items[0];
    const to = it0.folder === "flutter-dart" ? "swiftui-ios" : "flutter-dart";
    expect((await json(t, "POST", `/api/items/${it0.id}/move`, { slug: to })).status).toBeLessThan(300);
    const r = await json(t, "GET", "/api/data/folders"), full = (await json(t, "GET", "/api/data")).body;
    expect(r.body).toEqual({ folders: full.folders, allCovers: full.allCovers });
    expect(JSON.stringify(r.body).length).toBeLessThan(JSON.stringify(full).length / 20);
  });
});

describe("the library kept in memory", () => {
  it("is never behind the database, whoever wrote and whether or not it said so", async () => {
    t = await setup();
    const get = async () => { const r = await req(t, "GET", "/api/data"); return { tag: r.headers.get("etag")!, data: JSON.parse(await r.text()) }; };
    const id = (await get()).data.items[5].id, one = async () => (await get()).data.items.find((i: any) => i.id === id);
    // a post waiting to be unbookmarked while another job runs, then cancelled
    const busy = (await json(t, "POST", "/api/eval/run", { limit: 40, fresh: true })).body.run_id;
    expect((await json(t, "POST", `/api/items/${id}/unbookmark`)).body.queued).toBe(true);
    expect((await one()).unbookmarkQueued).toBe(true);
    await json(t, "DELETE", `/api/items/${id}/unbookmark`);
    expect((await one()).unbookmarkQueued).toBeFalsy();
    await t.ctx.runner.wait(busy);
    // a bare write to each table it is made from
    for (const sql of ["UPDATE items SET caption='x' WHERE id=?", "UPDATE folders SET name=name WHERE slug=(SELECT folder_slug FROM items WHERE id=?)", "DELETE FROM embeddings WHERE item_id=?"]) {
      const before = await get();
      expect((await get()).tag).toBe(before.tag);
      t.ctx.db.prepare(sql).run(id);
      expect((await get()).tag).not.toBe(before.tag);
    }
    // what an agent sees comes from the same place
    expect(library(t.ctx).byId.has(id)).toBe(true);
    t.ctx.db.prepare("UPDATE items SET status='archived' WHERE id=?").run(id);
    expect(library(t.ctx).byId.has(id)).toBe(false);
    // the log of agents' reads isn't part of it: a read doesn't throw the copy away
    const kept = library(t.ctx);
    t.ctx.db.prepare("INSERT INTO mcp_calls (at, tool, args_json, ms, ok) VALUES ('x','y','{}',1,1)").run();
    expect(library(t.ctx)).toBe(kept);
  });
});
