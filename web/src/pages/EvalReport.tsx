/** Accuracy report (#eval, §16.2): layers, thresholds current vs recommended, confusion, auto-file errors, cost. */
import { useEffect, useState } from "react";
import { api, ApiError, usd } from "../lib/api";
import { exactTime } from "../lib/time";
import type { Live } from "../hooks/useLive";
import { cn } from "../lib/utils";
import { Bar, Btn, Card, Empty, Page, Stat, Toast, td, th } from "../components/ui";
import { ArrowRight, Check, FolderTree, Gauge, ListChecks, Printer, SlidersHorizontal } from "lucide-react";

type G = { auto: number; correct: number; auto_rate: number; precision: number; wilson_lower: number; to_sort: number; thresholds: { luna_min_p: number; jev_min_p: number; knn_min_share: number; knn_k: number } };
type Report = {
  generated_at: string; mode: string; items: number; usable: number; excluded_errors: number; target_precision: number; names: Record<string, string>;
  layers: Record<string, number>; gemini_variants: Record<string, number> | null; current: G; recommended: G | null; advice: string[];
  frontier: { auto_rate: number; precision: number }[]; confusion: { slugs: string[]; matrix: number[][] };
  confused_pairs: { a: string; b: string; n: number; a_name: string; b_name: string }[];
  auto_errors: { id: string; truth: string; got: string; thumb: string | null; author: string; text: string }[];
  cost: { x: number; openai: number; gemini: number; typesafe: number; total: number };
  tokens: { luna_decision_input_avg: number | null; luna_decision_model_estimate: number; jev_input_avg: number | null; jev_model_estimate: number };
  summary: string;
  user_labels?: number; taxonomy_labels?: number; seed_labels?: number; taxonomy_version?: number; has_items?: boolean;
};
export type Slice = { n: number; right_first: number; right_top2: number; silent: number; silent_right: number; unsure: number; unsure_right: number; right_no_action: number };
export type Simple = { gate: number; engine: string; all: Slice; yours: Slice };
export type LiveRate = { days: number; filed: number; moved: number; rate: number | null };
const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
const LAYER: Record<string, string> = { knn_k10: "Similar posts (k = 10)", luna: "Judge, first pick", luna_or_runner_up: "Judge, first or runner-up", jev_pass1: "Jev pass 1", jev_pass2: "Jev pass 2", jev_agreement: "Jev passes agree", all_three_agree: "All three agree" };
const per100 = (x: number) => Math.round(x * 100);

