import { afterAll, describe, expect, it } from "vitest";
import { decidePolicyV2 } from "../server/src/classify/policy.js";
import type { Thresholds } from "../server/src/settings.js";
import { setup, runJob, json, connectX, type T } from "./helpers.js";

const T: Thresholds = { luna_min_p: 0.85, jev_min_p: 0.7, knn_min_share: 0.3, knn_k: 5, examples_n: 5 };
const name = (s: string | null | undefined) => s ?? "";
const jev = (probs: Record<string, number>, choice: string | null = null) => ({ agree: !!choice, choice, p: choice ? probs[choice] : 0, mean_prob: probs, pass1: { choice: choice ?? "misc", probabilities: probs, confidence: 0.5 }, pass2: { choice: choice ?? "misc", probabilities: probs, confidence: 0.5 } });
const knn = { top: "flutter-dart", share: 0.6, vote_share: { "flutter-dart": 0.6, misc: 0.2 } };

describe("policy p2: the judge decides, Jev grades", () => {
  it("files silently when Jev backs the pick", () => {
    const d = decidePolicyV2({ mode: "nologprobs", knn, luna: { choice: "flutter-dart", p: null, probs: null, runner_up: "misc" }, jev: jev({ "flutter-dart": 0.9, misc: 0.05 }, "flutter-dart") }, T, name);
    expect(d).toMatchObject({ outcome: "auto_filed", final: "flutter-dart", confidence: 0.9, policy_version: "p2-judge" });
    expect(d.reasons).toEqual([]);
  });
  it("files a best guess marked Unsure when Jev is below the bar, with the judge's runner-up second", () => {
    const d = decidePolicyV2({ mode: "nologprobs", knn, luna: { choice: "flutter-dart", p: null, probs: null, runner_up: "misc" }, jev: jev({ "flutter-dart": 0.4, misc: 0.5 }, "misc") }, T, name);
    expect(d).toMatchObject({ outcome: "filed_unsure", final: "flutter-dart", confidence: 0.4, policy_version: "p2-judge+unsure" });
    expect(d.top3[0].slug).toBe("flutter-dart");
    expect(d.top3[1].slug).toBe("misc");
    expect(d.reasons.join(" ")).toMatch(/Jev would file it in misc/);
  });
  it("never blocks on kNN or Jev disagreement alone; 'other' still goes to To sort; errors stay errors; rules win", () => {
    const d = decidePolicyV2({ mode: "nologprobs", knn: { ...knn, top: "misc" }, luna: { choice: "flutter-dart", p: null, probs: null }, jev: jev({ "flutter-dart": 0.8 }, "misc") }, T, name);
    expect(d.outcome).toBe("auto_filed");
    const o = decidePolicyV2({ mode: "nologprobs", knn, luna: { choice: "other", p: null, probs: null }, jev: jev({ other: 0.9, misc: 0.1 }, "other") }, T, name);
    expect(o.outcome).toBe("to_sort");
    expect(o.final).not.toBe("other");
    const e = decidePolicyV2({ mode: "nologprobs", errors: ["Luna unavailable (HTTP 503)"], knn, luna: null, jev: null }, T, name);
    expect(e.outcome).toBe("error");
    const r = decidePolicyV2({ mode: "nologprobs", rule: { folder: "swiftui-ios" } }, T, name);
    expect(r).toMatchObject({ outcome: "rule", final: "swiftui-ios" });
    const nj = decidePolicyV2({ mode: "nologprobs", knn, luna: { choice: "flutter-dart", p: null, probs: null }, jev: null }, T, name);
    expect(nj.outcome).toBe("filed_unsure");
  });
});

let t: T;
afterAll(async () => { await t?.close(); });

describe("refresh under the judge engine", () => {
  it("every new post lands in a folder; low-confidence ones carry the Unsure mark; nothing waits in To sort", async () => {
    t = await setup();
    await connectX(t);
    const r = await json(t, "PUT", "/api/settings", { decision_engine: "v2", decision_guide: true, decision_images: false, thresholds: { jev_min_p: 0.7 } });
    expect(r.status).toBe(200);
    t.mock.addNew(12);
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    const rows = t.ctx.db.prepare("SELECT i.state, i.unsure, i.suggested_slug, d.policy_version, d.outcome FROM items i JOIN decisions d ON d.id=i.current_decision_id WHERE i.source='sync'").all() as any[];
    expect(rows.length).toBe(12);
    expect(rows.every((x) => x.policy_version.startsWith("p2-judge"))).toBe(true);
    expect(rows.filter((x) => x.state === "to_sort").length).toBe(0);
    expect(rows.every((x) => x.state === "filed")).toBe(true);
    const unsure = rows.filter((x) => x.unsure === 1);
    expect(unsure.every((x) => x.policy_version.endsWith("+unsure"))).toBe(true);
    const st = (await json(t, "GET", "/api/status")).body;
    expect(st.to_sort_count).toBe(0);
    const data = (await json(t, "GET", "/api/data")).body;
    const synced = data.items.filter((i: any) => i.source === "sync");
    expect(synced.every((i: any) => i.folder !== "to-sort")).toBe(true);
    expect(synced.filter((i: any) => i.unsure).length).toBe(unsure.length);
  });
});
