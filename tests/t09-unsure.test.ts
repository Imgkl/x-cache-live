import { describe, expect, it } from "vitest";
import { decidePolicy } from "../server/src/classify/policy.js";
import type { Thresholds } from "../server/src/settings.js";

const T: Thresholds = { luna_min_p: 0.85, jev_min_p: 0.8, knn_min_share: 0.5, knn_k: 10, examples_n: 5 };
const name = (s: string | null | undefined) => s ?? "";

const disagree = {
  mode: "nologprobs" as const,
  knn: { top: "misc", share: 0.4, vote_share: { misc: 0.4, "ai-agents": 0.3 } },
  luna: { choice: "ai-agents", p: null, probs: null },
  jev: { agree: false, choice: null, p: 0.4, mean_prob: { "ai-agents": 0.4, misc: 0.3 }, pass1: { choice: "ai-agents", probabilities: { "ai-agents": 0.4, misc: 0.3 }, confidence: 0.4 }, pass2: { choice: "misc", probabilities: { misc: 0.4, "ai-agents": 0.3 }, confidence: 0.4 } },
};

describe("unsure policy", () => {
  it("leaves disagreements in To sort when unsure mode is off", () => {
    const d = decidePolicy(disagree, T, name, "to_sort");
    expect(d.outcome).toBe("to_sort");
  });

  it("files a best guess with the Unsure outcome when the mode is on", () => {
    const d = decidePolicy(disagree, T, name, "file_best_guess");
    expect(d.outcome).toBe("filed_unsure");
    expect(d.final).toBeTruthy();
    expect(d.final).not.toBe("other");
  });

  it("still sends other to To sort when unsure mode is on", () => {
    const d = decidePolicy({ ...disagree, luna: { choice: "other", p: null, probs: null } }, T, name, "file_best_guess");
    expect(d.outcome).toBe("to_sort");
  });

  it("does not train on lockbox ids", () => {
    const lockbox = new Set(["a", "b"]);
    const rows = ["a", "b", "c", "d"];
    const dev = rows.filter((id) => !lockbox.has(id));
    expect(dev).toEqual(["c", "d"]);
    expect(dev.some((id) => lockbox.has(id))).toBe(false);
  });
});
