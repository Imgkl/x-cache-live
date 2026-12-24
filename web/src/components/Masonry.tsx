import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

type Props<T> = {
  items: T[];
  getKey: (item: T) => string;
  render: (item: T, index: number) => ReactNode;
  estimate: (item: T, colWidth: number) => number;
  minColWidth: number;
  maxCols?: number;
  gap: number;
  rowGap?: number;
  mobile?: { below: number; cols: number; gap: number; rowGap: number };
  focusKey?: string | null;
  scrollOffset?: number; // sticky header height to keep focused item clear
  /** keys that arrived live (SSE) → §13.3 enter animation with a 60 ms stagger */
  enterKeys?: string[];
};

/**
 * Pinterest-style masonry: row-major placement into the shortest column,
 * absolutely positioned with transforms so filter changes animate as a
 * smooth reflow. Heights are measured with one ResizeObserver and cached
 * per key, so returning items land exactly where they should. Off-screen
 * cards are culled once measured (keeps 600+ cards fast).
 */
export function Masonry<T>({
  items, getKey, render, estimate, minColWidth, maxCols = 6, gap: gapX, rowGap: rowGapIn, mobile, focusKey, scrollOffset = 0, enterKeys,
}: Props<T>) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const heights = useRef(new Map<string, number>());
  const [version, setVersion] = useState(0);
  const [ready, setReady] = useState(false);
  const [viewport, setViewport] = useState({ top: 0, bottom: 2000 });
  const raf = useRef(0);
  const prevKeys = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  // container width
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    setWidth(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);

  const small = !!mobile && width > 0 && width < mobile.below - 24;
  const gap = small ? mobile!.gap : gapX;
  const rowGap = small ? mobile!.rowGap : (rowGapIn ?? gapX);
  const cols = small ? mobile!.cols : Math.max(1, Math.min(maxCols, Math.floor((width + gap) / (minColWidth + gap))));
  const colW = width ? (width - gap * (cols - 1)) / cols : minColWidth;

  // item size observer
  const itemRO = useMemo(() => {
    if (typeof ResizeObserver === "undefined") return null;
    return new ResizeObserver((entries) => {
      let changed = false;
      for (const e of entries) {
        const key = (e.target as HTMLElement).dataset.key;
        if (!key) continue;
        const h = Math.round((e.target as HTMLElement).offsetHeight);
        if (h && heights.current.get(key) !== h) { heights.current.set(key, h); changed = true; }
      }
      if (changed) {
        cancelAnimationFrame(raf.current);
        raf.current = requestAnimationFrame(() => setVersion((v) => v + 1));
      }
    });
  }, []);
  useEffect(() => () => itemRO?.disconnect(), [itemRO]);

  const observe = useCallback((el: HTMLDivElement | null) => {
    if (el && itemRO) itemRO.observe(el);
  }, [itemRO]);

  // reset measurements when column width changes noticeably
  const lastColW = useRef(colW);
  if (Math.abs(lastColW.current - colW) > 1) {
    lastColW.current = colW;
  }

  const layout = useMemo(() => {
    const colH = new Array(cols).fill(0);
    const pos: { x: number; y: number; h: number; known: boolean }[] = [];
    for (const it of items) {
      const k = getKey(it);
      const known = heights.current.has(k);
      const h = heights.current.get(k) ?? estimate(it, colW);
      let c = 0;
      for (let i = 1; i < cols; i++) if (colH[i] < colH[c] - 1) c = i;
      pos.push({ x: c * (colW + gap), y: colH[c], h, known });
      colH[c] += h + rowGap;
    }
    return { pos, height: Math.max(0, ...colH) - rowGap };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, cols, colW, gap, rowGap, version]);

  // mark items new to this filter set for the enter animation
  useEffect(() => {
    const keys = new Set(items.map(getKey));
    if (prevKeys.current) {
      const f = new Set<string>();
      for (const k of keys) if (!prevKeys.current.has(k)) f.add(k);
      setFresh(f);
    }
    prevKeys.current = keys;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  // enable transitions only after the first measured paint (avoids load jiggle)
  useEffect(() => {
    if (ready || !width) return;
    const id = setTimeout(() => setReady(true), 450);
    return () => clearTimeout(id);
  }, [width, ready]);

  // viewport tracking for culling
  useEffect(() => {
    const on = () => {
      const el = box.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      setViewport({ top: window.scrollY - top - 1200, bottom: window.scrollY - top + window.innerHeight + 1600 });
    };
    on();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => { window.removeEventListener("scroll", on); window.removeEventListener("resize", on); };
  }, [layout.height]);

  // keep keyboard focus in view
  useEffect(() => {
    if (!focusKey) return;
    const i = items.findIndex((it) => getKey(it) === focusKey);
    const p = layout.pos[i];
    const el = box.current;
    if (!p || !el) return;
    const top = el.getBoundingClientRect().top + window.scrollY + p.y;
    const viewTop = window.scrollY + scrollOffset + 12;
    const viewBottom = window.scrollY + window.innerHeight - 24;
    if (top < viewTop) window.scrollTo({ top: top - scrollOffset - 16, behavior: "smooth" });
    else if (top + p.h > viewBottom) window.scrollTo({ top: Math.min(top - scrollOffset - 16, top + p.h - window.innerHeight + 40), behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);

  return (
    <div ref={box} className="relative w-full" style={{ height: layout.height }}>
      {width > 0 && items.map((it, i) => {
        const k = getKey(it);
        const p = layout.pos[i];
        const visible = !p.known || (p.y + p.h > viewport.top && p.y < viewport.bottom) || k === focusKey;
        if (!visible) return null;
        return (
          <div
            key={k}
            data-key={k}
            ref={observe}
            className="masonry-item absolute left-0 top-0"
            style={{
              width: colW,
              transform: `translate3d(${p.x}px, ${p.y}px, 0)`,
              transition: ready ? "transform 420ms cubic-bezier(.2,.75,.2,1), width 420ms cubic-bezier(.2,.75,.2,1)" : "none",
              opacity: ready || p.known ? 1 : 0,
            }}
          >
            {(() => {
              const live = enterKeys && fresh.has(k) ? enterKeys.indexOf(k) : -1;
              if (live >= 0) {
                const batch = enterKeys!.filter((x) => fresh.has(x));
                const n = batch.length - 1 - batch.indexOf(k);
                return <div className="card-enter" style={{ animationDelay: `${Math.min(n, 12) * 60}ms` }}>{render(it, i)}</div>;
              }
              return <div className={fresh.has(k) ? "pop-in" : undefined}>{render(it, i)}</div>;
            })()}
          </div>
        );
      })}
    </div>
  );
}
