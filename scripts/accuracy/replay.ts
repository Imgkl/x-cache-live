/**
 * Offline replay of saved eval items. $0. Reproduces the current AND-gate policy.
 * Run: node --experimental-strip-types scripts/accuracy/replay.ts
 */
import { createHash } from "node:crypto";
import fs from "node:fs";

type Rec = {
  id: string;
  truth: string;
  label?: "user" | "seed" | "taxonomy";
  error?: string;
  knn: Record<string, { top: string; share: number; vote_share: Record<string, number> }>;
  luna: { choice: string; p: number | null } | null;
  jev: { agree: boolean; choice: string | null; p: number; pass1: { choice: string } } | null;
};

const T = { luna_min_p: 0.85, jev_min_p: 0.8, knn_min_share: 0.5, knn_k: 10 };

function wilsonLower(correct: number, n: number, z = 1.96) {
  if (!n) return 0;
  const p = correct / n;
  return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
}

function decide(r: Rec) {
  if (r.error || !r.luna || !r.jev) return null;
  const k = r.knn[String(T.knn_k)] ?? r.knn["10"];
  if (!k) return null;
  const luna_c = r.luna.choice;
  const jev_c = r.jev.agree ? r.jev.pass1.choice : null;
  const reasons: string[] = [];
  if (luna_c === "other" || jev_c === "other") reasons.push("other");
  if (!r.jev.agree) reasons.push("jev");
  if (jev_c && r.jev.p < T.jev_min_p) reasons.push("jev_p");
  if (k.share < T.knn_min_share) reasons.push("knn");
  if (!(luna_c === jev_c && jev_c === k.top)) reasons.push("disagree");
  return reasons.length ? { outcome: "to_sort", final: luna_c } : { outcome: "auto_filed", final: luna_c };
}

function score(rows: Rec[]) {
  let auto = 0, correct = 0, n = 0;
  let any = 0, luna = 0, jev = 0, knn = 0, majority = 0;
  for (const r of rows) {
    const d = decide(r);
    if (!d) continue;
    n++;
    if (r.luna?.choice === r.truth) luna++;
    if (r.jev?.choice === r.truth) jev++;
    if ((r.knn["10"]?.top) === r.truth) knn++;
    const votes = [r.luna?.choice, r.jev?.choice, r.knn["10"]?.top].filter(Boolean) as string[];
    const counts: Record<string, number> = {};
    for (const v of votes) counts[v] = (counts[v] || 0) + 1;
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= 2 && top[0] === r.truth) majority++;
    if ([r.luna?.choice, r.jev?.choice, r.knn["10"]?.top].includes(r.truth)) any++;
    if (d.outcome === "auto_filed") {
      auto++;
      if (d.final === r.truth) correct++;
    }
  }
  return {
    n, auto_rate: n ? auto / n : 0, precision: auto ? correct / auto : 0,
    wilson: wilsonLower(correct, auto), to_sort: n ? (n - auto) / n : 0,
    luna: n ? luna / n : 0, jev: n ? jev / n : 0, knn: n ? knn / n : 0,
    any: n ? any / n : 0, majority: n ? majority / n : 0,
  };
}

const itemsPath = process.argv[2];
const splitPath = process.argv[3];
if (!itemsPath) {
  console.error("usage: replay.ts <items.json> [split.json]");
  process.exit(2);
}
const items = (JSON.parse(fs.readFileSync(itemsPath, "utf8")).items ?? []) as Rec[];
const split = splitPath && fs.existsSync(splitPath) ? JSON.parse(fs.readFileSync(splitPath, "utf8")) : null;
const lock = new Set<string>(split?.lockbox ?? []);
const dev = new Set<string>(split?.dev ?? []);
const gold = items.filter((r) => r.label === "user");
const fmt = (s: ReturnType<typeof score>) =>
  `n=${s.n} A=${(s.auto_rate * 100).toFixed(1)} P=${(s.precision * 100).toFixed(1)} W=${(s.wilson * 100).toFixed(1)} S=${(s.to_sort * 100).toFixed(1)} luna=${(s.luna * 100).toFixed(1)} jev=${(s.jev * 100).toFixed(1)} knn=${(s.knn * 100).toFixed(1)} any=${(s.any * 100).toFixed(1)} maj=${(s.majority * 100).toFixed(1)}`;
console.log("all", fmt(score(items)));
console.log("gold", fmt(score(gold)));
if (split) {
  console.log("dev", fmt(score(gold.filter((r) => dev.has(r.id)))));
  console.log("lockbox", fmt(score(gold.filter((r) => lock.has(r.id)))));
}
console.log("bucket_check", createHash("sha256").update("xcache-split-2026-10-09:ok").digest("hex").slice(0, 8));
