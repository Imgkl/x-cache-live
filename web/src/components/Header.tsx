/** update 5: the one header every page shares (Library included).
 *  Row 1 (sticky): logo · centred search · Refresh + menu. Row 2: the page tabs, centred on the viewport. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Command, Search } from "lucide-react";
import { cn } from "../lib/utils";
import type { Live } from "../hooks/useLive";
import { Logo } from "./Logo";
import { PAGES, ProgressLine, SyncControls, useHashPage } from "./Sync";
import { CommandPalette } from "./CommandPalette";

function useScrolled(px = 4) {
  const [s, setS] = useState(false);
  useEffect(() => {
    const f = () => setS(window.scrollY > px);
    f(); window.addEventListener("scroll", f, { passive: true });
    return () => window.removeEventListener("scroll", f);
  }, [px]);
  return s;
}

export function SearchPill({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} data-testid="header-search"
      className="hidden h-11 w-full items-center gap-3 rounded-full bg-[#f3f3f3] px-4 text-left text-[14.5px] text-faint transition hover:bg-[#ececec] sm:flex">
      <Search size={17} strokeWidth={2.2} className="text-mute" />
      <span className="flex-1 truncate">Search tweets, people, folders</span>
      <kbd className="inline-flex h-6 items-center gap-0.5 rounded-md bg-white px-1.5 font-sans text-[11.5px] font-medium text-mute shadow-[0_0_0_1px_rgba(0,0,0,.06)]"><Command size={11} />K</kbd>
    </button>
  );
}

export function AppHeader({ live, onSearch, onHome, extra, below, lined }: {
  live?: Live; onSearch?: () => void; onHome?: (e: React.MouseEvent) => void; extra?: ReactNode; below?: ReactNode; lined?: boolean;
}) {
  const scrolled = useScrolled();
  const [palette, setPalette] = useState(false);
  const search = onSearch ?? (() => setPalette(true));
  // pages other than Library get the same ⌘K search; picking a post opens it on Library
  useEffect(() => {
    if (onSearch) return;
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" || el?.isContentEditable) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((v) => !v); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onSearch]);
  return (
    <>
      <header data-testid="app-header" style={{ viewTransitionName: "header" }} className={cn("sticky top-0 z-40 bg-white/[.92] backdrop-blur-xl backdrop-saturate-150 transition-shadow duration-300", (lined ?? scrolled) && "shadow-[0_1px_0_#ededed]")}>
        <div className="grid h-16 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 sm:gap-6 sm:px-8 md:grid-cols-[minmax(0,1fr)_minmax(0,560px)_minmax(0,1fr)]">
          <a href="#" onClick={onHome} aria-label="X-Cache home" className="flex shrink-0 items-center gap-2.5 justify-self-start">
            <Logo height={16} className="block text-ink" />
          </a>
          <div className="min-w-0"><SearchPill onClick={search} /></div>
          <div className="flex shrink-0 items-center justify-end gap-1 justify-self-end">
            <button type="button" onClick={search} aria-label="Search" className="grid h-10 w-10 place-items-center rounded-full text-ink transition hover:bg-[#f3f3f3] sm:hidden"><Search size={18} strokeWidth={2.2} /></button>
            {live && <SyncControls live={live} />}
            {extra}
          </div>
        </div>
        {live && <ProgressLine live={live} />}
        {below}
      </header>
      {!onSearch && live?.data && (
        <CommandPalette open={palette} onClose={() => setPalette(false)} items={live.data.items} folders={live.data.folders}
          onPick={(id) => { setPalette(false); location.hash = `open=${encodeURIComponent(id)}`; }}
          onFolder={(s) => { setPalette(false); location.hash = `f=${encodeURIComponent(s)}`; }}
          onAuthor={(h) => { setPalette(false); location.hash = `a=${encodeURIComponent(h)}`; }}
          tags={live.data.tags} onTag={(t) => { setPalette(false); location.hash = `t=${encodeURIComponent(t)}`; }}
          onSearchAll={(q) => { setPalette(false); location.hash = `q=${encodeURIComponent(q)}`; }} />
      )}
    </>
  );
}

/** Where the underline was on the previous page: every page mounts its own tab row, so the bar starts there and slides. */
let lastBar: { x: number; w: number } | null = null;

/** The page tabs: one centred row under the header on every page. One underline slides to the current tab. */
export function PageTabs() {
  const page = useHashPage();
  const current = PAGES.find((x) => x.id === page);
  const on = current?.nav ? current.id : current?.parent ?? "";
  const row = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [bar, setBar] = useState<{ x: number; w: number; ready: boolean } | null>(() => (lastBar ? { ...lastBar, ready: false } : null));
  // the underline: measured from the active tab, animated with a transform (it slides, it doesn't jump)
  // until the bar has been painted once at its old position, nothing may move it (or it jumps instead of sliding)
  const armed = useRef(!lastBar);
  const measure = useCallback(() => {
    if (!armed.current) return;
    const a = inner.current?.querySelector<HTMLElement>('[aria-current="page"] [data-label]');
    if (!a || !inner.current) return;
    const base = inner.current.getBoundingClientRect().left, r = a.getBoundingClientRect();
    lastBar = { x: r.left - base, w: r.width };
    setBar((b) => ({ ...lastBar!, ready: !!b }));
  }, []);
  // first paint at the old position, then move: two frames so the browser has a "from" to transition out of
  useLayoutEffect(() => {
    if (!armed.current) { let r2 = 0; const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => { armed.current = true; measure(); }); }); return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2); }; }
    measure();
    // every page change mounts a new tab row, so this runs once per page: the old row must not chase the new page
  }, [measure]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const ro = new ResizeObserver(measure);
    if (inner.current) ro.observe(inner.current);
    void document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [measure]);
  // on narrow screens the row scrolls; keep the current tab in view
  useEffect(() => {
    const r = row.current, a = r?.querySelector<HTMLElement>('[aria-current="page"]');
    if (r && a && r.scrollWidth > r.clientWidth) r.scrollTo({ left: Math.max(0, a.offsetLeft - (r.clientWidth - a.offsetWidth) / 2), behavior: "smooth" });
  }, [on]);
  return (
    <nav aria-label="Pages" data-testid="page-tabs" className="px-2 sm:px-8" style={{ viewTransitionName: "tabs" }}>
      <div ref={row} className="no-scrollbar flex overflow-x-auto">
        <div ref={inner} className="relative mx-auto flex w-max items-center sm:gap-1.5">
          {PAGES.filter((x) => x.nav).map((x) => {
            const active = on === x.id;
            return (
              <a key={x.id} href={`#${x.id}`} aria-current={active ? "page" : undefined}
                className={cn("relative inline-flex h-11 items-center gap-1.5 whitespace-nowrap px-2.5 text-[14px] sm:px-3 font-medium tracking-[-0.01em] transition-colors duration-200", active ? "text-ink" : "text-mute hover:text-ink")}>
                <span data-label><span className="sm:hidden">{x.mobile}</span><span className="hidden sm:inline">{x.tab}</span></span>
              </a>
            );
          })}
          {bar && <span aria-hidden className="pointer-events-none absolute bottom-1 left-0 h-[2px] rounded-full bg-ink"
            style={{ width: bar.w, transform: `translateX(${bar.x}px)`, transition: bar.ready ? "transform 380ms cubic-bezier(.2,.8,.2,1), width 380ms cubic-bezier(.2,.8,.2,1)" : "none" }} />}
        </div>
      </div>
    </nav>
  );
}
