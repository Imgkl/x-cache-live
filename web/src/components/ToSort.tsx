/** To sort tray (§13.2): right-side sheet (bottom sheet on phones), one-tap top-3 filing, Other folder…, Always for @author, Suggest new folders. */
import { reasonFor } from "../lib/reasons";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, RotateCw, Search, Sparkles, X } from "lucide-react";
import type { Folder, Item } from "../types";
import { api, ApiError, type Decision } from "../lib/api";
import type { Live } from "../hooks/useLive";
import { cn, previewText, visualOf } from "../lib/utils";
import { Avatar } from "./Pin";
import { Btn, Empty, inputCls } from "./ui";
import { useStart } from "./Sync";

type Row = { item: Item; decision: Decision | null; top3: { slug: string; p: number }[]; other_pile: boolean };
type Suggestion = { id: number; name: string; slug: string; description: string; typical: string; item_ids: string[] };

export function ToSortTray({ open, onClose, live, folders, onOpenItem }: { open: boolean; onClose: () => void; live: Live; folders: Folder[]; onOpenItem: (id: string) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const [sugs, setSugs] = useState<Suggestion[]>([]);
  const start = useStart(live);
  const load = useCallback(async () => {
    try { setRows(await api<Row[]>("GET", "/api/review")); setSugs(await api<Suggestion[]>("GET", "/api/suggestions")); } catch { /* ignore */ }
  }, []);
  useEffect(() => { if (open) void load(); }, [open, load, live.status?.to_sort_count, live.lastRun?.id]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", k, true);
    const prev = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k, true); document.body.style.overflow = prev; };
  }, [open, onClose]);
  const names = useMemo(() => Object.fromEntries(folders.map((f) => [f.slug, f.name])), [folders]);
  if (!open) return null;

  const file = async (row: Row, slug: string, always: boolean) => {
    try {
      const r = await api<{ item: Item }>("POST", `/api/items/${row.item.id}/file`, { slug, ...(always ? { make_rule: { type: "author", value: row.item.author.handle } } : {}) });
      setLeaving((s) => new Set(s).add(row.item.id));
      setTimeout(() => { setRows((rs) => rs?.filter((x) => x.item.id !== row.item.id) ?? null); live.patchItem(r.item); void live.refreshStatus(); }, 280);
      live.say(`Filed in ${names[slug]}${always ? ` · always for @${row.item.author.handle}` : ""}`);
    } catch (e) { live.say((e as ApiError).message, "error"); }
  };
  const pile = rows?.filter((r) => r.other_pile).length ?? 0;
  const errors = rows?.filter((r) => r.decision?.outcome === "error").length ?? 0;

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-end sm:items-stretch" role="dialog" aria-modal="true" aria-label="To sort">
      <div className="fade-in absolute inset-0 bg-black/30" onClick={onClose} />
      <aside className="sheet-in relative flex max-h-[88vh] w-full flex-col rounded-t-[24px] bg-white shadow-[0_40px_100px_-24px_rgba(0,0,0,.45)] sm:max-h-none sm:w-[460px] sm:rounded-none sm:rounded-l-[24px]">
        <div className="flex items-center justify-between border-b border-[#f2f2f2] px-5 pb-4 pt-5 sm:px-7 sm:pt-7">
          <div>
            <h2 className="text-[24px] font-semibold leading-tight tracking-[-0.03em] text-ink">To sort</h2>
            <p className="mt-0.5 text-[13px] text-mute">{rows ? `${rows.length} post${rows.length === 1 ? "" : "s"} the classifier wasn’t sure about` : "Loading…"}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#f3f3f3]"><X size={18} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8 pt-2 sm:px-7">
          {errors > 0 && (
            <div className="mb-3 flex items-center justify-between gap-3 rounded-2xl border border-[#ededed] px-4 py-3 text-[13px] text-mute">
              <span>{errors} couldn’t be classified (a provider was down).</span>
              <Btn size="sm" kind="outline" onClick={() => start("/api/items/retry-errors", undefined, "Retrying")}><RotateCw size={13} /> Retry</Btn>
            </div>
          )}
          {sugs.map((s) => <SuggestionCard key={s.id} s={s} rows={rows ?? []} live={live} onDone={load} />)}
          {pile >= 5 && sugs.length === 0 && (
            <div className="mb-4 rounded-2xl bg-[#f6f6f6] p-4">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-ink"><Sparkles size={15} /> Suggest new folders</div>
              <p className="mt-1 text-[13px] text-mute">{pile} posts don’t fit any folder. Luna can group them into new folders for you to approve (under $0.002).</p>
              <Btn size="sm" kind="primary" className="mt-3" disabled={!!live.progress} reason={reasonFor(live)} onClick={() => start("/api/suggestions/generate", undefined, "Grouping the Other pile…")}>Suggest folders</Btn>
            </div>
          )}
          {rows?.length === 0 && !((live.data?.items ?? []).some((i) => i.unsure)) && (
            <Empty icon={<Check size={20} />} title="All sorted" sub="New posts the classifier isn’t sure about land here." />
          )}
          {(live.data?.items ?? []).some((i) => i.unsure) && (
            <div className="mb-4">
              <div className="mb-2 text-[13px] font-semibold text-ink">Check unsure ({(live.data?.items ?? []).filter((i) => i.unsure).length})</div>
              <ul className="divide-y divide-[#f0f0f0]">
                {(live.data?.items ?? []).filter((i) => i.unsure).slice(0, 20).map((it) => (
                  <li key={it.id} className="flex items-center justify-between gap-3 py-2">
                    <button type="button" onClick={() => onOpenItem(it.id)} className="min-w-0 truncate text-left text-[13px] text-ink">{it.author.name}</button>
                    <span className="shrink-0 text-[12px] text-faint">{names[it.folder] ?? it.folder}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ul className="divide-y divide-[#f0f0f0]">
            {rows?.map((r) => <TrayRow key={r.item.id} row={r} names={names} folders={folders} leaving={leaving.has(r.item.id)} onFile={(slug, always) => file(r, slug, always)} onOpen={() => onOpenItem(r.item.id)} />)}
          </ul>
        </div>
      </aside>
    </div>
  );
}

function TrayRow({ row, names, folders, leaving, onFile, onOpen }: { row: Row; names: Record<string, string>; folders: Folder[]; leaving: boolean; onFile: (slug: string, always: boolean) => void; onOpen: () => void }) {
  const [always, setAlways] = useState(false);
  const [pick, setPick] = useState(false);
  const it = row.item;
  const v = visualOf(it);
  const text = previewText(it).replace(/\s*\n+\s*/g, " ");
  const why = row.decision?.reasons?.[0] ?? (it.decision?.reasons?.[0]);
  const top = row.top3.filter((t) => t.slug !== "other" && names[t.slug]).slice(0, 3);
  return (
    <li className={cn("py-5", leaving && "row-out")}>
      <div className="flex items-start gap-4">
        <button type="button" onClick={onOpen} className="shrink-0" aria-label="Open post">
          {v ? <img src={v.src} alt="" className="h-20 w-20 rounded-2xl object-cover transition hover:opacity-90" style={{ background: it.tint || "#f2f2f2" }} />
            : <div className="grid h-20 w-20 place-items-center rounded-2xl bg-[#f6f6f6] p-2 text-left text-[9.5px] leading-tight text-mute"><span className="line-clamp-5">{text}</span></div>}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[13px]"><Avatar src={it.author.avatar} name={it.author.name} size={16} square={it.author.square} /><span className="truncate font-semibold text-ink">{it.author.name}</span><span className="truncate text-faint">@{it.author.handle}</span></div>
          {text && <p className="mt-1 line-clamp-2 text-[13px] leading-[1.4] text-[#4a4a4a]">{text}</p>}
          {it.caption && <p className="mt-1 line-clamp-1 text-[12px] text-faint">{it.caption}</p>}
          {why && <p className="mt-1.5 text-[12px] text-mute">Why: {why}</p>}
        </div>
      </div>
      <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
        {top.map((t, i) => (
          <button key={t.slug} type="button" onClick={() => onFile(t.slug, always)}
            className={cn("inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition", i === 0 ? "bg-ink text-white hover:bg-black" : "bg-[#f3f3f3] text-ink hover:bg-[#e9e9e9]")}>
            {names[t.slug]}<span className={cn("tabular-nums", i === 0 ? "text-white/55" : "text-faint")}>{Math.round(t.p * 100)}%</span>
          </button>
        ))}
        <div className="relative">
          <button type="button" onClick={() => setPick((v) => !v)} className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-[13px] font-medium text-ink ring-1 ring-inset ring-[#e6e6e6] hover:bg-[#f7f7f7]">Other folder… <ChevronDown size={13} /></button>
          {pick && <FolderPicker folders={folders} onPick={(s) => { setPick(false); onFile(s, always); }} onClose={() => setPick(false)} />}
        </div>
      </div>
      <label className="mt-2.5 inline-flex cursor-pointer select-none items-center gap-2 text-[12px] text-mute">
        <span className={cn("grid h-4 w-4 place-items-center rounded-[5px] transition", always ? "bg-ink text-white" : "ring-1 ring-inset ring-[#cfcfcf]")}>{always && <Check size={11} strokeWidth={3} />}</span>
        <input type="checkbox" className="sr-only" checked={always} onChange={(e) => setAlways(e.target.checked)} />
        Always for @{it.author.handle}
      </label>
    </li>
  );
}

export function FolderPicker({ folders, onPick, onClose, current, align = "left" }: { folders: Folder[]; onPick: (slug: string) => void; onClose: () => void; current?: string; align?: "left" | "right" }) {
  const [q, setQ] = useState("");
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest("[data-picker]")) onClose(); };
    setTimeout(() => document.addEventListener("pointerdown", down), 0);
    return () => document.removeEventListener("pointerdown", down);
  }, [onClose]);
  const list = folders.filter((f) => f.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div data-picker className={cn("pop-menu absolute top-10 z-50 w-64 overflow-hidden rounded-2xl bg-white shadow-[0_0_0_1px_rgba(0,0,0,.06),0_24px_60px_-16px_rgba(0,0,0,.25)]", align === "right" ? "right-0" : "left-0")}>
      <div className="p-2"><label className="flex h-9 items-center gap-2 rounded-full bg-[#f3f3f3] px-3 text-[13px]"><Search size={14} className="text-faint" /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a folder" className="no-ring w-full bg-transparent outline-none placeholder:text-faint" /></label></div>
      <ul className="max-h-72 overflow-y-auto px-1.5 pb-1.5">
        {list.map((f) => (
          <li key={f.slug}><button type="button" onClick={() => onPick(f.slug)} className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-[13.5px] font-medium text-ink hover:bg-[#f5f5f5]">
            {f.covers?.[0] ? <img src={f.covers[0]} alt="" className="h-6 w-6 rounded-md object-cover" /> : <span className="h-6 w-6 rounded-md bg-[#f0f0f0]" />}
            <span className="flex-1 truncate">{f.name}</span>{f.slug === current && <Check size={14} />}
          </button></li>
        ))}
      </ul>
    </div>
  );
}

function SuggestionCard({ s, rows, live, onDone }: { s: Suggestion; rows: Row[]; live: Live; onDone: () => void }) {
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState(s.name);
  const [desc, setDesc] = useState(s.description);
  const thumbs = s.item_ids.map((id) => rows.find((r) => r.item.id === id)?.item).filter(Boolean) as Item[];
  const approve = async () => {
    try {
      const r = await api<{ slug: string; filed: number }>("POST", `/api/suggestions/${s.id}/approve`, edit ? { name, description: desc } : {});
      live.say(`Created ${name} and filed ${r.filed} posts`);
      await live.reloadData(); void live.refreshStatus(); onDone();
    } catch (e) { live.say((e as ApiError).message, "error"); }
  };
  return (
    <div className="mb-4 rounded-2xl border border-[#ededed] p-4">
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint"><Sparkles size={12} /> Suggested folder</div>
      {edit ? (
        <div className="mt-2 space-y-2"><input className={inputCls} value={name} maxLength={25} onChange={(e) => setName(e.target.value)} /><textarea className={cn(inputCls, "h-16 py-2")} value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
      ) : (
        <><div className="mt-1 text-[16px] font-semibold tracking-[-0.015em] text-ink">{s.name}</div><p className="mt-0.5 text-[13px] text-mute">{s.description}</p></>
      )}
      <div className="mt-3 flex -space-x-2">{thumbs.slice(0, 6).map((it) => { const v = visualOf(it); return v ? <img key={it.id} src={v.src} alt="" className="h-9 w-9 rounded-lg object-cover ring-2 ring-white" /> : <span key={it.id} className="grid h-9 w-9 place-items-center rounded-lg bg-[#f2f2f2] text-[10px] text-mute ring-2 ring-white">Aa</span>; })}
        <span className="ml-3 self-center pl-3 text-[12.5px] text-faint">{s.item_ids.length} posts</span></div>
      <div className="mt-3 flex gap-1.5">
        <Btn size="sm" kind="primary" onClick={approve}>Approve</Btn>
        <Btn size="sm" kind="secondary" onClick={() => setEdit((v) => !v)}>{edit ? "Cancel edit" : "Edit"}</Btn>
        <Btn size="sm" kind="ghost" onClick={async () => { await api("POST", `/api/suggestions/${s.id}/dismiss`); onDone(); }}>Dismiss</Btn>
      </div>
    </div>
  );
}
