import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { setup, json, req, runJob, KEYS, type T } from "./helpers.js";
import { readRules } from "../server/src/classify/rules.js";
import { loadIndex } from "../server/src/classify/knn.js";
import { Scheduler } from "../server/src/jobs/scheduler.js";
import { goldenCompare } from "./golden.js";
import { SAMPLE_SIZE } from "../mocks/sample.js";

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
const item = (t: T, id: string) => t.ctx.db.prepare("SELECT * FROM items WHERE id=?").get(id) as any;

describe("X operations", () => {
  it("T8 unbookmark → DELETE on the right path, archived; 404 leaves it unchanged", async () => {
    t = await setup();
    const id = t.mock.state.bookmarks[2];
    const run = await runJob(t, "POST", `/api/items/${id}/unbookmark`);
    expect(run.status).toBe("ok");
    const del = t.mock.state.calls.filter((c) => c.route === "x.delete");
    expect(new URL(del[0].url!).pathname).toBe(`/2/users/${t.mock.state.user.id}/bookmarks/${id}`);
    expect(item(t, id).status).toBe("archived");
    expect(run.cost_x).toBeCloseTo(0.005, 6);
    const d = await json(t, "GET", "/api/data");
    expect(d.body.items.find((i: any) => i.id === id)).toBeUndefined();
    const ar = await json(t, "GET", "/api/archive");
    expect(ar.body[0].id).toBe(id);
    // 404: not on X any more
    const other = t.mock.state.bookmarks[3];
    t.mock.state.bookmarks = t.mock.state.bookmarks.filter((x) => x !== other);
    const r2 = await runJob(t, "POST", `/api/items/${other}/unbookmark`);
    expect(r2.status).toBe("failed");
    expect(item(t, other).status).toBe("active");
  });

  it("T17 X 429 → partial, resume time shown, no data loss", async () => {
    t = await setup();
    t.mock.addNew(15);
    const reset = Math.floor(Date.now() / 1000) + 600;
    t.mock.state.faults["x.bookmarks"] = [{ status: 429, headers: { "x-rate-limit-reset": String(reset) }, times: 1 }];
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("partial");
    expect(run.error).toMatch(/X rate limit, resumes at \d\d:\d\d/);
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM items").get() as any).n).toBe(SAMPLE_SIZE);
    expect(t.ctx.settings.get("rate_limited_until")).toBe(new Date(reset * 1000).toISOString());
    const again = await runJob(t, "POST", "/api/sync/refresh");
    expect(again.status).toBe("ok");
    expect(again.stats.new).toBe(15);
    expect(t.ctx.settings.get("rate_limited_until")).toBeNull();
  });

  it("T18 expired access token is refreshed and the new refresh token saved", async () => {
    t = await setup();
    const before = t.ctx.secrets.tokens()!;
    t.ctx.secrets.setTokens({ ...before, expires_at: new Date(Date.now() - 1000).toISOString() });
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    const after = t.ctx.secrets.tokens()!;
    expect(after.access_token).not.toBe(before.access_token);
    expect(after.refresh_token).not.toBe(before.refresh_token);
    expect(Date.parse(after.expires_at)).toBeGreaterThan(Date.now() + 3600_000);
    // the old refresh token is dead (rotation) → a stale refresh disconnects cleanly
    t.ctx.secrets.setTokens({ ...after, refresh_token: before.refresh_token, expires_at: new Date(0).toISOString() });
    const r2 = await runJob(t, "POST", "/api/sync/refresh");
    expect(r2.status).toBe("failed");
    expect(r2.error).toMatch(/Reconnect X/);
    const st = await json(t, "GET", "/api/status");
    expect(st.body.keys.x_connected).toBe(false);
  });

  it("T25 second trigger while busy → 409", async () => {
    t = await setup();
    t.mock.addNew(3);
    const a = await json(t, "POST", "/api/sync/refresh");
    const b = await json(t, "POST", "/api/sync/fetch-all");
    expect(a.status).toBe(202);
    expect(b.status).toBe(409);
    expect(b.body).toMatchObject({ error: "busy", run_id: a.body.run_id });
    await t.ctx.runner.wait(a.body.run_id);
  });
});

