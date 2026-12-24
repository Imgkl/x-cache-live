import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Filters, Sort } from "../hooks/useHashState";
import { KINDS, cn } from "../lib/utils";
import { Avatar } from "./Pin";
import { ArrowDownUp, Check, ChevronDown, LayoutGrid, Plus, Search, SlidersHorizontal, X } from "lucide-react";

export function Chip({ active, onClick, children, count }: { active: boolean; onClick: () => void; children: ReactNode; count?: number }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={cn(
        "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full text-[13.5px] font-medium tracking-[-0.005em] transition duration-150",
        active ? "bg-ink pl-3.5 pr-2.5 text-white" : "bg-[#f3f3f3] pl-3 pr-3.5 text-ink hover:bg-[#e9e9e9]",
        !active && count === 0 && "text-faint",
      )}>
      {!active && <Plus size={14} strokeWidth={2.4} className="-mr-0.5 text-ink/70" />}
      {children}
      {count != null && <span className={cn("tabular-nums", active ? "text-white/60" : "text-faint")}>{count}</span>}
      {active && <X size={14} strokeWidth={2.4} className="ml-0.5 text-white/80" />}
    </button>
  );
}

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", down); window.removeEventListener("keydown", key, true); };
  }, [open]);
  return { open, setOpen, ref };
}

export const SORT_LABEL: Record<Sort, string> = { saved: "Recently saved", newest: "Newest posts", oldest: "Oldest posts", liked: "Most liked" };

export function RefineRow({
  kindCounts, topTags, tagCounts, filters, onToggle, onSet, onClear, authors, years, refineCount, toSortCount = 0, onToSort, unsureCount = 0,
}: {
  toSortCount?: number; onToSort?: () => void;
  unsureCount?: number;
  kindCounts: Record<string, number>;
  topTags: string[];
  tagCounts: Record<string, number>;
  filters: Filters;
  onToggle: (key: "kinds" | "tags" | "authors" | "years", v: string) => void;
  onSet: (p: Partial<Filters>) => void;
  onClear: () => void;
  authors: { handle: string; name: string; avatar: string | null; square?: boolean; n: number }[];
  years: { y: string; n: number }[];
  refineCount: number;
}) {
  // active tags lead the row (always visible), then the top tags by count in this view
  const tags = useMemo(() => [...filters.tags, ...topTags.filter((t) => !filters.tags.includes(t))], [filters.tags, topTags]);
  const extra = filters.authors.length + filters.years.length;
  return (
    <div className="flex items-center gap-3">
      {toSortCount > 0 && onToSort && (
        <button type="button" onClick={onToSort} title="Posts the classifier wasn’t sure about"
          className="inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-white pl-3 pr-3.5 text-[13.5px] font-medium text-ink ring-1 ring-inset ring-[#dcdcdc] transition hover:bg-[#f7f7f7]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#16B364]" />To sort<span className="tabular-nums text-faint">· {toSortCount}</span>
        </button>
      )}
      {unsureCount > 0 && (
        <button type="button" onClick={() => onSet({ unsure: !filters.unsure })} aria-pressed={!!filters.unsure} title="Best guesses, not confirmed"
          className={cn("inline-flex h-9 shrink-0 items-center gap-2 rounded-full pl-3 pr-3.5 text-[13.5px] font-medium transition", filters.unsure ? "bg-ink text-white" : "bg-white text-ink ring-1 ring-inset ring-[#dcdcdc] hover:bg-[#f7f7f7]")}>
          <span className={cn("h-1.5 w-1.5 rounded-full", filters.unsure ? "bg-[#f5a524]" : "bg-[#f5a524]")} />Unsure<span className={cn("tabular-nums", filters.unsure ? "text-white/60" : "text-faint")}>· {unsureCount}</span>
        </button>
      )}
      <div className="no-scrollbar rail-mask-end -my-1 flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-1 pr-10">
        {KINDS.map((k) => (
          <Chip key={k.id} active={filters.kinds.includes(k.id)} count={kindCounts[k.id] || 0} onClick={() => onToggle("kinds", k.id)}>{k.label}</Chip>
        ))}
        <span className="mx-1 h-5 w-px shrink-0 bg-[#e6e6e6]" />
        {tags.map((t) => (
          <Chip key={t} active={filters.tags.includes(t)} onClick={() => onToggle("tags", t)} count={tagCounts[t] || 0}>{t}</Chip>
        ))}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {refineCount > 0 && (
          <button type="button" onClick={onClear} className="hidden h-9 items-center rounded-full px-3 text-[13.5px] font-medium text-mute transition hover:bg-[#f3f3f3] hover:text-ink sm:inline-flex">Clear</button>
        )}
        <FiltersPopover filters={filters} onToggle={onToggle} onSet={onSet} authors={authors} years={years} extra={extra} />
        <SortMenu sort={filters.sort} onSort={(sort) => onSet({ sort })} />
      </div>
    </div>
  );
}

