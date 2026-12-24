import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { setup, runJob, json, type T } from "./helpers.js";
import { judgePrefix, judgeUser, pickExamples, authorHistory } from "../server/src/classify/judge.js";
import { loadTaxonomy } from "../server/src/taxonomy.js";

let t: T;
afterAll(async () => { await t?.close(); });

describe("decision v2 (judge)", () => {
  it("prompt: folder list stays, the guide is appended, the one-letter instruction is gone", async () => {
    t = await setup({ connect: false });
    const tax = loadTaxonomy(t.ctx.db, t.ctx.settings.get("taxonomy_version"));
    const guide = fs.readFileSync(t.ctx.paths.guide, "utf8");
    expect(guide).toContain("Is it a joke or chatter, or something real?");
    const p = judgePrefix(tax, guide);
    expect(p).toMatch(/^A = /m);
    expect(p).toContain("filing guide");
    expect(p).not.toContain("Answer with the single folder letter only");
    expect(p).toContain("runner-up");
    const u = judgeUser([], "@a (A)\nhello", "a screenshot", { handle: "a", counts: { "flutter-dart": 3 } }, (s) => s ?? "");
    expect(u).toContain("This author's earlier bookmarks: flutter-dart ×3.");
    expect(u.endsWith("New post:\n@a (A)\nhello\n[Image: a screenshot]")).toBe(true);
  });

  it("examples: the owner's confirmed labels come first; author history counts the author's other posts", () => {
    const ids = (t.ctx.db.prepare("SELECT id FROM items WHERE source='seed' ORDER BY save_seq DESC LIMIT 6").all() as { id: string }[]).map((r) => r.id);
    t.ctx.db.prepare("UPDATE items SET label_source='user', state='confirmed' WHERE id=?").run(ids[4]);
    const name = (s: string | null | undefined) => s ?? "";
    const plain = pickExamples(t.ctx, ids, 3, false, name).map((e) => e.id);
    expect(plain).toEqual(ids.slice(0, 3));
    const pref = pickExamples(t.ctx, ids, 3, true, name);
    expect(pref[0].id).toBe(ids[4]);
    expect(pref[0].confirmed).toBe(true);
    expect(pref.length).toBe(3);
    const row = t.ctx.db.prepare("SELECT id, json_extract(data_json,'$.author.handle') h FROM items WHERE source='seed' AND json_extract(data_json,'$.author.handle') IN (SELECT json_extract(data_json,'$.author.handle') FROM items GROUP BY 1 HAVING COUNT(*)>=3) LIMIT 1").get() as { id: string; h: string };
    const hist = authorHistory(t.ctx, row.h, row.id);
    expect(hist?.handle).toBe(row.h);
    expect(Object.values(hist!.counts).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(2);
    expect(authorHistory(t.ctx, "nobody-here", "x")).toBeNull();
  });

  it("eval with a v2 override records the decision config, the runner-up and images; v1 stays the default", async () => {
    const run = await runJob(t, "POST", "/api/eval/run", { limit: 8, label: "t10", decision: { engine: "v2", model: "gpt-6-luna", reasoning: "low", images: true, guide: true, user_examples: true } });
    expect(run.status).toBe("ok");
    const le = t.ctx.settings.get("latest_eval")!;
    const rep = JSON.parse(fs.readFileSync(path.join(t.ctx.paths.eval, le.dir, "report.json"), "utf8"));
    expect(rep.decision).toMatchObject({ engine: "v2", model: "gpt-6-luna", reasoning: "low", images: true, guide: true });
    expect(rep.label).toBe("t10");
    expect(rep.summary).toContain("t10: [judge gpt-6-luna · reasoning low · images · guide");
    expect(rep.layers.luna).toBeGreaterThan(0.5);
    expect(rep.layers.luna_or_runner_up).toBeGreaterThanOrEqual(rep.layers.luna);
    const items = JSON.parse(fs.readFileSync(path.join(t.ctx.paths.eval, le.dir, "items.json"), "utf8"));
    expect(items.decision.engine).toBe("v2");
    expect(items.items.every((x: any) => x.luna && typeof x.luna.runner_up === "string" && x.luna.reason)).toBe(true);
    // the judge calls carried images (mock meters image tokens) and reasoning tokens
    const calls = t.ctx.db.prepare("SELECT units_json FROM api_calls WHERE run_id=? AND provider='openai' AND endpoint LIKE '%judge%'").all(run.id) as { units_json: string }[];
    expect(calls.length).toBe(8);
    expect(calls.some((c) => JSON.parse(c.units_json).output_tokens > 100)).toBe(true);
    // a plain run is still v1
    const run2 = await runJob(t, "POST", "/api/eval/run", { limit: 4 });
    expect(run2.status).toBe("ok");
    const rep2 = JSON.parse(fs.readFileSync(path.join(t.ctx.paths.eval, t.ctx.settings.get("latest_eval")!.dir, "report.json"), "utf8"));
    expect(rep2.decision.engine).toBe("v1");
  });

  it("settings: engine v2 is accepted and the live classify path uses the judge", async () => {
    const r = await json(t, "PUT", "/api/settings", { decision_engine: "v2", decision_reasoning: "low", decision_images: true, decision_model: "gpt-6-sol" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ decision_engine: "v2", decision_reasoning: "low", decision_images: true, decision_model: "gpt-6-sol" });
    expect(r.body.decision_models).toContain("gpt-6-sol");
    const bad = await json(t, "PUT", "/api/settings", { decision_model: "gpt-9-nope" });
    expect(bad.status).toBe(400);
  });
});
