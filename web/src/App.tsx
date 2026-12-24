import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Data, Item } from "./types";
import { useHashState } from "./hooks/useHashState";
import type { Filters } from "./hooks/useHashState";
import { Pin, ImageTile, ratioOf } from "./components/Pin";
import { FolderBand, FolderChips, toBand } from "./components/FolderBand";
import { RefineRow } from "./components/Refine";
import { DetailModal } from "./components/DetailModal";
import { CommandPalette } from "./components/CommandPalette";
import { Masonry } from "./components/Masonry";
import { Shortcuts } from "./components/Shortcuts";
import { cn, kindsOf, previewText, visualOf } from "./lib/utils";
import { Search, Shuffle, X } from "lucide-react";
import { useSearch } from "./hooks/useSearch";
import { Logo } from "./components/Logo";
import { AppHeader, PageTabs } from "./components/Header";
import type { Live } from "./hooks/useLive";
import { Banners } from "./components/Sync";
import { ImportCard } from "./components/ImportCard";
import { ToSortTray } from "./components/ToSort";
import { Toast } from "./components/ui";
import { effectiveTags, folderTagMap, matchesTags, visibleTagChips, type FolderTagMap } from "./lib/tags";

function mulberry32(a: number) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Facet = "folders" | "kinds" | "authors" | "years" | "tags";
function matches(i: Item, f: Filters, skip: Facet | undefined, tmap: FolderTagMap) {
  if (skip !== "folders" && f.folders.length && !f.folders.includes(i.folder)) return false;
  if (skip !== "kinds" && f.kinds.length && !f.kinds.some((k) => kindsOf(i).includes(k))) return false;
  if (skip !== "authors" && f.authors.length && !f.authors.includes(i.author.handle)) return false;
  if (skip !== "years" && f.years.length && !f.years.includes(i.year)) return false;
  if (skip !== "tags" && !matchesTags(i, f.tags, tmap)) return false;
  if (f.unsure && !i.unsure) return false;
  return true;
}

/** Pre-measure guess so the first paint is close; real heights are measured. */
function estimate(i: Item, w: number) {
  const v = visualOf(i);
  if (v) {
    const title = (v.kind === "link" || v.kind === "article") && (i.card?.title || i.article?.title);
    return w * ratioOf(v) + 10 + 20 + (previewText(i) ? 44 : 0) + (title ? 38 : 0);
  }
  const n = previewText(i).length;
  const perLine = w / (n <= 120 ? 10.5 : 8.2);
  return Math.max(180, 44 + Math.min(8, Math.ceil(n / perLine)) * (n <= 120 ? 23 : 21) + (i.quote ? 100 : 0)) + 32;
}

const hasImage = (i: Item) => !!visualOf(i);

