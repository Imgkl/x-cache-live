/** Decision policy p1 (§11.6). Pure function: replayed by the eval over the threshold grid. */
import type { Thresholds } from "../settings.js";
import type { KnnResult } from "./knn.js";
import type { LunaDecision } from "./luna.js";
import type { JevResult } from "./jev.js";

export type PolicyInput = {
  mode: "logprobs" | "nologprobs";
  rule?: { folder: string } | null;
  errors?: string[];
  knn?: Pick<KnnResult, "top" | "share" | "vote_share"> | null;
  luna?: (Pick<LunaDecision, "choice" | "p" | "probs"> & { runner_up?: string | null }) | null;
  jev?: Pick<JevResult, "agree" | "choice" | "p" | "mean_prob" | "pass1" | "pass2"> | null;
};
export type PolicyOutcome = "rule" | "auto_filed" | "to_sort" | "error" | "filed_unsure";
export type PolicyOut = { outcome: PolicyOutcome; final: string | null; confidence: number | null; reasons: string[]; top3: { slug: string; p: number }[]; policy_version: string };

const f2 = (n: number) => n.toFixed(2);

export function scores(inp: PolicyInput): Record<string, number> {
  const score: Record<string, number> = {};
  const add = (s: string, v: number) => { score[s] = (score[s] || 0) + v; };
  const lc = inp.luna?.choice;
  if (inp.luna?.probs) for (const [s, v] of Object.entries(inp.luna.probs)) add(s, v);
  else if (lc) add(lc, 1);
  for (const [s, v] of Object.entries(inp.jev?.mean_prob || {})) add(s, v);
  for (const [s, v] of Object.entries(inp.knn?.vote_share || {})) add(s, v);
  return score;
}

export function decidePolicy(inp: PolicyInput, T: Thresholds, name: (s: string | null | undefined) => string, unsureMode: "file_best_guess" | "to_sort" = "to_sort"): PolicyOut {
  // a response without logprobs falls back to the no-logprobs policy for that item
  const mode = inp.mode === "logprobs" && inp.luna && inp.luna.p == null ? "nologprobs" : inp.mode;
  const policy_version = `p1-${mode}`;
  if (inp.rule) return { outcome: "rule", final: inp.rule.folder, confidence: 1, reasons: [`Rule: ${name(inp.rule.folder)}`], top3: [{ slug: inp.rule.folder, p: 1 }], policy_version };
  const score = scores(inp);
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const top3 = ranked.slice(0, 3).map(([slug, v]) => ({ slug, p: Math.round((v / 3) * 1000) / 1000 }));
  if (inp.errors?.length || !inp.luna || !inp.jev || !inp.knn) {
    return { outcome: "error", final: ranked[0]?.[0] ?? null, confidence: null, reasons: inp.errors?.length ? inp.errors : ["A classifier layer is missing"], top3, policy_version };
  }
  const { luna, jev, knn } = inp;
  const luna_c = luna.choice;
  const jev_c = jev.agree ? jev.pass1.choice : null;
  const knn_c = knn.top;
  const reasons: string[] = [];
  if (luna_c === "other" || jev_c === "other") reasons.push("A model said none of your folders fit");
  if (!jev.agree) reasons.push("Jev changed its answer when the folder order changed");
  if (jev_c && jev.p < T.jev_min_p) reasons.push(`Jev ${f2(jev.p)} < ${T.jev_min_p}`);
  if (mode === "logprobs" && (luna.p ?? 0) < T.luna_min_p) reasons.push(`Luna ${f2(luna.p ?? 0)} < ${T.luna_min_p}`);
  if (knn.share < T.knn_min_share) reasons.push(`Your similar posts are split (${f2(knn.share)})`);
  if (!(luna_c === jev_c && jev_c === knn_c)) reasons.push(`Layers disagree: Luna ${name(luna_c)}, Jev ${name(jev_c)}, similar posts ${name(knn_c)}`);
  const confidence = mode === "logprobs" ? Math.min(luna.p ?? 0, jev.p, knn.share) : Math.min(jev.p, knn.share);
  if (!reasons.length) return { outcome: "auto_filed", final: luna_c, confidence, reasons: [], top3, policy_version };
  const best = ranked[0]?.[0] ?? luna_c;
  const saidOther = luna_c === "other" || jev_c === "other" || best === "other";
  if (unsureMode === "file_best_guess" && !saidOther && best) {
    return { outcome: "filed_unsure", final: best, confidence, reasons: ["Best guess, marked Unsure", ...reasons], top3, policy_version: `${policy_version}+unsure` };
  }
  return { outcome: "to_sort", final: best, confidence, reasons, top3, policy_version };
}

/**
 * Decision policy p2 (decision v2, 11 Oct 2026): the judge decides the folder, Jev grades that pick. A pick Jev gives
 * at least `jev_min_p` is auto-filed; anything lower is still filed, as a best guess marked Unsure with the judge's
 * runner-up one tap away. Nothing waits in To sort except "none of the folders fit" and errors. Pure; replayed by the eval.
 */
export function decidePolicyV2(inp: PolicyInput, T: Thresholds, name: (s: string | null | undefined) => string): PolicyOut {
  const policy_version = "p2-judge";
  if (inp.rule) return { outcome: "rule", final: inp.rule.folder, confidence: 1, reasons: [`Rule: ${name(inp.rule.folder)}`], top3: [{ slug: inp.rule.folder, p: 1 }], policy_version };
  const score = scores(inp);
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const rankedTop3 = ranked.slice(0, 3).map(([slug, v]) => ({ slug, p: Math.round((v / 3) * 1000) / 1000 }));
  if (inp.errors?.length || !inp.luna) {
    return { outcome: "error", final: ranked[0]?.[0] ?? null, confidence: null, reasons: inp.errors?.length ? inp.errors : ["The judge gave no answer"], top3: rankedTop3, policy_version };
  }
  const choice = inp.luna.choice;
  const notOther = (s: string | null | undefined) => (s && s !== "other" ? s : null);
  if (choice === "other") {
    const best = notOther(ranked.find(([s]) => s !== "other")?.[0]) ?? null;
    return { outcome: "to_sort", final: best, confidence: null, reasons: ["The judge said none of your folders fit"], top3: rankedTop3, policy_version };
  }
  const jp = inp.jev ? inp.jev.mean_prob[choice] ?? 0 : null;
  const runner = notOther(inp.luna.runner_up) ?? notOther(inp.jev?.choice && inp.jev.choice !== choice ? inp.jev.choice : null) ?? notOther(ranked.find(([s]) => s !== choice && s !== "other")?.[0]) ?? null;
  const top3 = [{ slug: choice, p: Math.round((jp ?? 0) * 1000) / 1000 }, ...(runner ? [{ slug: runner, p: Math.round((inp.jev?.mean_prob[runner] ?? 0) * 1000) / 1000 }] : [])];
  const confidence = jp ?? 0;
  if (jp != null && jp >= T.jev_min_p) return { outcome: "auto_filed", final: choice, confidence, reasons: [], top3, policy_version };
  const reasons = ["Best guess, marked Unsure"];
  if (jp == null) reasons.push("Jev did not grade this pick");
  else reasons.push(`Jev gives ${name(choice)} ${f2(jp)} (auto-file needs ${T.jev_min_p})`);
  if (inp.jev?.choice && inp.jev.choice !== choice) reasons.push(`Jev would file it in ${name(inp.jev.choice)}`);
  if (runner) reasons.push(`Runner-up: ${name(runner)}`);
  return { outcome: "filed_unsure", final: choice, confidence, reasons, top3, policy_version: `${policy_version}+unsure` };
}
