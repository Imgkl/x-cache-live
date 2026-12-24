import { useEffect, useMemo, useRef, useState } from "react";
import type { Folder, Item } from "../types";
import { cn, plain, relative } from "../lib/utils";
import { ArrowRight, AtSign, Folder as FolderIcon, Hash, LayoutGrid, Loader2, Play, Search, Sparkles } from "lucide-react";
import { useSearch } from "../hooks/useSearch";
import { norm, snippetFor, wordPattern } from "../lib/search";

type Row =
  | { kind: "all"; n: number }
  | { kind: "folder"; folder: Folder }
  | { kind: "author"; handle: string; name: string; avatar: string | null; n: number }
  | { kind: "tag"; tag: string; n: number }
  | { kind: "item"; item: Item; words?: boolean };

/** Marks query words where they start a word (whole words for short ones), as the search matched them. */
function Highlight({ text, words }: { text: string; words: string[] }) {
  const re = wordPattern(words);
  if (!re) return <>{text}</>;
  const g = new RegExp(re.source, "giu");
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(g)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push(<mark key={m.index} className="rounded bg-[#fff2a8] px-0.5 text-ink">{m[0]}</mark>);
    last = m.index! + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

const HEAD: Record<Row["kind"], string> = { all: "", folder: "Folders", author: "People", tag: "Tags", item: "Posts" };

export function CommandPalette({
  open, onClose, items, folders, tags = [], onPick, onFolder, onAuthor, onTag, onSearchAll, initial = "",
}: {
  open: boolean; onClose: () => void;
  items: Item[]; folders: Folder[]; tags?: string[];
  onPick: (id: string) => void;
  onFolder: (slug: string) => void;
  onAuthor: (handle: string) => void;
  onTag?: (tag: string) => void;
  /** Enter on the first row: show every result on the wall */
  onSearchAll?: (q: string) => void;
  /** the wall's current search, to refine it */
  initial?: string;
}) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const fmap = useMemo(() => Object.fromEntries(folders.map((f) => [f.slug, f])), [folders]);

  const res = useSearch(open ? q : "", items, folders);
  const tagCount = useMemo(() => {
    const m: Record<string, number> = {};
    for (const it of items) for (const t of it.tags) m[t] = (m[t] || 0) + 1;
    return m;
  }, [items]);

  const authors = useMemo(() => {
    const m = new Map<string, { handle: string; name: string; avatar: string | null; n: number }>();
    for (const it of items) {
      const a = m.get(it.author.handle) || { handle: it.author.handle, name: it.author.name, avatar: it.author.avatar, n: 0 };
      a.n++; m.set(it.author.handle, a);
    }
    return [...m.values()].sort((a, b) => b.n - a.n);
  }, [items]);

  const rows: Row[] = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) {
      const recent = [...items].sort((a, b) => a.saved - b.saved).slice(0, 6);
      return [
        ...folders.slice(0, 6).map((f) => ({ kind: "folder" as const, folder: f })),
        ...recent.map((item) => ({ kind: "item" as const, item })),
      ];
    }
    const n = norm(s.replace(/^@/, ""));
    const person = s.startsWith("@");
    const fs = person ? [] : folders.filter((f) => norm(f.name).startsWith(n) || norm(f.name).includes(" " + n)).slice(0, 3);
    const as = authors.filter((a) => norm(a.handle).startsWith(n) || norm(a.name).split(" ").some((w) => w.startsWith(n) && n.length > 1) || (n.length > 3 && norm(a.name).includes(n))).slice(0, 3);
    const ts = person || !onTag ? [] : tags.filter((t) => norm(t).startsWith(n) || norm(t).includes(" " + n)).slice(0, 3);
    const total = res.results.length;
    return [
      ...(onSearchAll && total ? [{ kind: "all" as const, n: total }] : []),
      ...fs.map((folder) => ({ kind: "folder" as const, folder })),
      ...as.map((a) => ({ kind: "author" as const, ...a })),
      ...ts.map((tag) => ({ kind: "tag" as const, tag, n: tagCount[tag] || 0 })),
      ...res.results.slice(0, 30).map((x) => ({ kind: "item" as const, item: x.item, words: x.words })),
    ];
  }, [q, res, items, folders, authors, tags, tagCount, onTag, onSearchAll]);

  useEffect(() => { setActive(0); }, [q]);
  useEffect(() => {
    if (open) { setQ(initial); setActive(0); requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (r: Row | undefined) => {
    if (!r) return;
    if (r.kind === "all") onSearchAll?.(q.trim());
    if (r.kind === "item") onPick(r.item.id);
    if (r.kind === "tag") onTag?.(r.tag);
    if (r.kind === "folder") onFolder(r.folder.slug);
    if (r.kind === "author") onAuthor(r.handle);
    onClose();
  };

  if (!open) return null;
  const empty = !q.trim();
  let lastKind = "";

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center px-3 pt-[10vh]" role="dialog" aria-modal="true" aria-label="Search">
      <div className="fade-in absolute inset-0 bg-black/30 backdrop-blur-[2px]" onClick={onClose} />
      <div className="modal-in relative z-10 w-full max-w-2xl overflow-hidden rounded-[22px] bg-white shadow-[0_0_0_1px_rgba(0,0,0,.05),0_40px_100px_-24px_rgba(0,0,0,.4)]">
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search size={18} className="text-faint" />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(rows.length - 1, a + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
              if (e.key === "Enter") { e.preventDefault(); choose(rows[active]); }
              if (e.key === "Escape") { e.preventDefault(); onClose(); }
            }}
            placeholder="Describe what you’re looking for, or @someone…"
            className="no-ring h-14 w-full bg-transparent text-[16px] outline-none placeholder:text-faint"
            aria-autocomplete="list"
          />
          <kbd className="rounded-md border border-line bg-canvas px-1.5 py-0.5 font-sans text-[11px] text-mute">esc</kbd>
        </div>
        <ul ref={list} className="max-h-[60vh] overflow-y-auto p-2" role="listbox">
          {rows.length === 0 && !res.loading && <li className="px-4 py-10 text-center text-[14px] text-mute">Nothing close to “{q}”. Describe it another way.</li>}
          {rows.length === 0 && res.loading && <li className="flex items-center justify-center gap-2 px-4 py-10 text-[14px] text-mute"><Loader2 size={15} className="animate-spin" /> Searching by meaning…</li>}
          {rows.map((r, i) => {
            const header = r.kind !== lastKind && r.kind !== "all" ? (
              <div className="flex items-center gap-1.5 px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint first:pt-1">
                {r.kind === "item" && !empty && res.semantic && <Sparkles size={11} />}{r.kind === "item" && empty ? "Recently saved" : r.kind === "item" ? (res.semantic ? "Closest in meaning" : "Posts") : HEAD[r.kind]}
                {r.kind === "item" && !empty && res.loading && <Loader2 size={11} className="animate-spin" />}
              </div>
            ) : null;
            lastKind = r.kind;
            const on = i === active;
            const base = cn("flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition", on ? "bg-[#f3f3f3]" : "hover:bg-[#f7f7f7]");
            return (
              <li key={r.kind + (r.kind === "item" ? r.item.id : r.kind === "folder" ? r.folder.slug : r.kind === "author" ? r.handle : r.kind === "tag" ? r.tag : "")} data-i={i} role="option" aria-selected={on}>
                {header}
                {r.kind === "all" && (
                  <button type="button" className={base} onMouseMove={() => setActive(i)} onClick={() => choose(r)}>
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-ink text-white"><LayoutGrid size={16} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium text-ink">Show all results for “{q.trim()}”</span>
                      <span className="block text-[12px] text-mute">{res.results.length} posts{res.loading ? " so far" : ""} · on the wall</span>
                    </span>
                    {on && <ArrowRight size={15} className="text-faint" />}
                  </button>
                )}
                {r.kind === "tag" && (
                  <button type="button" className={base} onMouseMove={() => setActive(i)} onClick={() => choose(r)}>
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#f2f2f2] text-mute"><Hash size={16} /></span>
                    <span className="min-w-0 flex-1"><span className="block text-[14px] font-medium text-ink">{r.tag} <span className="font-normal text-faint">{r.n}</span></span></span>
                    {on && <ArrowRight size={15} className="text-faint" />}
                  </button>
                )}
                {r.kind === "folder" && (
                  <button type="button" className={base} onMouseMove={() => setActive(i)} onClick={() => choose(r)}>
                    <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-lg bg-[#f2f2f2] text-mute">{r.folder.covers?.[0] ? <img src={r.folder.covers[0]} alt="" className="h-full w-full object-cover" /> : <FolderIcon size={16} />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-medium text-ink">{r.folder.name} <span className="font-normal text-faint">{r.folder.count}</span></span>
                      <span className="block truncate text-[12px] text-mute">{r.folder.description}</span>
                    </span>
                    {on && <ArrowRight size={15} className="text-faint" />}
                  </button>
                )}
                {r.kind === "author" && (
                  <button type="button" className={base} onMouseMove={() => setActive(i)} onClick={() => choose(r)}>
                    {r.avatar ? <img src={r.avatar} alt="" className="h-9 w-9 shrink-0 rounded-full" /> : <span className="grid h-9 w-9 place-items-center rounded-full bg-line"><AtSign size={15} /></span>}
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-medium text-ink">{r.name}</span>
                      <span className="block text-[12px] text-mute">@{r.handle} · {r.n} saved</span>
                    </span>
                    {on && <ArrowRight size={15} className="text-faint" />}
                  </button>
                )}
                {r.kind === "item" && (() => {
                  const it = r.item;
                  const m = it.media[0] || it.quote?.media?.[0];
                  const thumb = m?.src || it.card?.image || it.article?.cover;
                  const text = empty ? plain(it.segments) || it.card?.title || "" : snippetFor(it, res.words);
                  return (
                    <button type="button" className={cn(base, "items-start")} onMouseMove={() => setActive(i)} onClick={() => choose(r)}>
                      {it.author.avatar ? <img src={it.author.avatar} alt="" className="mt-0.5 h-8 w-8 shrink-0 rounded-full" /> : <span className="mt-0.5 h-8 w-8 shrink-0 rounded-full bg-line" />}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-[13px]">
                          <span className="truncate font-semibold text-ink">{it.author.name}</span>
                          <span className="truncate text-faint">@{it.author.handle}</span>
                          {it.createdAt && <span className="shrink-0 text-faint">· {relative(it.createdAt)}</span>}
                        </span>
                        <span className="mt-0.5 line-clamp-2 block text-[13px] leading-snug text-ink-2"><Highlight text={empty ? text.slice(0, 150) : text} words={r.words ? res.words : []} /></span>
                        <span className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-faint">
                          {fmap[it.folder]?.name}
                        </span>
                      </span>
                      {thumb && (
                        <span className="relative mt-0.5 h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-canvas">
                          <img src={thumb} alt="" className="h-full w-full object-cover" />
                          {m && m.type !== "photo" && <span className="absolute inset-0 grid place-items-center"><span className="grid h-6 w-6 place-items-center rounded-full bg-black/55 text-white"><Play size={11} fill="currentColor" /></span></span>}
                        </span>
                      )}
                    </button>
                  );
                })()}
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-3 border-t border-line px-4 py-2 text-[11px] text-faint">
          <span><kbd className="rounded border border-line bg-canvas px-1 font-sans">↑</kbd> <kbd className="rounded border border-line bg-canvas px-1 font-sans">↓</kbd> move</span>
          <span><kbd className="rounded border border-line bg-canvas px-1 font-sans">↵</kbd> open</span>
          <span className="ml-auto inline-flex items-center gap-1.5">{!empty && res.loading && <><Loader2 size={11} className="animate-spin" /> searching by meaning</>}{!empty && !res.loading && `${res.results.length} posts`}</span>
        </div>
      </div>
    </div>
  );
}