export default function App({ live }: { live: Live }) {
  const data: Data | null = live.data;
  const err = live.error;
  const [tray, setTray] = useState(false);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [focus, setFocus] = useState(-1);
  const [condensed, setCondensed] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const { filters, setFilters, toggle, clear, refineCount } = useHashState();


  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setCondensed(!e.isIntersecting && e.boundingClientRect.top < 80), { rootMargin: "-64px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [data]);

  const fmap = useMemo(() => Object.fromEntries((data?.folders || []).map((f) => [f.slug, f])), [data]);
  const tmap = useMemo(() => folderTagMap(data?.folders || []), [data]);

  const facets = useMemo(() => {
    const folders: Record<string, number> = {};
    const kinds: Record<string, number> = {};
    const tags: Record<string, number> = {};
    const authors = new Map<string, { handle: string; name: string; avatar: string | null; square?: boolean; n: number }>();
    const years: Record<string, number> = {};
    let all = 0;
    for (const i of data?.items || []) {
      if (matches(i, filters, "folders", tmap)) { folders[i.folder] = (folders[i.folder] || 0) + 1; all++; }
      if (matches(i, filters, "kinds", tmap)) for (const k of kindsOf(i)) kinds[k] = (kinds[k] || 0) + 1;
      if (matches(i, filters, "tags", tmap)) for (const t of effectiveTags(i, tmap)) tags[t] = (tags[t] || 0) + 1;
      if (matches(i, filters, "years", tmap)) years[i.year] = (years[i.year] || 0) + 1;
      if (matches(i, filters, "authors", tmap)) {
        const a = authors.get(i.author.handle) || { handle: i.author.handle, name: i.author.name, avatar: i.author.avatar, square: i.author.square, n: 0 };
        a.n++; authors.set(i.author.handle, a);
      }
    }
    // tags that used to be folders lead the row (they replace a folder tile), then the most used
    const featured = (data?.featuredTags ?? []).filter((t) => tags[t] || filters.tags.includes(t));
    // folder-matching tags compete on count within the current view; the chip repeating the selected folder is hidden
    const ranked = [...featured, ...Object.entries(tags).filter(([t, n]) => n >= 2 && !featured.includes(t)).sort((a, b) => b[1] - a[1]).map(([t]) => t)];
    const topTags = visibleTagChips(ranked, filters.folders, tmap, filters.tags).slice(0, Math.max(10, featured.length + 6));
    return {
      folders, kinds, tags, all, topTags,
      authors: [...authors.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
      years: Object.entries(years).sort((a, b) => b[0].localeCompare(a[0])).map(([y, n]) => ({ y, n })),
    };
  }, [data, filters, tmap]);

  // a search on the wall: closest in meaning first (exact words boost); other filters still apply
  const search = useSearch(filters.q, data?.items ?? [], data?.folders ?? []);
  const filtered = useMemo(() => {
    if (!data) return [] as Item[];
    if (filters.q.trim()) {
      let list = search.results.map((r) => r.item).filter((i) => matches(i, filters, undefined, tmap));
      if (filters.mode === "images") list = list.filter(hasImage);
      if (filters.sort === "newest") list.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
      else if (filters.sort === "oldest") list.sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
      else if (filters.sort === "liked") list.sort((a, b) => (b.counts.likes || 0) - (a.counts.likes || 0));
      return list;
    }
    let list = data.items.filter((i) => matches(i, filters, undefined, tmap));
    if (filters.mode === "images") list = list.filter(hasImage);
    const sorted = [...list];
    if (filters.seed != null) {
      const rnd = mulberry32(filters.seed);
      for (let k = sorted.length - 1; k > 0; k--) {
        const j = Math.floor(rnd() * (k + 1));
        [sorted[k], sorted[j]] = [sorted[j], sorted[k]];
      }
      return sorted.slice(0, 30);
    }
    if (filters.sort === "newest") sorted.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
    else if (filters.sort === "oldest") sorted.sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
    else if (filters.sort === "liked") sorted.sort((a, b) => (b.counts.likes || 0) - (a.counts.likes || 0));
    else sorted.sort((a, b) => a.saved - b.saved);
    return sorted;
  }, [data, filters, tmap, search]);

  const openId = filters.open;
  const openIdx = filtered.findIndex((i) => i.id === openId);
  const openItem = openIdx >= 0 ? filtered[openIdx] : data?.items.find((i) => i.id === openId);

  const openAt = useCallback((id: string) => setFilters((f) => ({ ...f, open: id })), [setFilters]);
  const close = useCallback(() => setFilters((f) => ({ ...f, open: undefined })), [setFilters]);
  const set = useCallback((patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch, seed: "seed" in patch ? patch.seed : undefined })), [setFilters]);
  const shuffle = useCallback(() => setFilters((f) => ({ ...f, seed: (Math.random() * 1e9) | 0, open: undefined })), [setFilters]);

  const pickFolder = useCallback((slug: string) => setFilters((f) => ({
    ...f, folders: f.folders.length === 1 && f.folders[0] === slug ? [] : [slug], tags: [], seed: undefined,
  })), [setFilters]);
  const toggleFolder = useCallback((slug: string) => setFilters((f) => {
    const s = new Set(f.folders); if (s.has(slug)) s.delete(slug); else s.add(slug);
    return { ...f, folders: [...s], seed: undefined };
  }), [setFilters]);
  const allFolders = useCallback(() => setFilters((f) => ({ ...f, folders: [], seed: undefined })), [setFilters]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" || el?.isContentEditable) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((v) => !v); return; }
      if (palette || filters.open) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") { e.preventDefault(); setPalette(true); return; }
      if (e.key === "?") { setHelp((v) => !v); return; }
      if (e.key === "Escape") { if (help) setHelp(false); else setFocus(-1); return; }
      if (e.key === "j") { e.preventDefault(); setFocus((i) => Math.min(filtered.length - 1, i + 1)); }
      if (e.key === "k") { e.preventDefault(); setFocus((i) => Math.max(0, i - 1)); }
      if (e.key === "Enter" && filtered[focus]) openAt(filtered[focus].id);
      if (e.key === "o" && filtered[Math.max(0, focus)]) window.open(filtered[Math.max(0, focus)].url, "_blank", "noopener");
      if (e.key === "s") shuffle();
      if (e.key === "i") set({ mode: filters.mode === "images" ? "pins" : "images" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtered, focus, filters.open, filters.mode, openAt, palette, help, set, shuffle]);

  useEffect(() => { if (openIdx >= 0) setFocus((f) => (f === -1 ? f : openIdx)); }, [openIdx]);
  // the Unsure chip disappears with the last Unsure post: take its filter with it, or the wall stays empty
  const unsureLeft = data ? data.items.some((i) => i.unsure) : true;
  useEffect(() => { if (filters.unsure && !unsureLeft && !filters.open) setFilters((f) => ({ ...f, unsure: undefined })); }, [filters.unsure, filters.open, unsureLeft, setFilters]);
  useEffect(() => { setFocus(-1); }, [filters.folders, filters.kinds, filters.authors, filters.years, filters.tags, filters.seed, filters.mode, filters.sort]);

  // when the folder selection changes while scrolled down, bring the wall's top into view
  const wallTop = useRef<HTMLDivElement>(null);
  const firstFolders = useRef(true);
  useEffect(() => {
    if (firstFolders.current) { firstFolders.current = false; return; }
    const el = wallTop.current;
    if (!el) return;
    const y = el.getBoundingClientRect().top + window.scrollY - 130;
    if (window.scrollY > y) window.scrollTo({ top: y, behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.folders.join(",")]);

  if (err) {
    return (
      <div className="grid min-h-screen place-items-center p-8 text-center text-mute">
        <div>
          <div className="text-[16px] font-medium text-ink">Couldn’t load your saves</div>
          <code className="mt-2 block text-xs">{err}</code>
        </div>
      </div>
    );
  }
  if (!data) return <Skeleton />;

  const images = filters.mode === "images";
  const focusKey = focus >= 0 ? filtered[focus]?.id : null;
  // empty folders are hidden (e.g. emptied by a taxonomy change) unless selected; a filter that empties one only dims it
  const band = data.folders.filter((f) => f.count > 0 || filters.folders.includes(f.slug)).map((f) => toBand(f, facets.folders[f.slug] || 0));
  const total = { count: facets.all, covers: data.allCovers || [] };
  const sel = filters.folders.map((s) => fmap[s]).filter(Boolean);
  const scopeCount = sel.length ? sel.reduce((n, f) => n + (facets.folders[f.slug] || 0), 0) : facets.all;
  // a tag filter on its own reads as a topic: the matching folder plus related posts filed elsewhere
  const tagOnly = sel.length === 0 && filters.tags.length > 0;
  const spanned = tagOnly ? new Set(filtered.map((i) => i.folder)).size : 0;
  const tagFolder = tagOnly ? data.folders.find((f) => f.tag && filters.tags.includes(f.tag)) : undefined;
  const q = filters.q.trim();
  const title = q ? `“${q}”` : tagOnly ? filters.tags.join(" + ") : sel.length === 0 ? "Everything" : sel.map((f) => f.name).join(" + ");
  const sub = q
    ? `${search.loading ? "Searching by meaning…" : search.semantic ? "Closest in meaning first" : "Word matches (meaning search unavailable)"}${sel.length ? ` · in ${sel.map((f) => f.name).join(" + ")}` : ""}`
    : tagOnly
    ? `${tagFolder ? `Everything in ${tagFolder.name}, plus related posts` : "Tagged posts"} from ${spanned} folder${spanned === 1 ? "" : "s"}`
    : (sel.length === 1 ? sel[0].description : sel.length > 1 ? `${sel.length} folders combined` : `All your saves from X, sorted into ${data.folders.length} folders`) + (filters.tags.length ? ` · tagged ${filters.tags.join(", ")}` : "");

  return (
    <div className="min-h-screen bg-white pb-24">
      <AppHeader live={live} lined={condensed} onSearch={() => setPalette(true)}
        onHome={(e) => { e.preventDefault(); setFilters((f) => ({ ...f, folders: [], kinds: [], tags: [], authors: [], years: [], seed: undefined })); window.scrollTo({ top: 0, behavior: "smooth" }); }}
        extra={<>
          <button type="button" onClick={shuffle} title="Shuffle (s)"
            className="inline-flex h-10 items-center gap-2 rounded-full px-3 text-[13.5px] font-medium text-ink transition hover:bg-[#f3f3f3]">
            <Shuffle size={17} strokeWidth={2.2} /><span className="hidden lg:inline">Shuffle</span>
          </button>
          <button type="button" onClick={() => setHelp(true)} title="Keyboard shortcuts (?)"
            className="hidden h-10 w-10 place-items-center rounded-full text-[15px] font-semibold text-mute transition hover:bg-[#f3f3f3] hover:text-ink md:grid">?</button>
        </>}
        below={
          <div className={cn("grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(.2,.75,.2,1)]", condensed ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
            <div className="overflow-hidden">
              <div className="flex items-center gap-3 px-4 pb-3 sm:px-8">
                {condensed && <FolderChips folders={band} selected={filters.folders} total={total} onPick={pickFolder} onToggle={toggleFolder} onAll={allFolders} />}
              </div>
            </div>
          </div>
        } />
      <PageTabs />

      <Banners st={live.status} posts={data.items.length} />
      {live.status?.setup?.import && <div className="px-4 pb-5 pt-3 sm:px-8"><ImportCard live={live} items={data.items} /></div>}
      {data.items.length > 0 && <section className="px-4 pt-2 sm:px-8 sm:pt-3">
        <FolderBand folders={band} selected={filters.folders} total={total} onPick={pickFolder} onToggle={toggleFolder} onAll={allFolders} />
      </section>}
      <div ref={sentinel} className="h-px" />

      {data.items.length > 0 && <section className="px-4 pb-6 pt-8 sm:px-8 sm:pt-10">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div className="min-w-0">
            <h1 key={title} className="rise text-[28px] font-semibold leading-[1.05] tracking-[-0.035em] text-ink sm:text-[38px]">{title}</h1>
            <p className="mt-2 text-[14.5px] text-mute">
              {sub}
              <span className="text-faint"> · {filters.seed != null ? `${filtered.length} random picks` : refineCount ? `${filtered.length} of ${scopeCount}` : `${filtered.length} post${filtered.length === 1 ? "" : "s"}`}</span>
              {images && filters.seed == null && filtered.length < scopeCount && !refineCount ? <span className="text-faint"> · images only</span> : null}
            </p>
          </div>
          {q && (
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={() => setPalette(true)} className="inline-flex h-9 items-center gap-2 rounded-full bg-[#f3f3f3] px-4 text-[13.5px] font-medium text-ink transition hover:bg-[#e9e9e9]"><Search size={15} /> Edit search</button>
              <button type="button" onClick={() => set({ q: "" })} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13.5px] font-medium text-white transition hover:bg-black"><X size={15} /> Clear search</button>
            </div>
          )}
          {filters.seed != null && (
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={shuffle} className="inline-flex h-9 items-center gap-2 rounded-full bg-ink px-4 text-[13.5px] font-medium text-white transition hover:bg-black"><Shuffle size={15} /> Reshuffle</button>
              <button type="button" onClick={() => set({ seed: undefined })} className="inline-flex h-9 items-center rounded-full bg-[#f3f3f3] px-4 text-[13.5px] font-medium text-ink transition hover:bg-[#e9e9e9]">Back to all</button>
            </div>
          )}
        </div>
        <div className="mt-6">
          <RefineRow
            kindCounts={facets.kinds} topTags={facets.topTags} tagCounts={facets.tags}
            filters={filters} onToggle={toggle} onSet={set} onClear={() => setFilters((f) => ({ ...f, kinds: [], tags: [], authors: [], years: [], seed: undefined, unsure: undefined }))}
            authors={facets.authors} years={facets.years} refineCount={refineCount}
            toSortCount={live.status?.to_sort_count ?? data.items.filter((i) => i.folder === "to-sort").length} onToSort={() => setTray(true)}
            unsureCount={data.items.filter((i) => i.unsure).length}
          />
        </div>
      </section>}

      <main className="px-4 sm:px-8" ref={wallTop}>
        {data.items.length === 0 ? (
          live.status?.setup ? <EmptySetup running={live.status.setup.import?.status === "running"} /> :
          <div className="mx-auto max-w-md py-24 text-center" data-testid="empty-library">
            <div className="text-[18px] font-semibold tracking-[-0.02em] text-ink">No saved posts yet</div>
            <p className="mt-1.5 text-[14px] text-mute">{live.status?.keys.x_connected ? "Choose Fetch all from the menu next to Refresh to bring in your bookmarks from X (the latest 800 at most)." : "Add your keys and connect X in Settings, then bring in your bookmarks."}</p>
            {!live.status?.keys.x_connected && <a href="#settings" className="mt-5 inline-flex h-10 items-center rounded-full bg-ink px-5 text-[14px] font-medium text-white">Open Settings</a>}
          </div>
        ) : filtered.length === 0 ? (
          <div className="mx-auto max-w-md py-24 text-center">
            <div className="text-[18px] font-semibold tracking-[-0.02em] text-ink">{q ? (search.loading ? "Looking by meaning…" : `Nothing matches “${q}”`) : "Nothing matches all of these"}</div>
            <p className="mt-1.5 text-[14px] text-mute">{q ? "Try fewer or different words, or a person as @name." : "Chips of the same kind widen the results; different kinds narrow them."}</p>
            <button type="button" onClick={clear} className="mt-5 h-10 rounded-full bg-ink px-5 text-[14px] font-medium text-white">Clear filters</button>
          </div>
        ) : (
          <Masonry
            key={images ? "images" : "pins"}
            items={filtered}
            getKey={(i) => i.id}
            gap={images ? 12 : 20}
            rowGap={images ? 12 : 32}
            minColWidth={images ? 190 : 236}
            maxCols={images ? 8 : 7}
            mobile={{ below: 640, cols: 2, gap: 10, rowGap: 22 }}
            focusKey={focusKey}
            scrollOffset={130}
            enterKeys={live.arrived}
            estimate={images ? (i, w) => { const v = visualOf(i)!; return w * Math.min(1.6, Math.max(0.5, v.h / v.w)); } : estimate}
            render={(item, i) =>
              images
                ? <ImageTile item={item} selected={focus === i} onOpen={() => openAt(item.id)} />
                : <Pin item={item} folder={fmap[item.folder]} selected={focus === i} onOpen={() => openAt(item.id)} />
            }
          />
        )}
      </main>

      {openItem && (
        <DetailModal
          key={openItem.id}
          item={openItem}
          folder={fmap[openItem.folder]}
          folders={data.folders}
          live={live}
          onClose={close}
          onTag={(t) => setFilters((f) => ({ ...f, tags: [t], open: undefined, seed: undefined }))}
          onFolder={(s) => setFilters((f) => ({ ...f, folders: [s], open: undefined, seed: undefined }))}
          onAuthor={(h) => setFilters((f) => ({ ...f, authors: [h], open: undefined, seed: undefined }))}
          onPrev={openIdx > 0 ? () => openAt(filtered[openIdx - 1].id) : undefined}
          onNext={openIdx >= 0 && openIdx < filtered.length - 1 ? () => openAt(filtered[openIdx + 1].id) : undefined}
          position={openIdx >= 0 ? `${openIdx + 1} of ${filtered.length}` : undefined}
        />
      )}

      <CommandPalette
        open={palette}
        onClose={() => setPalette(false)}
        items={data.items}
        folders={data.folders}
        tags={data.tags}
        initial={filters.q}
        onPick={openAt}
        onTag={(t) => setFilters((f) => ({ ...f, tags: [t], q: "", seed: undefined, open: undefined }))}
        onSearchAll={(s) => { setFilters((f) => ({ ...f, q: s, folders: [], tags: [], seed: undefined, open: undefined })); window.scrollTo({ top: 0, behavior: "smooth" }); }}
        onFolder={(s) => setFilters((f) => ({ ...f, folders: [s], seed: undefined, open: undefined }))}
        onAuthor={(h) => setFilters((f) => ({ ...f, authors: [h], seed: undefined, open: undefined }))}
      />
      <Shortcuts open={help} onClose={() => setHelp(false)} />
      <ToSortTray open={tray} onClose={() => setTray(false)} live={live} folders={data.folders} onOpenItem={(id) => { setTray(false); openAt(id); }} />
      <Toast toast={live.toast} />
    </div>
  );
}

/** The wall before the first post of a new install. */
function EmptySetup({ running }: { running: boolean }) {
  return (
    <div className="mx-auto max-w-md py-24 text-center" data-testid="empty-library">
      <div className="text-[18px] font-semibold tracking-[-0.02em] text-ink">{running ? "The first posts are on their way" : "No saved posts yet"}</div>
      <p className="mt-1.5 text-[14px] text-mute">{running ? "Each one shows up here as soon as it’s sorted." : "Finish the setup to bring in your bookmarks from X."}</p>
      {!running && <a href="#setup" className="mt-5 inline-flex h-10 items-center rounded-full bg-ink px-5 text-[14px] font-medium text-white transition hover:bg-black">Continue setup</a>}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="px-4 sm:px-8">
      <div className="flex h-16 items-center"><Logo height={16} className="block text-ink" /></div>
      <div className="flex gap-4 overflow-hidden pt-3">{Array.from({ length: 9 }).map((_, i) => <div key={i} className="w-[184px] shrink-0"><div className="skel h-[118px]" /><div className="skel mt-3 h-3 w-24" /></div>)}</div>
      <div className="skel mt-10 h-9 w-64" />
      <div className="mt-6 flex gap-2">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="skel h-9 !rounded-full" style={{ width: 80 + ((i * 37) % 50) }} />)}</div>
    </div>
  );
}
