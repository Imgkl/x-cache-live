/** Review labels (#labels): posts where the classifier layers agree on a different folder than your label.
 *  One tap per post (Use suggested / Keep current / Other folder…), bulk accept where all three agree, Undo, j/k/a/c/o/u keys. */
import { reasonFor } from "../lib/reasons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, Undo2 } from "lucide-react";
import type { Item } from "../types";
import { api, ApiError, ago } from "../lib/api";
import type { Live } from "../hooks/useLive";
import { cn, previewText, visualOf } from "../lib/utils";
import { Btn, Card, Empty, Page, Segmented, Toast } from "../components/ui";
import { Avatar } from "../components/Pin";
import { FolderPicker } from "../components/ToSort";
import { useStart } from "../components/Sync";

type Agree = { luna: boolean; jev: boolean; jev_pass1: boolean; jev_pass2: boolean; knn: boolean };
type Cand = { id: string; tier: 1 | 2 | 3; current: string; suggested: string; agree: Agree; jev_p: number; jev_p_current: number; knn_top: string | null; knn_share_suggested: number; luna_p: number | null; item: Item };
type Resp = {
  available: boolean; reason?: "no_eval" | "no_records"; eval: { dir: string; at: string } | null;
  confirmed: number; seed_total: number; undo: { batch: string; n: number; at: string } | null;
  counts: Record<"1" | "2" | "3" | "total", number>; skipped_pending: number; items: Cand[];
};
const TIER = { 1: "All three agree", 2: "Luna + Jev agree", 3: "Luna, Jev leaning" } as const;
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function LabelsPage({ live }: { live: Live }) {
  const [d, setD] = useState<Resp | null>(null);
  const [tier, setTier] = useState<0 | 1 | 2 | 3>(0);
  const [focus, setFocus] = useState(0);
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const [picker, setPicker] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const start = useStart(live);
  const load = useCallback(async () => { try { setD(await api<Resp>("GET", "/api/labels")); } catch (e) { live.say((e as ApiError).message, "error"); } }, [live]);
  useEffect(() => { void load(); }, [load, live.lastRun?.id]);
  const folders = (live.data?.folders ?? []).filter((f) => f.slug !== "to-sort");
  const names = useMemo(() => Object.fromEntries(folders.map((f) => [f.slug, f.name])), [folders]);
  const list = useMemo(() => (d?.items ?? []).filter((c) => !tier || c.tier === tier), [d, tier]);
  const cur = list[Math.min(focus, list.length - 1)];

  const act = useCallback(async (c: Cand, action: "accept" | "keep" | "other", slug?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ batch: string; item: Item }>("POST", `/api/labels/${c.id}`, { action, ...(slug ? { slug } : {}) });
      live.patchItem(r.item);
      setLeaving((s) => new Set(s).add(c.id));
      const to = action === "keep" ? c.current : action === "accept" ? c.suggested : slug!;
      live.say(action === "keep" ? `Kept in ${names[to] ?? to}` : `Moved to ${names[to] ?? to}`);
      setTimeout(() => {
        setLeaving((s) => { const n = new Set(s); n.delete(c.id); return n; });
        setD((x) => x && { ...x, items: x.items.filter((i) => i.id !== c.id), confirmed: x.confirmed + 1, undo: { batch: r.batch, n: 1, at: new Date().toISOString() },
          counts: { ...x.counts, [c.tier]: x.counts[String(c.tier) as "1"] - 1, total: x.counts.total - 1 } });
      }, 260);
    } catch (e) { live.say((e as ApiError).message, "error"); }
    finally { setBusy(false); }
  }, [busy, live, names]);

  const bulk = async () => {
    setBusy(true);
    try { const r = await api<{ n: number }>("POST", "/api/labels/bulk-accept", { tiers: [1] }); live.say(`Accepted ${r.n} suggestions`); await load(); void live.reloadData(); }
    catch (e) { live.say((e as ApiError).message, "error"); }
    finally { setBusy(false); }
  };
  const undo = useCallback(async () => {
    if (!d?.undo) return;
    try { const r = await api<{ n: number; items: Item[] }>("POST", "/api/labels/undo", { batch: d.undo.batch }); r.items.forEach(live.patchItem); live.say(`Undid ${r.n} change${r.n === 1 ? "" : "s"}`); await load(); }
    catch (e) { live.say((e as ApiError).message, "error"); }
  }, [d, live, load]);

  // keyboard: j/k move · a use suggested · c keep current · o other folder · u undo
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey || picker) return;
      if (e.key === "j") { e.preventDefault(); setFocus((i) => Math.min(list.length - 1, i + 1)); }
      else if (e.key === "k") { e.preventDefault(); setFocus((i) => Math.max(0, i - 1)); }
      else if (e.key === "a" && cur) void act(cur, "accept");
      else if (e.key === "c" && cur) void act(cur, "keep");
      else if (e.key === "o" && cur) { e.preventDefault(); setPicker(cur.id); }
      else if (e.key === "u") void undo();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [list.length, cur, act, undo, picker]);
  useEffect(() => { if (focus > 0) listRef.current?.querySelector<HTMLElement>(`[data-i="${focus}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [focus]);
  useEffect(() => { setFocus((f) => Math.max(0, Math.min(f, list.length - 1))); }, [list.length]);

  const sub = !d ? "Loading…" : d.available
    ? <>{d.counts.total ? <>{d.counts.total} posts where the classifier disagrees with your folder.</> : "Nothing left to review."} <span className="text-faint">· {d.confirmed} of {d.seed_total} confirmed by you · from the accuracy test {ago(d.eval!.at)}</span></>
    : "Posts where the classifier disagrees with your folder.";

  return (
    <Page live={live} title="Review labels" sub={sub}
      right={d?.undo ? <Btn kind="secondary" onClick={undo}><Undo2 size={14} /> Undo{d.undo.n > 1 ? ` ${d.undo.n}` : ""}</Btn> : undefined}
      nav={d?.available && d.counts.total > 0 ? <Segmented label="Show" value={String(tier)} onChange={(v) => { setTier(Number(v) as 0 | 1 | 2 | 3); setFocus(0); }}
        options={([0, 1, 2, 3] as const).map((t) => ({ value: String(t), label: t ? TIER[t] : "All", count: t ? d.counts[String(t) as "1"] : d.counts.total, disabled: !!t && !d.counts[String(t) as "1"] }))} /> : undefined}>
      {d && !d.available && (
        <Card title={d.reason === "no_eval" ? "Run the accuracy test first" : "Run the accuracy test once more"}
          sub={d.reason === "no_eval" ? "The review list comes from the accuracy test’s answers for each of your posts." : "Your last test was made before this screen existed, so it didn’t keep each post’s answers. One more run (about $0.15) fills this list."}>
          <Btn kind="primary" disabled={!!live.progress} reason={live.progress?.kind === "eval" ? null : reasonFor(live)} onClick={() => start("/api/eval/run", {}, "Accuracy test started")}>{live.progress?.kind === "eval" ? `Running… ${live.progress.done}/${live.progress.total}` : "Run accuracy test · $0.15"}</Btn>
        </Card>
      )}
      {d?.available && d.counts.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-[#f7f7f7] px-5 py-4 sm:px-6">
          <div className="text-[13.5px] text-mute">
            {d.counts["1"] > 0 ? <><b className="font-semibold text-ink">{d.counts["1"]}</b> where Luna, both Jev passes and your similar posts all point to the same other folder.</> : "No posts where all three agree; go through the rest one by one."}
            <span className="hidden text-faint lg:inline"> Your choices become labelled examples and the truth for the next accuracy test.</span>
          </div>
          {d.counts["1"] > 0 && <Btn kind="primary" disabled={busy} onClick={bulk}><Check size={14} /> Accept all {d.counts["1"]} where all three agree</Btn>}
        </div>
      )}
      {d?.available && d.counts.total > 0 && (
        <p className="hidden items-center gap-3 text-[12px] text-faint md:flex">
          {[["j", "k", "move"], ["a", "use suggested"], ["c", "keep current"], ["o", "other folder"], ["u", "undo"]].map((g) => (
            <span key={g.join()} className="inline-flex items-center gap-1">{g.slice(0, -1).map((x) => <kbd key={x} className="inline-grid h-5 min-w-5 place-items-center rounded-md bg-white px-1 font-sans text-[11px] font-medium text-mute shadow-[0_0_0_1px_rgba(0,0,0,.08)]">{x}</kbd>)}{g[g.length - 1]}</span>
          ))}
        </p>
      )}
      {d?.available && d.counts.total === 0 && (
        <Card><Empty icon={<Check size={20} />} title="All reviewed"
          sub={<>Re-run the accuracy test to grade the classifier against your confirmed labels{d.skipped_pending ? `; ${d.skipped_pending} suggestions into folders the taxonomy change removes are hidden` : ""}.</>}
          action={<div className="flex flex-wrap justify-center gap-2"><Btn kind="primary" disabled={!!live.progress} reason={reasonFor(live)} onClick={() => start("/api/eval/run", {}, "Accuracy test started")}>Re-run accuracy test</Btn><a href="#eval" className="inline-flex h-9 items-center rounded-full px-4 text-[13.5px] font-medium text-ink ring-1 ring-inset ring-[#e6e6e6] hover:bg-[#f7f7f7]">See the last report</a></div>} /></Card>
      )}
      <ul ref={listRef} className="space-y-3">
        {list.map((c, i) => (
          <LabelCard key={c.id} c={c} i={i} names={names} folders={folders} focused={i === focus} leaving={leaving.has(c.id)} picker={picker === c.id}
            onFocus={() => setFocus(i)} onPicker={(v) => setPicker(v ? c.id : null)} onAct={(a, s) => act(c, a, s)} />
        ))}
      </ul>
      <Toast toast={live.toast} />
    </Page>
  );
}

function Badge({ ok, label, title }: { ok: boolean; label: string; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium", ok ? "bg-[#ecf8f1] text-[#0e7a42]" : "bg-[#f5f5f5] text-faint line-through decoration-[#d4d4d4]")}>
      {ok && <Check size={11} strokeWidth={3} />}{label}
    </span>
  );
}

function LabelCard({ c, i, names, folders, focused, leaving, picker, onFocus, onPicker, onAct }: {
  c: Cand; i: number; names: Record<string, string>; folders: { slug: string; name: string; description: string; count: number; design: boolean; hue: number; covers?: string[] }[];
  focused: boolean; leaving: boolean; picker: boolean; onFocus: () => void; onPicker: (v: boolean) => void; onAct: (a: "accept" | "keep" | "other", slug?: string) => void;
}) {
  const it = c.item;
  const v = visualOf(it);
  const text = previewText(it).replace(/\s*\n+\s*/g, " ");
  return (
    <li data-i={i} onPointerDown={onFocus}
      className={cn("rounded-[24px] bg-white p-4 transition-shadow duration-200 sm:p-6", focused ? "shadow-[0_0_0_1.5px_#111,0_16px_40px_-18px_rgba(0,0,0,.28)]" : "shadow-[0_0_0_1px_rgba(0,0,0,.055),0_1px_2px_rgba(0,0,0,.03)]", leaving && "row-out")}>
      <div className="flex gap-4">
        <a href={it.url} target="_blank" rel="noreferrer" className="shrink-0" aria-label="Open on X">
          {v ? <img src={v.src} alt="" className="h-20 w-20 rounded-2xl object-cover sm:h-24 sm:w-24" style={{ background: it.tint || "#f2f2f2" }} />
            : <div className="grid h-20 w-20 place-items-center rounded-2xl border border-[#eaeaea] p-2 text-left text-[9.5px] leading-tight text-mute sm:h-24 sm:w-24"><span className="line-clamp-5">{text}</span></div>}
        </a>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[13px]"><Avatar src={it.author.avatar} name={it.author.name} size={16} square={it.author.square} /><span className="truncate font-semibold text-ink">{it.author.name}</span><span className="truncate text-faint">@{it.author.handle}</span>
            <span className="ml-auto hidden shrink-0 text-[11.5px] font-medium text-faint sm:inline">{TIER[c.tier]}</span></div>
          {text && <p className="mt-1 line-clamp-2 text-[13.5px] leading-[1.45] text-[#3a3a3a]">{text}</p>}
          {it.caption && <p className="mt-1 line-clamp-1 text-[12.5px] text-faint"><span className="font-medium text-mute">Luna saw:</span> {it.caption}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
            <span className="inline-flex h-7 items-center rounded-full bg-[#f3f3f3] px-3 text-mute">{names[c.current] ?? c.current}</span>
            <ArrowRight size={14} className="text-faint" />
            <span className="inline-flex h-7 items-center rounded-full px-3 font-semibold text-ink ring-1 ring-inset ring-ink">{names[c.suggested] ?? c.suggested}</span>
            <span className="text-[12px] tabular-nums text-faint">Jev {pct(c.jev_p)} <span className="text-[#cfcfcf]">vs</span> {pct(c.jev_p_current)} for current</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Badge ok={c.agree.luna} label="Luna" />
            <Badge ok={c.agree.jev} label={c.agree.jev ? "Jev ×2" : c.agree.jev_pass1 || c.agree.jev_pass2 ? "Jev ×1" : "Jev"} title="Both Jev passes (shuffled folder order)" />
            <Badge ok={c.agree.knn} label={`Similar posts${c.knn_share_suggested ? ` ${pct(c.knn_share_suggested)}` : ""}`} title={c.knn_top ? `Most of the 10 most similar posts are in ${names[c.knn_top] ?? c.knn_top}` : undefined} />
          </div>
        </div>
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-[#f2f2f2] pt-4">
        <Btn size="sm" kind="primary" onClick={() => onAct("accept")}>Use {names[c.suggested] ?? "suggested"}</Btn>
        <Btn size="sm" kind="secondary" onClick={() => onAct("keep")}>Keep {names[c.current] ?? "current"}</Btn>
        <div className="relative">
          <Btn size="sm" kind="outline" onClick={() => onPicker(!picker)}>Other folder… <ChevronDown size={13} /></Btn>
          {picker && <FolderPicker folders={folders} current={c.current} onPick={(s) => { onPicker(false); onAct("other", s); }} onClose={() => onPicker(false)} />}
        </div>
      </div>
    </li>
  );
}
