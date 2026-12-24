import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import { setup, json, runJob, type T } from "./helpers.js";
import { AT_ONCE } from "../server/src/jobs/sync.js";
import { readRules, writeRules } from "../server/src/classify/rules.js";

let t: T;
afterEach(async () => { await t?.close(); });

const truth = (t: T, cloneId: string) => t.mock.seed.byId.get(t.mock.state.clones.get(cloneId)!)!.folder;
const dec = (t: T, id: string) => t.ctx.db.prepare("SELECT d.* FROM decisions d JOIN items i ON i.current_decision_id=d.id WHERE i.id=?").get(id) as any;
const item = (t: T, id: string) => t.ctx.db.prepare("SELECT * FROM items WHERE id=?").get(id) as any;
const calls = (t: T, route: string) => t.mock.state.calls.filter((c) => c.route === route).length;
/** a seed template from a folder with a raw fixture and images */
const tplIn = (t: T, folder: string, n = 0) => [...t.mock.seed.byId.values()].filter((s) => s.folder === folder && t.mock.seed.raw.get(s.id).__typename === "Tweet")[n].id;
const confident = (t: T, id: string) => { const f = truth(t, id); t.mock.state.overrides.set(id, { luna: { slug: f, p: 0.97 }, jev: { pass1: f, pass2: f, p: 0.95 }, gemini: f }); return f; };