describe("security", () => {
  it("T19 secrets: 0600, never in /api responses, logs, DB or export", async () => {
    t = await setup();
    t.mock.addNew(2);
    // go through the API for saving too
    for (const [k, v] of Object.entries(KEYS)) {
      const r = await json(t, "PUT", `/api/secrets/${k}`, { value: v });
      expect(r.body).toEqual({ set: true, last4: v.slice(-4) });
    }
    const { connectX } = await import("./helpers.js");
    await connectX(t);
    await runJob(t, "POST", "/api/sync/refresh");
    await json(t, "POST", "/api/secrets/openai_api_key/test");
    t.mock.state.faults["openai.responses"] = [{ status: 401, times: 10 }];
    await runJob(t, "POST", "/api/sync/fetch-all");
    expect(fs.statSync(path.join(t.dir, "secrets.json")).mode & 0o777).toBe(0o600);
    const tokens = t.ctx.secrets.tokens()!;
    const needles = [...Object.values(KEYS), tokens.access_token, tokens.refresh_token!];
    const bodies: string[] = [];
    const runs = (await json(t, "GET", "/api/runs?limit=200")).body;
    for (const p of ["/api/data", "/api/status", "/api/settings", "/api/runs?limit=200", "/api/export", "/api/rules", "/api/diagnostics", "/api/review", "/api/folders", "/api/x/callback-url", ...runs.map((r: any) => `/api/runs/${r.id}`)]) {
      bodies.push(await (await req(t, "GET", p)).text());
    }
    const hay = bodies.join("\n");
    t.ctx.db.pragma("wal_checkpoint(TRUNCATE)");
    const files = [path.join(t.dir, "xcache.db"), ...fs.readdirSync(path.join(t.dir, "logs")).map((f) => path.join(t.dir, "logs", f))];
    const dump = (t.ctx.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map((r) => JSON.stringify(t.ctx.db.prepare(`SELECT * FROM ${r.name}`).all())).join("\n");
    for (const n of needles) {
      expect(hay.includes(n), `api leaks ${n.slice(0, 6)}`).toBe(false);
      expect(dump.includes(n), `db leaks ${n.slice(0, 6)}`).toBe(false);
      for (const f of files) expect(fs.readFileSync(f).includes(n), `${f} leaks ${n.slice(0, 6)}`).toBe(false);
    }
    // the frontend bundle (when built) never contains a key-like literal
    const dist = path.join(t.cfg.webDist, "assets");
    if (fs.existsSync(dist)) for (const f of fs.readdirSync(dist)) {
      const s = fs.readFileSync(path.join(dist, f), "utf8");
      for (const n of needles) expect(s.includes(n)).toBe(false);
      expect(/sk-(proj-)?[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}/.test(s)).toBe(false);
    }
  });

  it("T20 CSRF: mutations without X-XCache or with a foreign Origin → 403", async () => {
    t = await setup({ connect: false });
    expect((await req(t, "POST", "/api/sync/refresh", undefined, { "X-XCache": "" })).status).toBe(403);
    expect((await req(t, "POST", "/api/sync/refresh", undefined, { Origin: "https://evil.example" })).status).toBe(403);
    const noOrigin = await t.app.request("http://127.0.0.1:8080/api/sync/refresh", { method: "POST", headers: { Host: "127.0.0.1:8080", "X-XCache": "1" } });
    expect(noOrigin.status).toBe(403);
    expect((await req(t, "PUT", "/api/secrets/openai_api_key", { value: "sk-attacker-000000" }, { Origin: "http://evil.example" })).status).toBe(403);
    expect((await req(t, "DELETE", "/api/secrets/openai_api_key", undefined, { "X-XCache": "0" })).status).toBe(403);
    expect(t.ctx.secrets.get("openai_api_key")).toBe(KEYS.openai_api_key);
    // GET is fine
    expect((await req(t, "GET", "/api/status")).status).toBe(200);
  });

  it("APP_PASSWORD requires Basic auth except /api/health", async () => {
    t = await setup({ connect: false, over: { appPassword: "pi-pass-123" } });
    expect((await req(t, "GET", "/api/health")).status).toBe(200);
    expect((await req(t, "GET", "/api/status")).status).toBe(401);
    expect((await req(t, "GET", "/api/status", undefined, { Authorization: "Basic " + Buffer.from("me:pi-pass-123").toString("base64") })).status).toBe(200);
  });
});

describe("filing, rules, folders", () => {
  it("T21 To sort file + always for @author → confirmed, correction, rule, labelled set grows", async () => {
    t = await setup();
    const [id] = t.mock.addNew(1, { templates: [[...t.mock.seed.byId.values()].find((s) => s.folder === "web-frontend" && t.mock.seed.raw.get(s.id).__typename === "Tweet")!.id] });
    t.mock.state.overrides.set(id, { jev: { pass1: "web-frontend", pass2: "open-source", p: 0.6 } });
    await runJob(t, "POST", "/api/sync/refresh");
    expect(item(t, id).state).toBe("to_sort");
    const n0 = loadIndex(t.ctx).ids.length;
    const handle = JSON.parse(item(t, id).data_json).author.handle;
    const r = await json(t, "POST", `/api/items/${id}/file`, { slug: "web-frontend", make_rule: { type: "author", value: handle } });
    expect(r.status).toBe(200);
    expect(r.body.item).toMatchObject({ folder: "web-frontend", state: "confirmed" });
    expect(item(t, id).state).toBe("confirmed");
    const corr = t.ctx.db.prepare("SELECT * FROM corrections WHERE item_id=?").get(id) as any;
    expect(corr).toMatchObject({ to_slug: "web-frontend" });
    expect(corr.made_rule_id).toBeTruthy();
    const rule = readRules(t.ctx.paths.rules).rules.find((x) => x.id === corr.made_rule_id)!;
    expect(rule).toMatchObject({ folder: "web-frontend", enabled: true, when: { author: handle } });
    expect(loadIndex(t.ctx).ids.length).toBe(n0 + 1);
    // the YAML file keeps its header comments
    expect(fs.readFileSync(t.ctx.paths.rules, "utf8")).toMatch(/^# rules.yaml/);
  });

  it("T22 suggest folders approve → folder created, items filed, next classify sees the new letter", async () => {
    t = await setup();
    const ids = t.mock.addNew(6);
    for (const id of ids) t.mock.state.overrides.set(id, { luna: { slug: "other", p: 0.8 }, jev: { pass1: "other", pass2: "other", p: 0.8 } });
    await runJob(t, "POST", "/api/sync/refresh");
    expect((await json(t, "GET", "/api/status")).body.other_pile_count).toBe(6);
    const g = await runJob(t, "POST", "/api/suggestions/generate");
    expect(g.status).toBe("ok");
    const sug = (await json(t, "GET", "/api/suggestions")).body;
    expect(sug.length).toBeGreaterThan(0);
    const ap = await json(t, "POST", `/api/suggestions/${sug[0].id}/approve`, { name: "Maker / hardware" });
    expect(ap.status).toBe(200);
    const slug = ap.body.slug;
    expect(ap.body.filed).toBe(sug[0].item_ids.length);
    for (const id of sug[0].item_ids) expect(item(t, id)).toMatchObject({ state: "confirmed", folder_slug: slug });
    expect(t.ctx.settings.get("taxonomy_version")).toBe(2);
    expect(fs.readFileSync(t.ctx.paths.taxonomy, "utf8")).toContain("Maker / hardware");
    const tax = (await json(t, "GET", "/api/taxonomy")).body;
    expect(tax.letterOf[slug]).toBe("U");
    expect(tax.other.letter).toBe("V");
    const d = await json(t, "GET", "/api/data");
    expect(d.body.folders.find((f: any) => f.slug === slug).count).toBe(sug[0].item_ids.length);
    // next classify includes the new option
    t.mock.addNew(1);
    await runJob(t, "POST", "/api/sync/refresh");
    const lastJev = t.mock.state.calls.filter((c) => c.route === "typesafe.systemone").pop()!;
    expect(lastJev.body.options).toContain(slug);
    expect(lastJev.body.options[lastJev.body.options.length - 1]).toBe("other");
  });

  it("folders: add + edit bump taxonomy_version; settings validation", async () => {
    t = await setup({ connect: false });
    const a = await json(t, "POST", "/api/folders", { name: "Robotics", description: "Robots and ROS" });
    expect(a.status).toBe(200);
    const e = await json(t, "PATCH", `/api/folders/${a.body.slug}`, { description: "Robots, ROS, actuators" });
    expect(e.body.description).toBe("Robots, ROS, actuators");
    expect(t.ctx.settings.get("taxonomy_version")).toBe(3);
    expect((await json(t, "PUT", "/api/settings", { thresholds: { luna_min_p: 1.4 } })).status).toBe(400);
    expect((await json(t, "PUT", "/api/settings", { schedule_hours: 5 })).status).toBe(400);
    const ok = await json(t, "PUT", "/api/settings", { thresholds: { luna_min_p: 0.9 }, schedule_hours: 6, budget_monthly_usd: 3, public_base_url: "https://pi.tail1234.ts.net/" });
    expect(ok.body).toMatchObject({ schedule_hours: 6, budget_monthly_usd: 3, public_base_url: "https://pi.tail1234.ts.net" });
    expect(ok.body.thresholds.luna_min_p).toBe(0.9);
    const cb = await t.app.request("http://pi.tail1234.ts.net/api/x/callback-url", { headers: { Host: "pi.tail1234.ts.net" } });
    expect(((await cb.json()) as any).current).toBe("https://pi.tail1234.ts.net/auth/x/callback");
    const cb2 = await json(t, "GET", "/api/x/callback-url");
    expect(cb2.body.current).toBe("http://127.0.0.1:8080/auth/x/callback");
  });

  it("removed on X: keep and drop", async () => {
    t = await setup();
    const gone = t.mock.state.bookmarks[1];
    t.mock.state.bookmarks = t.mock.state.bookmarks.filter((x) => x !== gone);
    await runJob(t, "POST", "/api/sync/fetch-all");
    expect(item(t, gone).status).toBe("removed_on_x");
    expect((await json(t, "GET", "/api/data")).body.items.find((i: any) => i.id === gone).removedOnX).toBe(true);
    expect((await json(t, "POST", `/api/items/${gone}/keep`)).body.item.removedOnX).toBe(false);
    t.ctx.db.prepare("UPDATE items SET status='removed_on_x' WHERE id=?").run(gone);
    await json(t, "POST", `/api/items/${gone}/drop`);
    expect(item(t, gone).status).toBe("archived");
  });

  it("re-classify preview writes nothing; apply keeps folders unless confident", async () => {
    t = await setup();
    const ids = t.mock.addNew(4);
    await runJob(t, "POST", "/api/sync/refresh");
    const before = (t.ctx.db.prepare("SELECT COUNT(*) n FROM decisions").get() as any).n;
    const est = await json(t, "POST", "/api/classify/estimate", { scope: "all_sync" });
    expect(est.body.items).toBe(4);
    const pv = await runJob(t, "POST", "/api/classify/reclassify", { scope: "all_sync", dry: true });
    expect(pv.result.mode).toBe("preview");
    expect(pv.result.changes).toHaveLength(4);
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM decisions").get() as any).n).toBe(before);
    const seedOnly = await json(t, "POST", "/api/classify/estimate", { folder: "flutter-dart" });
    const syncInFolder = (t.ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE folder_slug='flutter-dart' AND source='sync'").get() as any).n;
    expect(seedOnly.body.items).toBe(syncInFolder); // seed items only when listed explicitly
    const ap = await runJob(t, "POST", "/api/classify/reclassify", { item_ids: [ids[0]], dry: false });
    expect(ap.result.mode).toBe("apply");
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM decisions").get() as any).n).toBe(before + 1);
  });
});

describe("setup, eval, scheduler, diagnostics, key tests", () => {
  it("seed setup embeds + captions every seed post and is resumable", async () => {
    t = await setup({ connect: false, seedSetup: false });
    t.mock.state.faults["gemini.embed"] = [{ status: 500, times: 4 * 10 }];
    const r1 = await runJob(t, "POST", "/api/setup/seed");
    expect(r1.status).toBe("partial");
    const p1 = (await json(t, "GET", "/api/status")).body.seed_setup;
    expect(p1.embedded).toBeLessThan(SAMPLE_SIZE);
    const r2 = await runJob(t, "POST", "/api/setup/seed");
    expect(r2.status).toBe("ok");
    const p2 = (await json(t, "GET", "/api/status")).body.seed_setup;
    expect(p2).toMatchObject({ embedded: SAMPLE_SIZE, total: SAMPLE_SIZE, done: true });
    expect(p2.captioned).toBe(p2.images_total);
    expect((await json(t, "POST", "/api/setup/seed", { batch: true })).status).toBe(400);
  }, 180000);

  it("accuracy eval writes report.json + report.html with a recommendation", async () => {
    t = await setup({ connect: false });
    const run = await runJob(t, "POST", "/api/eval/run", { limit: SAMPLE_SIZE });
    expect(["ok", "partial"]).toContain(run.status);
    const le = (await json(t, "GET", "/api/eval/latest")).body;
    expect(le.report.usable).toBeGreaterThan(SAMPLE_SIZE * 0.95);
    expect(le.report.layers.knn_k10).toBeGreaterThan(0.5);
    expect(le.report.confusion.matrix).toHaveLength(21);
    expect(le.report.recommended?.precision ?? 1).toBeGreaterThanOrEqual(0.97);
    const html = await req(t, "GET", le.html);
    expect(html.status).toBe(200);
    expect(await html.text()).toContain("Accuracy test");
    // eval doesn't touch items
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM decisions").get() as any).n).toBe(0);
    if (le.report.recommended) {
      const ap = await json(t, "POST", "/api/eval/apply");
      expect(ap.body.thresholds.luna_min_p).toBe(le.report.recommended.thresholds.luna_min_p);
    }
  }, 300000);

  it("scheduler: off by default; runs when due; pauses over budget", async () => {
    t = await setup();
    const s = new Scheduler(t.ctx, 1e9);
    expect(s.state().enabled).toBe(false);
    expect(await s.tick()).toBeNull();
    t.ctx.settings.set("schedule_hours", 6);
    const id = await s.tick();
    expect(id).toBeTruthy();
    await t.ctx.runner.wait(id!);
    expect((t.ctx.db.prepare("SELECT trigger FROM runs WHERE id=?").get(id) as any).trigger).toBe("schedule");
    expect(await s.tick()).toBeNull(); // not due again for 6 h
    t.ctx.settings.set("last_refresh_at", new Date(Date.now() - 7 * 3600_000).toISOString());
    t.ctx.settings.set("budget_monthly_usd", 0.000001);
    expect(s.state().paused).toBe("budget");
    expect(await s.tick(Date.now() + 3600_000)).toBeNull();
    // minutes: 10-minute schedule counts from the last refresh; the retry floor never exceeds the interval
    t.ctx.settings.set("budget_monthly_usd", 50);
    t.ctx.settings.set("schedule_minutes", 10);
    const last = new Date(Date.now() - 4 * 60_000).toISOString();
    t.ctx.settings.set("last_refresh_at", last);
    const s2 = new Scheduler(t.ctx, 1e9); // a fresh scheduler: no recent attempt to wait out
    const st = s2.state();
    expect(st.minutes).toBe(10);
    expect(Date.parse(st.next_at!) - Date.parse(last)).toBe(10 * 60_000);
    expect(await s2.tick()).toBeNull();
    const id2 = await s2.tick(Date.parse(last) + 11 * 60_000);
    expect(id2).toBeTruthy();
    await t.ctx.runner.wait(id2!);
    expect(s2.state().cost.empty_poll).toBe(0.01);
    expect(s2.state().cost.new_per_month).toBeGreaterThanOrEqual(0);
  });

  it("key Test buttons and diagnostics", async () => {
    t = await setup();
    for (const k of ["x_client_id", "openai_api_key", "gemini_api_key", "typesafe_api_key"]) {
      const r = await json(t, "POST", `/api/secrets/${k}/test`);
      expect(r.body.ok, k + " " + r.body.detail).toBe(true);
    }
    t.mock.state.faults["typesafe.models"] = [{ status: 401 }];
    const bad = await json(t, "POST", "/api/secrets/typesafe_api_key/test");
    expect(bad.body).toMatchObject({ ok: false });
    expect(bad.body.detail).toMatch(/401/);
    for (const d of ["v1", "v2", "v3", "v4", "v6", "v11"]) {
      const run = await runJob(t, "POST", `/api/diagnostics/${d}`);
      expect(run.status, d + " " + run.error).toBe("ok");
    }
    expect(t.ctx.settings.get("logprobs_supported")).toBe(true);
    t.mock.state.noLogprobs = true;
    const v1 = await runJob(t, "POST", "/api/diagnostics/v1");
    expect(v1.status).toBe("failed");
    expect(t.ctx.settings.effectivePolicyMode()).toBe("nologprobs");
  });
});

describe("T23 enrichment golden", () => {
  it("the stored shape of a post stays as it was", () => {
    const r = goldenCompare(path.resolve("tests/fixtures/golden.json"));
    expect(r.total).toBeGreaterThan(20);
    expect(r.diffs).toEqual([]);
  });
});
