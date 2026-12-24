import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import type { Folder } from "../types";
import { cn } from "../lib/utils";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";

export type BandFolder = { slug: string; name: string; count: number; covers: string[] };

function useRail() {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ start: true, end: false });
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setEdge({ start: el.scrollLeft < 4, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4 });
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => { el.removeEventListener("scroll", update); ro.disconnect(); };
  }, [update]);
  const by = (dir: number) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: "smooth" });
  };
  const mask = edge.start && edge.end ? "" : edge.start ? "rail-mask-end" : edge.end ? "rail-mask-start" : "rail-mask-both";
  return { ref, edge, by, mask };
}

function Arrow({ dir, onClick, hidden }: { dir: -1 | 1; onClick: () => void; hidden: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-label={dir < 0 ? "Scroll left" : "Scroll right"} tabIndex={-1}
      className={cn(
        "absolute z-10 hidden h-10 w-10 place-items-center rounded-full bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,.08),0_6px_18px_-4px_rgba(0,0,0,.18)] transition duration-200 hover:scale-105 md:grid",
        dir < 0 ? "-left-3" : "-right-3",
        hidden && "pointer-events-none opacity-0",
      )}
      style={{ top: "calc(50% - 32px)" }}>
      {dir < 0 ? <ChevronLeft size={18} strokeWidth={2.2} /> : <ChevronRight size={18} strokeWidth={2.2} />}
    </button>
  );
}

/** Collage cover: one hero image + two stacked (Land-book tile × Cosmos strip). */
function Cover({ covers, className }: { covers: string[]; className?: string }) {
  const [a, b, c] = covers;
  return (
    <div className={cn("grid h-full w-full grid-cols-[1.55fr_1fr] grid-rows-2 gap-[3px] bg-white", className)}>
      <CoverImg src={a} className="row-span-2" />
      <CoverImg src={b || a} />
      <CoverImg src={c || b || a} />
    </div>
  );
}

function CoverImg({ src, className }: { src?: string; className?: string }) {
  return (
    <div className={cn("overflow-hidden bg-[#f2f2f2]", className)}>
      {src && <img key={src} src={src} alt="" loading="lazy" decoding="async" draggable={false}
        className="img-fade h-full w-full object-cover transition-transform duration-[900ms] ease-[cubic-bezier(.2,.75,.2,1)] group-hover:scale-[1.04]"
        onLoad={(e) => e.currentTarget.classList.add("loaded")} />}
    </div>
  );
}

export function FolderBand({
  folders, selected, total, onPick, onToggle, onAll,
}: {
  folders: BandFolder[]; selected: string[]; total: { count: number; covers: string[] };
  onPick: (slug: string) => void; onToggle: (slug: string) => void; onAll: () => void;
}) {
  const rail = useRail();
  const first = useRef(true);
  const multi = selected.length > 1;

  // keep the active tile in view when it changes from elsewhere (palette, URL); only scrolls the rail
  useEffect(() => {
    const rail_ = rail.ref.current;
    const el = rail_?.querySelector<HTMLElement>(`[data-slug="${selected[0] || "__all"}"]`);
    if (!rail_ || !el) return;
    const l = el.offsetLeft, r = l + el.offsetWidth;
    if (l < rail_.scrollLeft + 40 || r > rail_.scrollLeft + rail_.clientWidth - 40)
      rail_.scrollTo({ left: Math.max(0, l - rail_.clientWidth / 2 + el.offsetWidth / 2), behavior: first.current ? "auto" : "smooth" });
    first.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected.join(",")]);

  const click = (slug: string) => (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) onToggle(slug); else onPick(slug);
  };

  return (
    <div className="relative">
      <Arrow dir={-1} onClick={() => rail.by(-1)} hidden={rail.edge.start} />
      <div ref={rail.ref} className={cn("no-scrollbar relative -mx-2 flex snap-x snap-proximity scroll-px-2 gap-3 overflow-x-auto px-2 pb-1 pt-2 sm:gap-4", rail.mask)}>
        <Tile slug="__all" name="All" count={total.count} covers={total.covers} active={!selected.length} onClick={onAll} />
        {folders.map((f) => (
          <Tile key={f.slug} slug={f.slug} name={f.name} count={f.count} covers={f.covers}
            active={selected.includes(f.slug)} multi={multi}
            onClick={click(f.slug)} onCheck={() => onToggle(f.slug)} />
        ))}
      </div>
      <Arrow dir={1} onClick={() => rail.by(1)} hidden={rail.edge.end} />
    </div>
  );
}