function FiltersPopover({
  filters, onToggle, onSet, authors, years, extra,
}: {
  filters: Filters; onToggle: (key: "authors" | "years", v: string) => void; onSet: (p: Partial<Filters>) => void;
  authors: { handle: string; name: string; avatar: string | null; square?: boolean; n: number }[];
  years: { y: string; n: number }[]; extra: number;
}) {
  const { open, setOpen, ref } = usePopover();
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const s = q.trim().toLowerCase().replace(/^@/, "");
    const base = s ? authors.filter((a) => (a.handle + " " + a.name).toLowerCase().includes(s)) : authors;
    const sel = authors.filter((a) => filters.authors.includes(a.handle) && !base.slice(0, 40).includes(a));
    return [...sel, ...base.slice(0, 40)];
  }, [authors, q, filters.authors]);

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
        className={cn("inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-[13.5px] font-medium transition",
          open || extra ? "bg-ink text-white" : "bg-[#f3f3f3] text-ink hover:bg-[#e9e9e9]")}>
        <SlidersHorizontal size={15} strokeWidth={2.2} />
        <span className="hidden sm:inline">Filters</span>
        {extra > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-white px-1 text-[11px] font-semibold text-ink">{extra}</span>}
      </button>
      {open && (
        <div className="pop-menu absolute right-0 top-11 z-50 w-[340px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl bg-white shadow-[0_0_0_1px_rgba(0,0,0,.06),0_24px_60px_-16px_rgba(0,0,0,.25)]">
          <div className="max-h-[70vh] overflow-y-auto p-4">
            <Section title="View">
              <div className="grid grid-cols-2 gap-1 rounded-full bg-[#f3f3f3] p-1">
                {(["pins", "images"] as const).map((m) => (
                  <button key={m} type="button" onClick={() => onSet({ mode: m })}
                    className={cn("inline-flex h-8 items-center justify-center gap-1.5 rounded-full text-[13px] font-medium transition",
                      filters.mode === m ? "bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-mute hover:text-ink")}>
                    {m === "pins" ? "Pins" : <><LayoutGrid size={13} /> Images only</>}
                  </button>
                ))}
              </div>
            </Section>
            <Section title="Year">
              <div className="flex flex-wrap gap-1.5">
                {years.map(({ y, n }) => (
                  <button key={y} type="button" onClick={() => onToggle("years", y)}
                    className={cn("inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition",
                      filters.years.includes(y) ? "bg-ink text-white" : "bg-[#f3f3f3] text-ink hover:bg-[#e9e9e9]")}>
                    {y}<span className={filters.years.includes(y) ? "text-white/60" : "text-faint"}>{n}</span>
                  </button>
                ))}
              </div>
            </Section>
            <Section title="People" last>
              <label className="mb-2 flex h-9 items-center gap-2 rounded-full bg-[#f3f3f3] px-3 text-[13px]">
                <Search size={14} className="text-faint" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a person" className="no-ring w-full bg-transparent outline-none placeholder:text-faint" />
              </label>
              <ul className="-mx-1.5">
                {list.map((a) => {
                  const on = filters.authors.includes(a.handle);
                  return (
                    <li key={a.handle}>
                      <button type="button" onClick={() => onToggle("authors", a.handle)}
                        className="flex w-full items-center gap-2.5 rounded-xl px-1.5 py-1.5 text-left transition hover:bg-[#f5f5f5]">
                        <Avatar src={a.avatar} name={a.name} square={a.square} size={28} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold leading-tight text-ink">{a.name}</span>
                          <span className="block truncate text-[12px] leading-tight text-faint">@{a.handle} · {a.n}</span>
                        </span>
                        <span className={cn("grid h-5 w-5 place-items-center rounded-full transition", on ? "bg-ink text-white" : "ring-1 ring-inset ring-[#dcdcdc]")}>
                          {on && <Check size={12} strokeWidth={3} />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Section>
          </div>
        </div>
      )}
    </div>
  );
}

function Section({ title, children, last }: { title: string; children: ReactNode; last?: boolean }) {
  return (
    <div className={cn(!last && "mb-5")}>
      <div className="mb-2 text-[12px] font-semibold text-mute">{title}</div>
      {children}
    </div>
  );
}

function SortMenu({ sort, onSort }: { sort: Sort; onSort: (s: Sort) => void }) {
  const { open, setOpen, ref } = usePopover();
  return (
    <div ref={ref} className="relative hidden sm:block">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
        className="inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-medium text-ink ring-1 ring-inset ring-[#e6e6e6] transition hover:bg-[#f7f7f7]">
        <ArrowDownUp size={14} strokeWidth={2.2} className="text-mute" /> {SORT_LABEL[sort]} <ChevronDown size={14} className="text-mute" />
      </button>
      {open && (
        <div className="pop-menu absolute right-0 top-11 z-50 w-48 rounded-2xl bg-white p-1.5 shadow-[0_0_0_1px_rgba(0,0,0,.06),0_24px_60px_-16px_rgba(0,0,0,.25)]">
          {(Object.keys(SORT_LABEL) as Sort[]).map((s) => (
            <button key={s} type="button" onClick={() => { onSort(s); setOpen(false); }}
              className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13.5px] font-medium text-ink hover:bg-[#f5f5f5]">
              {SORT_LABEL[s]} {s === sort && <Check size={14} strokeWidth={2.6} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
