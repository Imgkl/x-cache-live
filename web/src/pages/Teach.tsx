/** Teach (#teach): the fuzzy posts, boundary by boundary, one tap each. Your pick becomes your label (and the next
 *  accuracy test's truth). Keys: j/k move · 1 keep current · 2 the other folder · o other folder · u undo. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, Check, ChevronDown, RotateCw, Undo2 } from "lucide-react";
import type { Item } from "../types";
import { api, ApiError } from "../lib/api";
import type { Live } from "../hooks/useLive";
import { cn, previewText, visualOf } from "../lib/utils";
import { Btn, Card, Dialog, Page, Toast } from "../components/ui";
import { Avatar } from "../components/Pin";
import { FolderPicker } from "../components/ToSort";
import { useStart } from "../components/Sync";
import { reasonFor } from "../lib/reasons";
import { RollNumber } from "../components/RollNumber";

type TItem = { id: string; current: string; alt: string; reason: string | null; source: "unsure" | "judge_vs_you"; pair: string; item: Item };
type Resp = { refile_due?: boolean; total: number; done: number; left: number; created_at: string; fuzzy_total: number; pairs: Record<string, number>; undo: { batch: string; n: number; at: string } | null; items: TItem[] };
type Learned = { at: string; pair: string; rule: string; ids: string[] };

export function TeachPage({ live }: { live: Live }) {
  const [d, setD] = useState<Resp | null>(null);
  const [focus, setFocus] = useState(0);
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const [picker, setPicker] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dropId, setDropId] = useState<string | null>(null);
  const [learned, setLearned] = useState<Learned[] | null>(null);
  const [est, setEst] = useState<{ items: number; usd: number } | null>(null);
  const start = useStart(live);
  const loadLearned = useCallback(async () => {
    try { const g = await api<{ learned: Learned[] }>("GET", "/api/guide"); setLearned(g.learned); const e = await api<{ items: number; usd: number }>("POST", "/api/classify/estimate", { scope: "unlabelled" }); setEst(e); } catch { /* optional */ }
  }, []);
  useEffect(() => { void loadLearned(); }, [loadLearned, live.lastRun?.id]);
  const load = useCallback(async () => { try { setD(await api<Resp>("GET", "/api/teach")); } catch (e) { live.say((e as ApiError).message, "error"); } }, [live]);
  useEffect(() => { void load(); }, [load]);
  const folders = (live.data?.folders ?? []).filter((f) => f.slug !== "to-sort");
  const names = useMemo(() => Object.fromEntries(folders.map((f) => [f.slug, f.name])), [folders]);
  const list = d?.items ?? [];
  const cur = list[Math.min(focus, list.length - 1)];

  const act = useCallback(async (t: TItem, slug: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ batch: string; item: Item }>("POST", `/api/teach/${t.id}`, { slug });
      live.patchItem(r.item);
      setLeaving((s) => new Set(s).add(t.id));
      live.say(slug === t.current ? `Kept in ${names[slug] ?? slug}` : `Moved to ${names[slug] ?? slug}`);
      setTimeout(() => {
        setLeaving((s) => { const n = new Set(s); n.delete(t.id); return n; });
        setD((x) => x && { ...x, items: x.items.filter((i) => i.id !== t.id), done: x.done + 1, left: x.left - 1, undo: { batch: r.batch, n: 1, at: new Date().toISOString() },
          pairs: { ...x.pairs, [t.pair]: Math.max(0, (x.pairs[t.pair] ?? 1) - 1) } });
      }, 220);
    } catch (e) { live.say((e as ApiError).message, "error"); }
    finally { setBusy(false); }
  }, [busy, live, names]);
  const undo = useCallback(async () => {
    if (!d?.undo) return;
    try { const r = await api<{ n: number; items: Item[] }>("POST", "/api/labels/undo", { batch: d.undo.batch }); r.items.forEach(live.patchItem); live.say("Undone"); await load(); }
    catch (e) { live.say((e as ApiError).message, "error"); }
  }, [d, live, load]);
  const drop = useCallback(async (id: string) => {
    setDropId(null);
    try {
      const r = await api<{ queued?: boolean }>("POST", `/api/items/${id}/unbookmark`);
      live.say(r?.queued ? "Unbookmark queued; it runs after the current job" : "Removing the bookmark on X…");
      setLeaving((s) => new Set(s).add(id));
      setTimeout(() => { setLeaving((s) => { const n = new Set(s); n.delete(id); return n; }); setD((x) => x && { ...x, items: x.items.filter((i) => i.id !== id), left: x.left - 1, total: x.total - 1 }); }, 220);
    } catch (e) { live.say((e as ApiError).message, "error"); }
  }, [live]);
  const regen = async () => { setBusy(true); try { setD(await api<Resp>("POST", "/api/teach/regenerate", {})); live.say("Teach set rebuilt"); } catch (e) { live.say((e as ApiError).message, "error"); } finally { setBusy(false); } };

  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey || picker || dropId) return;
      if (e.key === "j") { e.preventDefault(); setFocus((i) => Math.min(list.length - 1, i + 1)); }
      else if (e.key === "k") { e.preventDefault(); setFocus((i) => Math.max(0, i - 1)); }
      else if (e.key === "1" && cur) void act(cur, cur.current);
      else if (e.key === "2" && cur) void act(cur, cur.alt);
      else if (e.key === "o" && cur) { e.preventDefault(); setPicker(cur.id); }
      else if (e.key === "u") void undo();
      else if (e.key === "x" && cur) { e.preventDefault(); setDropId(cur.id); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [list.length, cur, act, undo, picker, dropId]);
  useEffect(() => { if (focus > 0) listRef.current?.querySelector<HTMLElement>(`[data-i="${focus}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [focus]);
  useEffect(() => { setFocus((f) => Math.max(0, Math.min(f, list.length - 1))); }, [list.length]);

  const pairLabel = (p: string) => p.split("|").map((s) => names[s] ?? s).join(" or ");
  const sub = !d ? "Loading…" : d.left
    ? <><RollNumber value={d.left} className="tabular-nums" /> fuzzy posts left of {d.total}. Pick the folder you'd look in. Each answer becomes your label; the next relabel and accuracy test learn from it.</>
    : <>All {d.total} answered. {d.fuzzy_total ? `${d.fuzzy_total} new fuzzy posts have appeared since.` : "Nothing fuzzy left."}</>;

  return (
    <Page live={live} title="Teach" sub={sub}
      right={<div className="flex gap-2">{d?.undo && <Btn kind="secondary" onClick={undo}><Undo2 size={14} /> Undo</Btn>}<Btn kind="outline" disabled={busy} onClick={regen} title="Rebuild the set from today's fuzzy posts"><RotateCw size={14} /> Rebuild</Btn></div>}>
      {d && d.left > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-[20px] bg-[#f7f7f7] px-5 py-4 text-[12.5px] text-mute sm:px-6">
          <span className="mr-1 font-semibold text-ink">Boundaries left:</span>
          {Object.entries(d.pairs).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([p, n]) => <span key={p} className="inline-flex h-6 items-center gap-1 rounded-full bg-white px-2.5 shadow-[0_0_0_1px_rgba(0,0,0,.06)]">{pairLabel(p)} <b className="font-semibold text-ink">{n}</b></span>)}
        </div>
      )}
      {d && d.left > 0 && (
        <p className="hidden items-center gap-3 text-[12px] text-faint md:flex">
          {[["j", "k", "move"], ["1", "keep current"], ["2", "the other folder"], ["o", "other folder"], ["x", "unbookmark"], ["u", "undo"]].map((g) => (
            <span key={g.join()} className="inline-flex items-center gap-1">{g.slice(0, -1).map((x) => <kbd key={x} className="inline-grid h-5 min-w-5 place-items-center rounded-md bg-white px-1 font-sans text-[11px] font-medium text-mute shadow-[0_0_0_1px_rgba(0,0,0,.08)]">{x}</kbd>)}{g[g.length - 1]}</span>
          ))}
        </p>
      )}
      {d && d.left === 0 && (
        <Card title="All taught" sub={<>{d.done} answers. Three steps turn them into behaviour; each is a job you can watch in Activity.</>}>
          <ol className="space-y-4 text-[13.5px]">
            <li className="rise flex flex-wrap items-center gap-3" style={{ animationDelay: "40ms" }}><span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ink text-[12px] font-semibold text-white">1</span>
              <span className="min-w-0 flex-1 text-mute">Write rules from your new answers into the filing guide, replacing the old ones for the same folders{learned?.length ? <> · <b className="font-semibold text-ink">{learned.length} rules so far</b></> : null}.</span>
              <Btn kind={learned?.length ? "secondary" : "primary"} size="sm" disabled={!!live.progress} reason={reasonFor(live)} onClick={() => start("/api/teach/learn", {}, "Learning from your answers…")}>{learned?.length ? "Learn again" : "Write the rules"}</Btn></li>
            <li className="rise flex flex-wrap items-center gap-3" style={{ animationDelay: "120ms" }}><span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ink text-[12px] font-semibold text-white">2</span>
              <span className="min-w-0 flex-1 text-mute">{d.refile_due ? "New rules since the last re-file: re-file" : "Re-file"} every post you didn't label by hand under the rules{est ? ` · ${est.items} posts, about $${est.usd.toFixed(2)}` : ""}.{d.refile_due ? "" : " Not needed right now."} Your labels are never touched.</span>
              <Btn kind={d.refile_due ? "primary" : "secondary"} size="sm" disabled={!!live.progress || !learned?.length} reason={reasonFor(live)} onClick={() => start("/api/classify/reclassify", { scope: "unlabelled", dry: false }, "Re-filing…")}>Re-file the rest</Btn></li>
            <li className="rise flex flex-wrap items-center gap-3" style={{ animationDelay: "200ms" }}><span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ink text-[12px] font-semibold text-white">3</span>
              <span className="min-w-0 flex-1 text-mute">Grade the classifier against your labels.</span>
              <Btn kind="secondary" size="sm" disabled={!!live.progress} reason={reasonFor(live)} onClick={() => start("/api/eval/run", {}, "Accuracy test started")}>Run accuracy test</Btn></li>
          </ol>
          {learned && learned.length > 0 && (
            <div className="mt-5 border-t border-[#f2f2f2] pt-4">
              <div className="mb-2 text-[12px] font-semibold text-mute">Learned rules <span className="font-normal text-faint">· edit or delete in Settings › Classifier › Filing guide</span></div>
              <ul className="space-y-1.5 text-[13px] text-[#3a3a3a]">{learned.map((r, i) => <li key={i}><span className="text-faint">{r.pair.split("|").map((s) => names[s] ?? s).join(" or ")} · </span>{r.rule}</li>)}</ul>
            </div>
          )}
          {d.fuzzy_total > 0 && <div className="mt-4 text-[12.5px] text-faint">{d.fuzzy_total} new fuzzy posts have appeared since this set was built. <button type="button" className="underline decoration-[#cfcfcf] underline-offset-4" onClick={regen}>Rebuild the set</button></div>}
        </Card>
      )}
      <ul ref={listRef} className="space-y-3">
        {list.map((t, i) => {
          const prev = list[i - 1];
          return (
            <li key={t.id} className="space-y-3">
              {(!prev || prev.pair !== t.pair) && <div className="px-2 pt-3 text-[12px] font-semibold uppercase tracking-wide text-faint">{pairLabel(t.pair)} · {d?.pairs[t.pair] ?? 0}</div>}
              <TeachCard t={t} i={i} names={names} folders={folders} focused={i === focus} leaving={leaving.has(t.id)} picker={picker === t.id}
                onFocus={() => setFocus(i)} onPicker={(v) => setPicker(v ? t.id : null)} onPick={(s) => act(t, s)} onDrop={() => setDropId(t.id)} canDrop={!!live.status?.keys.x_connected} />
            </li>
          );
        })}
      </ul>
      <Dialog open={!!dropId} onClose={() => setDropId(null)} title="Unbookmark on X?"
        actions={<><Btn kind="ghost" onClick={() => setDropId(null)}>Cancel</Btn><Btn kind="primary" onClick={() => dropId && drop(dropId)}>Unbookmark · $0.005</Btn></>}>
        Removes this post from your bookmarks on x.com (X charges $0.005) and moves it to the Archive here. It leaves the Teach list. You can restore it from Settings › Archive, but it won’t be re-bookmarked on X.
      </Dialog>
      <Toast toast={live.toast} />
    </Page>
  );
}

function TeachCard({ t, i, names, folders, focused, leaving, picker, onFocus, onPicker, onPick, onDrop, canDrop }: {
  t: TItem; i: number; names: Record<string, string>; folders: { slug: string; name: string; description: string; count: number; design: boolean; hue: number; covers?: string[] }[];
  focused: boolean; leaving: boolean; picker: boolean; onFocus: () => void; onPicker: (v: boolean) => void; onPick: (slug: string) => void; onDrop: () => void; canDrop: boolean;
}) {
  const it = t.item;
  const v = visualOf(it);
  const text = previewText(it).replace(/\s*\n+\s*/g, " ");
  return (
    <div data-i={i} onPointerDown={onFocus}
      className={cn("rounded-[24px] bg-white p-4 transition-shadow duration-200 sm:p-6", focused ? "shadow-[0_0_0_1.5px_#111,0_16px_40px_-18px_rgba(0,0,0,.28)]" : "shadow-[0_0_0_1px_rgba(0,0,0,.055),0_1px_2px_rgba(0,0,0,.03)]", leaving && "row-out")}>
      <div className="flex gap-4">
        <a href={it.url} target="_blank" rel="noreferrer" className="shrink-0" aria-label="Open on X">
          {v ? <img src={v.src} alt="" className="h-20 w-20 rounded-2xl object-cover sm:h-24 sm:w-24" style={{ background: it.tint || "#f2f2f2" }} />
            : <div className="grid h-20 w-20 place-items-center rounded-2xl border border-[#eaeaea] p-2 text-left text-[9.5px] leading-tight text-mute sm:h-24 sm:w-24"><span className="line-clamp-5">{text}</span></div>}
        </a>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[13px]"><Avatar src={it.author.avatar} name={it.author.name} size={16} square={it.author.square} /><span className="truncate font-semibold text-ink">{it.author.name}</span><span className="truncate text-faint">@{it.author.handle}</span>
            <span className="ml-auto hidden shrink-0 text-[11.5px] font-medium text-faint sm:inline">{t.source === "unsure" ? "filed unsure" : "judge disagrees with you"}</span></div>
          {text && <p className="mt-1 line-clamp-3 text-[13.5px] leading-[1.45] text-[#3a3a3a]">{text}</p>}
          {it.caption && <p className="mt-1 line-clamp-1 text-[12.5px] text-faint"><span className="font-medium text-mute">Image:</span> {it.caption}</p>}
          {t.reason && <p className="mt-1 line-clamp-2 text-[12.5px] text-mute"><span className="font-medium">Judge:</span> {t.reason}</p>}
          {it.tags.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{it.tags.map((g) => <span key={g} className="inline-flex h-5 items-center rounded-full bg-[#f3f3f3] px-2 text-[11px] font-medium text-mute">{g}</span>)}</div>}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#f2f2f2] pt-4">
        <Btn size="sm" kind={t.source === "unsure" ? "primary" : "secondary"} onClick={() => onPick(t.current)}><kbd className="mr-1 text-[10px] opacity-60">1</kbd> {names[t.current] ?? t.current}</Btn>
        <Btn size="sm" kind={t.source === "unsure" ? "secondary" : "primary"} onClick={() => onPick(t.alt)}><kbd className="mr-1 text-[10px] opacity-60">2</kbd> {names[t.alt] ?? t.alt}</Btn>
        <div className="relative">
          <Btn size="sm" kind="outline" onClick={() => onPicker(!picker)}>Other folder… <ChevronDown size={13} /></Btn>
          {picker && <FolderPicker folders={folders} current={t.current} onPick={(s) => { onPicker(false); onPick(s); }} onClose={() => onPicker(false)} />}
        </div>
        <Btn size="sm" kind="ghost" className="ml-auto" disabled={!canDrop} title={canDrop ? "Not worth keeping: remove the bookmark on X" : "Connect X to unbookmark"} onClick={onDrop}><Bookmark size={13} /> Unbookmark</Btn>
      </div>
    </div>
  );
}