export function EvalPage({ live }: { live: Live }) {
  const [d, setD] = useState<{ at: string; html: string; report: Report; simple: Simple | null; live: LiveRate } | null | undefined>(undefined);
  useEffect(() => { void api("GET", "/api/eval/latest").then(setD); }, [live.lastRun?.id]);
  const r = d?.report;
  const [teach, setTeach] = useState<{ left: number; total: number; refile_due: boolean; learned_at: string | null } | null>(null);
  const [rules, setRules] = useState<number | null>(null);
  useEffect(() => {
    void api("GET", "/api/teach?summary=1").then(setTeach).catch(() => setTeach(null));
    void api<{ learned: unknown[] }>("GET", "/api/guide").then((g) => setRules(g.learned.length)).catch(() => setRules(null));
  }, [live.lastRun?.id]);
  const sm = d?.simple;
  const [cur, setCur] = useState<G["thresholds"] | null>(null);
  const loadCur = () => api<{ thresholds: G["thresholds"] }>("GET", "/api/settings").then((s) => setCur(s.thresholds)).catch(() => {});
  useEffect(() => { void loadCur(); }, [live.lastRun?.id]);
  const applied = !!r?.recommended && !!cur && (["luna_min_p", "jev_min_p", "knn_min_share", "knn_k"] as const).every((k) => r.recommended!.thresholds[k] === cur[k]);
  const apply = async () => {
    try { await api("POST", "/api/eval/apply"); live.say("Recommended thresholds applied"); void loadCur(); } catch (e) { live.say((e as ApiError).message, "error"); }
  };
  const recDiff = (k: keyof G["thresholds"]) => !!r?.recommended && r.recommended.thresholds[k] !== r.current.thresholds[k];
  return (
    <Page live={live} title="Accuracy"
      sub={r ? <>{r.usable} of your posts replayed as if they were new{r.user_labels ? <>, graded against <b className="font-semibold text-ink">{r.user_labels} labels you confirmed</b></> : ""}. <span className="text-faint">{exactTime(r.generated_at)}</span></> : d === null ? "No report yet. Run the accuracy test (about $0.35)." : "Loading…"}
      right={r ? <a href={d!.html} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-medium text-ink ring-1 ring-inset ring-[#e6e6e6] transition hover:bg-[#f7f7f7]"><Printer size={14} /> Printable report</a> : undefined}>
      {d === null && <Card><Empty icon={<Gauge size={20} />} title="No accuracy test yet" sub="It replays your saved posts through the classifier as if they were new and shows how many it would file on its own, and how many of those it gets right." action={<a href="#settings/classifier" className="inline-flex h-10 items-center rounded-full bg-ink px-5 text-[14px] font-medium text-white hover:bg-black">Open Settings › Classifier</a>} /></Card>}
      {r && <>
        {sm && <Card title="Per 100 new bookmarks" sub={<>Every post is filed. Jev grades the judge’s pick; at {sm.gate} or above it files silently, below that it’s filed with an Unsure mark.</>}>
          <div className="grid grid-cols-2 gap-x-6 gap-y-7 lg:grid-cols-4 lg:divide-x lg:divide-[#f0f0f0] [&>*]:lg:pl-7 [&>*:first-child]:lg:pl-0">
            <Stat label="Right, no action needed" value={per100(sm.all.right_no_action)} tone="good" sub={`of 100 · your hard posts ${per100(sm.yours.right_no_action)}`} />
            <Stat label="Right folder, first guess" value={pct(sm.all.right_first, 0)} sub={`top two ${pct(sm.all.right_top2, 0)} · your hard posts ${pct(sm.yours.right_first, 0)}`} />
            <Stat label="Filed silently" value={per100(sm.all.silent)} sub={`${pct(sm.all.silent_right, 0)} of them right`} />
            <Stat label="Filed Unsure" value={per100(sm.all.unsure)} sub={`${pct(sm.all.unsure_right, 0)} of them right · one tap to fix`} />
          </div>
          <div className="mt-6 flex flex-wrap items-baseline gap-x-6 gap-y-1 border-t border-[#f2f2f2] pt-4 text-[13px] text-mute">
            <span><b className="font-semibold text-ink">Live:</b> {d!.live.rate == null ? "no Refresh in the last 30 days yet." : <>you moved <b className="font-semibold text-ink">{d!.live.moved}</b> of {d!.live.filed} posts filed on Refresh in the last {d!.live.days} days ({pct(d!.live.rate, 0)}).</>}</span>
            <span className="text-faint">Test cost {usd(r.cost.total, 2)} · {sm.all.n} posts, {sm.yours.n} labelled by you</span>
          </div>
        </Card>}

        <Card flush title="Next steps" sub="Each one teaches the classifier more of your filing. Re-run the test after.">
          <ol className="border-t border-[#f0f0f0]">
            <Step n={1} icon={<ListChecks size={16} />} href="#teach" title={teach ? (teach.left ? `Teach: ${teach.left} posts waiting` : "Teach: nothing waiting") : "Teach"}
              sub={teach?.left ? "Pick the folder for the posts the system isn’t sure about, one tap each." : "When Unsure posts pile up, press Rebuild on the Teach page."} done={!!teach && !teach.left} />
            <Step n={2} icon={<FolderTree size={16} />} href="#teach" title={rules ? `${rules} rules learned from you` : "Learn rules from your answers"}
              sub={teach?.refile_due ? "New rules since the last re-file: re-file the rest so older posts follow them." : "Press Learn again on Teach after a batch of new answers."} done={!!rules && !teach?.refile_due} />
            <li className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-[#f3f3f3] px-5 py-4 sm:px-7">
              <StepNum n={3} done={applied} />
              <div className="min-w-0 flex-1"><div className="flex items-center gap-2 text-[14.5px] font-semibold tracking-[-0.01em] text-ink"><SlidersHorizontal size={15} className="text-mute" />{applied ? "Silent-filing gate is at the recommended value" : "Use the recommended silent-filing gate"}</div>
                <p className="mt-0.5 text-[13px] leading-[1.45] text-mute">{r.recommended ? `Jev ${r.recommended.thresholds.jev_min_p}: ${pct(r.recommended.auto_rate, 0)} filed silently at ${pct(r.recommended.precision)} right.` : "No gate reaches the target yet."}</p></div>
              <Btn kind={applied ? "secondary" : "primary"} size="sm" disabled={!r.recommended || applied} onClick={apply}>{applied ? "In use" : "Use it"}</Btn>
            </li>
          </ol>
        </Card>

        <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
          <Card title="Silent-filing gate" sub={`Posts Jev grades at or above the gate file silently; the rest are filed with an Unsure mark. The gate is picked so silent posts are at least ${pct(r.target_precision, 0)} right.`}>
            <table className="w-full text-[13.5px]">
              <thead><tr><th className={cn(th, "text-left")}><span className="sr-only">Setting</span></th><th className={cn(th, "w-[96px] text-right")}>Current</th><th className={cn(th, "w-[120px] rounded-t-xl bg-[#f7f7f7] pr-3 text-right")}>Recommended</th></tr></thead>
              <tbody className="tabular-nums">
                {([["Jev at least", "jev_min_p"]] as const).map(([l, k]) => (
                  <tr key={k}><td className={cn(td, "text-mute")}>{l}</td><td className={cn(td, "text-right text-ink")}>{r.current.thresholds[k]}</td><td className={cn(td, "bg-[#f7f7f7] pr-3 text-right", recDiff(k) ? "font-semibold text-ink" : "text-mute")}>{r.recommended?.thresholds[k] ?? "–"}{recDiff(k) && <span className="ml-1 text-[11px] text-[#0e8a4a]">●</span>}</td></tr>
                ))}
                {([["Filed silently", (g: G) => `${pct(g.auto_rate, 0)} · ${g.auto}`], ["Silent posts right", (g: G) => pct(g.precision)], ["Wilson 95% low", (g: G) => pct(g.wilson_lower)], ["Filed Unsure", (g: G) => String(g.to_sort)]] as const).map(([l, f], i, a) => (
                  <tr key={l} className={i === 0 ? "[&>td]:border-t-[#e6e6e6]" : ""}><td className={cn(td, "text-mute")}>{l}</td><td className={cn(td, "text-right text-ink")}>{f(r.current)}</td><td className={cn(td, "bg-[#f7f7f7] pr-3 text-right font-medium text-ink", i === a.length - 1 && "rounded-b-xl")}>{r.recommended ? f(r.recommended) : "–"}</td></tr>
                ))}
              </tbody>
            </table>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Btn kind="primary" disabled={!r.recommended || applied} reason={applied ? null : !r.recommended ? "No gate reaches the target yet" : null} onClick={apply}>{applied ? "Recommended in use" : "Use recommended"}</Btn>
            </div>
            
          </Card>
          <Card title="Layers" sub="How often each layer on its own picks your folder.">
            <ul className="space-y-3.5">
              {Object.entries(r.layers).map(([k, v]) => (
                <li key={k} className="grid grid-cols-[minmax(0,1fr)_96px_56px] items-center gap-3 text-[13.5px]"><span className="truncate text-ink">{LAYER[k] ?? k}</span><Bar value={v} /><span className="text-right tabular-nums text-ink">{pct(v)}</span></li>
              ))}
              {r.gemini_variants && Object.entries(r.gemini_variants).map(([k, v]) => (
                <li key={k} className="grid grid-cols-[minmax(0,1fr)_96px_56px] items-center gap-3 text-[13.5px]"><span className="truncate text-faint">Gemini · {k}</span><Bar value={v} tone="faint" /><span className="text-right tabular-nums text-mute">{pct(v)}</span></li>
              ))}
            </ul>
            <Frontier pts={r.frontier} target={r.target_precision} rec={r.recommended} />
          </Card>
        </div>

        <Card title="Most confused folders" sub="Pairs the classifier mixes up most. Teach and the filing guide are where these get fixed.">
          {!r.confused_pairs.length ? <p className="text-[13.5px] text-faint">No confusions at the recommended thresholds.</p> : (
            <ul className="grid gap-x-10 sm:grid-cols-2">{r.confused_pairs.map((p) => (
              <li key={p.a + p.b} className="flex items-center justify-between gap-3 border-t border-[#f1f1f1] py-2.5 text-[13.5px] [&:nth-child(-n+1)]:border-t-0 sm:[&:nth-child(-n+2)]:border-t-0"><span className="min-w-0 truncate text-ink">{p.a_name} <span className="px-1 text-faint">↔</span> {p.b_name}</span><span className="grid h-6 min-w-6 place-items-center rounded-full bg-[#f3f3f3] px-2 text-[12px] font-medium tabular-nums text-mute">{p.n}</span></li>
            ))}</ul>
          )}
          <Confusion c={r.confusion} names={r.names} />
        </Card>

        <Card title={`Silent mistakes (${r.auto_errors.length})`} sub="Posts that would have been filed silently into the wrong folder.">
          {!r.auto_errors.length ? <p className="text-[13.5px] text-faint">None. Every auto-filed post landed in your folder.</p> : (
            <ul className="grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">{r.auto_errors.map((e) => (
              <li key={e.id} className="flex gap-3">
                {e.thumb ? <img src={e.thumb} alt="" className="h-16 w-16 shrink-0 rounded-2xl object-cover" /> : <span className="h-16 w-16 shrink-0 rounded-2xl bg-[#f2f2f2]" />}
                <div className="min-w-0 text-[12.5px] leading-[1.45]"><div className="truncate font-semibold text-ink">@{e.author}</div><div className="line-clamp-2 text-mute">{e.text}</div>
                  <div className="mt-1 truncate"><span className="text-[#c4320a]">{r.names[e.got] ?? e.got}</span> <span className="text-faint">· yours:</span> <span className="text-ink">{r.names[e.truth] ?? e.truth}</span></div></div>
              </li>
            ))}</ul>
          )}
          <p className="mt-6 text-[12px] text-faint">Average input tokens: Luna {r.tokens.luna_decision_input_avg?.toFixed(0) ?? "–"} (model {r.tokens.luna_decision_model_estimate}) · Jev {r.tokens.jev_input_avg?.toFixed(0) ?? "–"} (model {r.tokens.jev_model_estimate}).{r.excluded_errors ? ` ${r.excluded_errors} post(s) left out after a layer failed.` : ""}</p>
        </Card>
      </>}
      <Toast toast={live.toast} />
    </Page>
  );
}

function StepNum({ n, done }: { n: number; done?: boolean }) {
  return <span className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-full text-[12.5px] font-semibold tabular-nums", done ? "bg-ink text-white" : "bg-[#f3f3f3] text-mute")}>{done ? <Check size={13} strokeWidth={3} /> : n}</span>;
}

function Step({ n, icon, href, title, sub, done }: { n: number; icon: React.ReactNode; href: string; title: string; sub: string; done?: boolean }) {
  return (
    <li className="border-t border-[#f3f3f3] first:border-t-0"><a href={href} className="group flex items-center gap-4 px-5 py-4 transition hover:bg-[#fafafa] sm:px-7">
      <StepNum n={n} done={done} />
      <div className="min-w-0 flex-1"><div className="flex items-center gap-2 text-[14.5px] font-semibold tracking-[-0.01em] text-ink"><span className="text-mute">{icon}</span>{title}</div>
        <p className="mt-0.5 text-[13px] leading-[1.45] text-mute">{sub}</p></div>
      <span className="inline-flex shrink-0 items-center gap-1 text-[13px] font-medium text-ink"><span className="hidden sm:inline">Open</span> <ArrowRight size={14} className="transition group-hover:translate-x-0.5" /></span>
    </a></li>
  );
}

function Frontier({ pts, target, rec }: { pts: { auto_rate: number; precision: number }[]; target: number; rec: G | null }) {
  if (!pts.length) return null;
  const W = 320, H = 120, lo = Math.max(0, Math.min(target - 0.03, ...pts.map((p) => p.precision)) - 0.01);
  const xlo = Math.max(0, Math.floor((Math.min(...pts.map((p) => p.auto_rate)) - 0.05) * 10) / 10), xhi = Math.min(1, Math.ceil((Math.max(...pts.map((p) => p.auto_rate)) + 0.02) * 10) / 10);
  const x = (v: number) => 8 + ((v - xlo) / (xhi - xlo)) * (W - 16), y = (v: number) => H - 14 - ((v - lo) / (1 - lo)) * (H - 24);
  return (
    <div className="mt-5">
      <div className="mb-2 text-[11.5px] font-semibold uppercase tracking-[.06em] text-faint">Right vs. share auto-filed</div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full">
        <line x1={8} x2={W - 8} y1={y(target)} y2={y(target)} stroke="#e5484d" strokeDasharray="3 3" strokeWidth={1} />
        <polyline fill="none" stroke="#111" strokeWidth={1.5} strokeLinejoin="round" points={pts.map((p) => `${x(p.auto_rate)},${y(p.precision)}`).join(" ")} />
        <text x={W - 8} y={y(target) - 4} fontSize={9} fill="#e5484d" textAnchor="end">{Math.round(target * 100)}%</text>
        {pts.length < 40 && pts.map((p, i) => <circle key={i} cx={x(p.auto_rate)} cy={y(p.precision)} r={2} fill="#111" />)}
        {rec && <circle cx={x(rec.auto_rate)} cy={y(rec.precision)} r={5} fill="none" stroke="#16B364" strokeWidth={2} />}
        <text x={8} y={H - 2} fontSize={9} fill="#8a8a8a">{Math.round(xlo * 100)}% auto-filed</text><text x={W - 8} y={H - 2} fontSize={9} fill="#8a8a8a" textAnchor="end">{Math.round(xhi * 100)}%</text>
      </svg>
    </div>
  );
}

function Confusion({ c, names }: { c: { slugs: string[]; matrix: number[][] }; names: Record<string, string> }) {
  const max = Math.max(1, ...c.matrix.flat());
  return (
    <details className="mt-5">
      <summary className="cursor-pointer text-[13px] font-medium text-mute marker:text-faint hover:text-ink">Full confusion matrix (rows: your folder, columns: predicted)</summary>
      <div className="mt-3 overflow-x-auto">
        <table className="text-[11px] tabular-nums">
          <thead><tr><th />{c.slugs.map((s) => <th key={s} className="h-24 w-6 align-bottom font-medium text-mute"><div className="w-6 origin-bottom-left translate-x-3 -rotate-60 whitespace-nowrap">{names[s] ?? s}</div></th>)}</tr></thead>
          <tbody>{c.matrix.map((row, i) => (
            <tr key={i}><td className="whitespace-nowrap pr-2 text-right text-mute">{names[c.slugs[i]] ?? c.slugs[i]}</td>
              {row.map((v, j) => <td key={j} className="h-6 w-6 text-center" style={{ background: v ? (i === j ? `rgba(17,17,17,${0.08 + 0.6 * v / max})` : `rgba(229,72,77,${0.15 + 0.6 * v / max})`) : "#fafafa", color: v && i === j && v / max > 0.5 ? "#fff" : "#333" }}>{v || ""}</td>)}</tr>
          ))}</tbody>
        </table>
      </div>
    </details>
  );
}