describe("classification pipeline", () => {
  it("T9 all agree, high p → auto_filed with every layer recorded", async () => {
    t = await setup();
    const [id] = t.mock.addNew(1, { templates: [tplIn(t, "flutter-dart", 3)] });
    const f = confident(t, id);
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    const d = dec(t, id);
    expect(d.outcome).toBe("auto_filed");
    expect(d.final_slug).toBe(f);
    expect(d.policy_version).toBe("p1-logprobs");
    for (const k of ["knn_json", "luna_json", "jev_json"]) expect(JSON.parse(d[k])).toBeTruthy();
    expect(JSON.parse(d.luna_json).probs[f]).toBeGreaterThan(0.9);
    expect(JSON.parse(d.jev_json).agree).toBe(true);
    expect(item(t, id)).toMatchObject({ state: "filed", folder_slug: f });
    expect(d.cost_usd).toBeGreaterThan(0);
  });

  it("T10 Jev passes disagree → to_sort with the reason", async () => {
    t = await setup();
    const [id] = t.mock.addNew(1, { templates: [tplIn(t, "swiftui-ios", 2)] });
    const f = truth(t, id);
    t.mock.state.overrides.set(id, { luna: { slug: f, p: 0.97 }, jev: { pass1: f, pass2: "fonts-type", p: 0.9 }, gemini: f });
    await runJob(t, "POST", "/api/sync/refresh");
    const d = dec(t, id);
    expect(d.outcome).toBe("to_sort");
    expect(JSON.parse(d.reasons_json)).toContain("Jev changed its answer when the folder order changed");
    expect(item(t, id)).toMatchObject({ state: "to_sort", folder_slug: null, suggested_slug: f });
    const rv = await json(t, "GET", "/api/review");
    expect(rv.body[0].item.id).toBe(id);
    expect(rv.body[0].top3[0].slug).toBe(f);
  });

  it("T11 Other → to_sort, counted in the Other pile", async () => {
    t = await setup();
    const [id] = t.mock.addNew(1, { templates: [tplIn(t, "misc", 0)] });
    t.mock.state.overrides.set(id, { luna: { slug: "other", p: 0.9 }, jev: { pass1: "other", pass2: "other", p: 0.9 } });
    await runJob(t, "POST", "/api/sync/refresh");
    expect(dec(t, id).outcome).toBe("to_sort");
    expect(JSON.parse(dec(t, id).reasons_json)[0]).toBe("A model said none of your folders fit");
    const st = await json(t, "GET", "/api/status");
    expect(st.body.other_pile_count).toBe(1);
  });

  it("T12 no-logprobs → Luna p ignored, policy p1-nologprobs", async () => {
    t = await setup();
    t.mock.state.noLogprobs = true;
    const [id] = t.mock.addNew(1, { templates: [tplIn(t, "flutter-dart", 5)] });
    const f = confident(t, id);
    await runJob(t, "POST", "/api/sync/refresh");
    const d = dec(t, id);
    expect(d.policy_version).toBe("p1-nologprobs");
    expect(d.outcome).toBe("auto_filed");
    expect(JSON.parse(d.luna_json).p).toBeNull();
    expect(d.final_slug).toBe(f);
    // explicit mode switch
    t.ctx.settings.set("policy_mode", "nologprobs");
    expect(t.ctx.settings.effectivePolicyMode()).toBe("nologprobs");
  });

  it("T13 rule match → rule outcome, no OpenAI/TypeSafe calls", async () => {
    t = await setup();
    const doc = readRules(t.ctx.paths.rules);
    const r = doc.rules.find((x) => x.id === "a-ilse")!;
    expect(r.enabled).toBe(false); // shipped disabled
    r.enabled = true; writeRules(t.ctx.paths.rules, doc);
    const tpl = [...t.mock.seed.byId.values()].find((s) => s.block.startsWith("@ilse_demo "))!.id;
    const [id] = t.mock.addNew(1, { templates: [tpl] });
    const o0 = calls(t, "openai.responses"), ts0 = calls(t, "typesafe.systemone");
    await runJob(t, "POST", "/api/sync/refresh");
    expect(dec(t, id)).toMatchObject({ outcome: "rule", final_slug: "color-palettes" });
    expect(calls(t, "openai.responses")).toBe(o0);
    expect(calls(t, "typesafe.systemone")).toBe(ts0);
    expect(item(t, id).folder_slug).toBe("color-palettes");
  });

  for (const [route, label] of [["openai.responses", "Luna"], ["gemini.embed", "Gemini"], ["typesafe.systemone", "Jev"]] as const) {
    it(`T14 ${label} down → error outcome, to_sort, run partial, Retry works`, async () => {
      t = await setup();
      const [id] = t.mock.addNew(1, { templates: [tplIn(t, "dev-tips", 1)] });
      confident(t, id);
      t.mock.state.faults[route] = [{ status: 503, times: 40 }];
      const run = await runJob(t, "POST", "/api/sync/refresh");
      expect(run.status).toBe("partial");
      expect(dec(t, id).outcome).toBe("error");
      expect(item(t, id).state).toBe("to_sort");
      expect(JSON.parse(dec(t, id).reasons_json).join(" ")).toMatch(/unavailable \(HTTP 503\)/);
      t.mock.state.faults = {};
      const retry = await runJob(t, "POST", `/api/items/${id}/retry`);
      expect(retry.status).toBe("ok");
      expect(dec(t, id).outcome).toBe("auto_filed");
      expect(item(t, id).state).toBe("filed");
    });
  }

  it("T15 401 on a key → run fails fast, Settings shows the key failed", async () => {
    t = await setup();
    t.mock.addNew(8);
    t.mock.state.faults["openai.responses"] = [{ status: 401, times: 100 }];
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/OpenAI key rejected \(HTTP 401\)/);
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE source='sync'").get() as any).n).toBe(0);
    const st = await json(t, "GET", "/api/status");
    expect(st.body.keys.openai.ok).toBe(false);
    // fails fast: one try for each post already under way, no retries, and nothing after that
    const tried = t.ctx.db.prepare("SELECT COUNT(*) n, MAX(attempt) attempt FROM api_calls WHERE run_id=? AND provider='openai'").get(run.id) as { n: number; attempt: number };
    expect(tried.n).toBeLessThanOrEqual(AT_ONCE);
    expect(tried.attempt).toBe(1);
  });

  it("T16 429 / 529 with retry-after → backoff then success", async () => {
    t = await setup();
    const [id] = t.mock.addNew(1, { templates: [tplIn(t, "flutter-dart", 7)] });
    confident(t, id);
    t.mock.state.faults["typesafe.systemone"] = [{ status: 429, headers: { "retry-after": "0" }, times: 1 }, { status: 529, times: 1 }];
    t.mock.state.faults["gemini.embed"] = [{ status: 429, headers: { "retry-after": "0" }, times: 2 }];
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    expect(dec(t, id).outcome).toBe("auto_filed");
    const attempts = t.ctx.db.prepare("SELECT provider, http_status, attempt FROM api_calls WHERE run_id=? AND provider IN ('typesafe','gemini') ORDER BY id").all(run.id) as any[];
    expect(attempts.filter((a) => a.provider === "typesafe").map((a) => a.http_status)).toEqual([429, 529, 200]);
    expect(attempts.filter((a) => a.provider === "gemini").map((a) => a.http_status)).toEqual([429, 429, 200]);
  });

  it("T24 images > 6 and webp → Gemini gets ≤ 6 JPEG parts", async () => {
    t = await setup();
    const { modelImagesB64 } = await import("../server/src/enrich/media.js");
    const { embedItem } = await import("../server/src/classify/gemini.js");
    const imgs = Array.from({ length: 8 }, (_, i) => ({ url: `https://pbs.twimg.com/media/fake${i}?format=webp&name=large`, kind: "photo", w: 640, h: 480 }));
    const b64 = await modelImagesB64(t.ctx, imgs as any, null);
    expect(b64.length).toBe(6);
    for (const b of b64) expect(Buffer.from(b, "base64").subarray(0, 2).toString("hex")).toBe("ffd8");
    const e = await embedItem(t.ctx, "post", [...b64, b64[0]], null);
    expect(e.vector.length).toBe(768);
    const last = t.mock.state.calls.filter((c) => c.route === "gemini.embed").pop()!;
    expect(last.body.images).toBe(6);
    expect(new Set(last.body.mimes)).toEqual(new Set(["image/jpeg"]));
  });
});