function Tile({
  slug, name, count, covers, active, multi, onClick, onCheck,
}: {
  slug: string; name: string; count: number; covers: string[]; active: boolean; multi?: boolean;
  onClick: (e: MouseEvent) => void; onCheck?: () => void;
}) {
  // the count pops when it changes (a post moved in or out), not on first render
  const seen = useRef(count);
  useEffect(() => { const t = setTimeout(() => { seen.current = count; }, 700); return () => clearTimeout(t); }, [count]);
  return (
    <div data-slug={slug} className="group relative w-[148px] shrink-0 snap-start sm:w-[184px]">
      <button type="button" onClick={onClick} aria-pressed={active}
        title={onCheck ? `${name}. ⌘/Shift-click to combine folders` : name}
        className="block w-full text-left outline-none">
        <div data-cover className={cn(
          "relative h-[96px] overflow-hidden rounded-2xl transition duration-300 sm:h-[118px]",
          active ? "outline-2 outline-offset-[3px] outline-ink" : "group-hover:opacity-[.92]",
          count === 0 && !active && "opacity-40",
        )}>
          <Cover covers={covers} />
        </div>
        <div className="mt-2.5 flex items-baseline gap-1.5 px-0.5">
          <span className={cn("truncate text-[13.5px] leading-tight tracking-[-0.01em] text-ink", active ? "font-semibold" : "font-medium")}>{name}</span>
          <span key={count} className={cn("shrink-0 text-[12px] tabular-nums text-faint", seen.current !== count && "count-pop")}>{count}</span>
        </div>
      </button>
      {onCheck && (
        <button type="button" onClick={onCheck} aria-label={active ? `Remove ${name}` : `Add ${name} to selection`} title={active ? "Remove from selection" : "Add to selection"}
          className={cn(
            "absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full transition duration-200",
            active && multi ? "bg-ink text-white opacity-100" : active ? "bg-white text-ink opacity-0 shadow group-hover:opacity-100" : "bg-white/95 text-transparent opacity-0 shadow ring-1 ring-black/5 hover:text-ink group-hover:opacity-100",
          )}>
          <Check size={13} strokeWidth={3} />
        </button>
      )}
    </div>
  );
}

/** Compact sticky version: thumb + name chips. */
export function FolderChips({
  folders, selected, total, onPick, onToggle, onAll,
}: {
  folders: BandFolder[]; selected: string[]; total: { count: number; covers: string[] };
  onPick: (slug: string) => void; onToggle: (slug: string) => void; onAll: () => void;
}) {
  const rail = useRail();
  useEffect(() => {
    const r = rail.ref.current;
    const el = r?.querySelector<HTMLElement>(`[data-slug="${selected[0] || "__all"}"]`);
    if (r && el) r.scrollLeft = Math.max(0, el.offsetLeft - r.clientWidth / 2 + el.offsetWidth / 2);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const chip = (slug: string, name: string, cover: string | undefined, active: boolean, onClick: (e: MouseEvent) => void) => (
    <button key={slug} data-slug={slug} type="button" onClick={onClick} aria-pressed={active}
      className={cn(
        "inline-flex h-9 shrink-0 items-center gap-2 rounded-full pl-1 pr-3.5 text-[13px] font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink/40",
        active ? "bg-ink text-white" : "bg-[#f3f3f3] text-ink hover:bg-[#e9e9e9]",
      )}>
      <span className="h-7 w-7 overflow-hidden rounded-full bg-[#e6e6e6]">
        {cover && <img src={cover} alt="" className="h-full w-full object-cover" />}
      </span>
      {name}
    </button>
  );
  return (
    <div className="relative min-w-0 flex-1">
      <div ref={rail.ref} className={cn("no-scrollbar relative -mx-1.5 -my-1 flex gap-2 overflow-x-auto px-1.5 py-1", rail.mask)}>
        {chip("__all", "All", total.covers[0], !selected.length, onAll)}
        {folders.map((f) => chip(f.slug, f.name, f.covers[0], selected.includes(f.slug),
          (e) => (e.metaKey || e.ctrlKey || e.shiftKey ? onToggle(f.slug) : onPick(f.slug))))}
      </div>
    </div>
  );
}

export function toBand(f: Folder, count: number): BandFolder {
  return { slug: f.slug, name: f.name, count, covers: f.covers || [] };
}
