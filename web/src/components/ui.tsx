/** Small shared pieces for the live screens, in v3's language: 13–14 px Geist, hairlines, black primary. */
import { createPortal } from "react-dom";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "../lib/utils";
import { TopNav } from "./Sync";
import type { Live } from "../hooks/useLive";

export function Btn({ kind = "secondary", size = "md", className, children, reason, reasonInline = true, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "primary" | "secondary" | "ghost" | "danger" | "outline"; size?: "sm" | "md" | "lg"; reason?: string | null; reasonInline?: boolean }) {
  const why = p.disabled && reason ? reason : null;
  const b = (
    <button type="button" {...p} title={why ?? p.title} aria-describedby={why ? undefined : p["aria-describedby"]}
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full font-medium tracking-[-0.005em] transition disabled:cursor-not-allowed disabled:opacity-40",
        size === "sm" ? "h-8 px-3 text-[13px]" : size === "lg" ? "h-12 px-7 text-[15px]" : "h-9 px-4 text-[13.5px]",
        kind === "primary" && "bg-ink text-white hover:bg-black",
        kind === "secondary" && "bg-[#f3f3f3] text-ink hover:bg-[#e9e9e9]",
        kind === "ghost" && "text-ink hover:bg-[#f3f3f3]",
        kind === "outline" && "text-ink ring-1 ring-inset ring-[#e6e6e6] hover:bg-[#f7f7f7]",
        kind === "danger" && "text-[#c4320a] ring-1 ring-inset ring-[#f0d6cc] hover:bg-[#fff6f2]",
        !why && className,
      )}>{children}</button>
  );
  if (!why) return b;
  // disabled buttons say why: a tooltip (title on the wrapper, since disabled buttons get no hover events) and small inline text
  return (
    <span className={cn("inline-flex flex-col items-start gap-1", className)} title={why} data-reason={why}>
      {b}
      {reasonInline && <span className="max-w-[260px] pl-1 text-[11.5px] leading-snug text-mute">{why}</span>}
    </span>
  );
}

export function Card({ title, sub, right, children, id, className, flush }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; id?: string; className?: string; flush?: boolean }) {
  return (
    <section id={id} className={cn("scroll-mt-28 rounded-[24px] bg-white shadow-[0_0_0_1px_rgba(0,0,0,.055),0_1px_2px_rgba(0,0,0,.03),0_12px_32px_-20px_rgba(0,0,0,.10)]", flush ? "overflow-hidden" : "p-5 sm:p-7", className)}>
      {(title || right) && (
        <div className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-3", flush ? "px-5 pb-4 pt-5 sm:px-7 sm:pt-6" : "mb-5")}>
          <div className="min-w-0">
            {title && <h2 className="text-[17px] font-semibold leading-tight tracking-[-0.02em] text-ink">{title}</h2>}
            {sub && <p className="mt-1.5 max-w-[640px] text-[13.5px] leading-[1.5] text-mute">{sub}</p>}
          </div>
          {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** A big number with a small label: the dashboard's KPI unit. */
export function Stat({ label, value, sub, tone, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: "good" | "bad"; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="text-[12.5px] font-medium text-mute">{label}</div>
      <div className={cn("mt-1 truncate text-[26px] font-semibold leading-none tracking-[-0.035em] tabular-nums sm:text-[30px]", tone === "good" ? "text-[#0e8a4a]" : tone === "bad" ? "text-[#c4320a]" : "text-ink")}>{value}</div>
      {sub && <div className="mt-1.5 text-[12.5px] leading-snug text-faint">{sub}</div>}
    </div>
  );
}

/** Segmented control (soft grey track, white thumb). For a handful of mutually exclusive views. */
export function Segmented<T extends string>({ value, options, onChange, size = "md", className, label }: { value: T; options: { value: T; label: ReactNode; count?: number; disabled?: boolean }[]; onChange: (v: T) => void; size?: "sm" | "md"; className?: string; label?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("no-scrollbar inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-[#f3f3f3] p-1", className)}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={o.disabled} onClick={() => onChange(o.value)}
          className={cn("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full font-medium transition disabled:cursor-default disabled:opacity-40",
            size === "sm" ? "h-7 px-3 text-[12.5px]" : "h-8 px-3.5 text-[13px]",
            value === o.value ? "bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,.08),0_0_0_1px_rgba(0,0,0,.03)]" : "text-mute hover:text-ink")}>
          {o.label}{o.count != null && <span className={cn("tabular-nums", value === o.value ? "text-faint" : "text-[#b4b4b4]")}>{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** A quiet native select (pill with a chevron), for long option lists. */
export function Select<T extends string>({ value, options, onChange, label, className }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <label className={cn("relative inline-flex", className)}>
      <span className="sr-only">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}
        className="h-9 cursor-pointer appearance-none rounded-full bg-[#f3f3f3] pl-3.5 pr-9 text-[13.5px] font-medium text-ink outline-none transition hover:bg-[#ececec] focus-visible:ring-2 focus-visible:ring-ink">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <svg aria-hidden viewBox="0 0 16 16" className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-mute"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </label>
  );
}

/** Empty state: a soft circle icon, a title and a sentence. */
export function Empty({ icon, title, sub, action }: { icon?: ReactNode; title: ReactNode; sub?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      {icon && <div className="grid h-12 w-12 place-items-center rounded-full bg-[#f4f4f4] text-mute">{icon}</div>}
      <div className={cn("text-[15.5px] font-semibold tracking-[-0.015em] text-ink", !!icon && "mt-4")}>{title}</div>
      {sub && <p className="mt-1.5 max-w-[420px] text-[13.5px] leading-[1.5] text-mute">{sub}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** Table cell classes: small caps headers, hairline rows, tabular numbers. */
export const th = "py-2.5 text-[11.5px] font-semibold uppercase tracking-[.06em] text-faint";
export const td = "py-3 border-t border-[#f1f1f1]";

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12px] font-semibold text-mute">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[12px] text-faint">{hint}</span>}
    </label>
  );
}

export const inputCls = "h-9 w-full rounded-xl bg-[#f3f3f3] px-3 text-[13.5px] text-ink outline-none ring-1 ring-inset ring-transparent transition placeholder:text-faint focus:bg-white focus:ring-[#dcdcdc]";

export function Dot({ tone }: { tone: "ok" | "bad" | "idle" | "new" }) {
  return <span className={cn("inline-block h-2 w-2 shrink-0 rounded-full", tone === "ok" && "bg-ink", tone === "bad" && "bg-[#e5484d]", tone === "idle" && "bg-[#d4d4d4]", tone === "new" && "bg-[#16B364]")} />;
}

export function Dialog({ open, onClose, title, children, actions, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; actions?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [open, onClose]);
  if (!open) return null;
  // portalled to <body>: inside the blurred sticky header, "fixed" would be relative to the header and the dialog cut off
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:p-6" role="dialog" aria-modal="true">
      <div className="fade-in absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div className={cn("modal-in relative w-full rounded-t-[24px] bg-white p-6 shadow-[0_40px_100px_-24px_rgba(0,0,0,.45)] sm:rounded-[24px]", wide ? "max-w-[640px]" : "max-w-[440px]")}>
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-2 -mt-1 grid h-9 w-9 place-items-center rounded-full hover:bg-[#f3f3f3]"><X size={17} /></button>
        </div>
        <div className="mt-2 text-[14px] leading-[1.5] text-mute">{children}</div>
        {actions && <div className="mt-6 flex flex-wrap justify-end gap-2">{actions}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Toast({ toast }: { toast: { text: string; tone: "ok" | "error" } | null }) {
  if (!toast) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-[80] flex justify-center px-4">
      <div role="status" className={cn("rise pointer-events-auto max-w-[560px] rounded-full px-4 py-2.5 text-[13.5px] font-medium shadow-[0_12px_40px_-12px_rgba(0,0,0,.35)]", toast.tone === "error" ? "bg-white text-[#c4320a] ring-1 ring-[#f0d6cc]" : "bg-ink text-white")}>
        {toast.text}
      </div>
    </div>
  );
}

/** Full-page layout for every page but Library: the shared header + tabs, a centred 1080 px column, title, optional sub-nav. */
export function Page({ title, sub, children, nav, live, right, aside }: { title: string; sub?: ReactNode; children: ReactNode; nav?: ReactNode; live?: Live; right?: ReactNode; aside?: ReactNode }) {
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [title]);
  return (
    <div ref={top} className="min-h-screen bg-white pb-28">
      <TopNav live={live} />
      <div className="mx-auto w-full max-w-[1080px] px-4 pt-6 sm:px-8 sm:pt-12">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
          <div className="min-w-0 max-w-[760px]">
            <h1 className="rise text-[30px] font-semibold leading-[1.04] tracking-[-0.038em] text-ink sm:text-[40px]">{title}</h1>
            {sub && <p className="mt-3 text-[15px] leading-[1.55] text-mute">{sub}</p>}
          </div>
          {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
        </div>
        {nav && <div className="mt-7 flex flex-wrap items-center gap-3">{nav}</div>}
        {aside ? (
          <div className="mt-10 grid gap-10 lg:grid-cols-[188px_minmax(0,1fr)]">
            <aside className="hidden lg:block"><div className="sticky top-24">{aside}</div></aside>
            <div className="min-w-0 space-y-4">{children}</div>
          </div>
        ) : <div className="mt-9 space-y-6 sm:mt-10">{children}</div>}
      </div>
    </div>
  );
}

export function Bar({ value, tone = "ink" }: { value: number; tone?: "ink" | "faint" }) {
  return (
    <span className="relative inline-block h-1.5 w-24 overflow-hidden rounded-full bg-[#efefef] align-middle">
      <span className={cn("absolute inset-y-0 left-0 rounded-full", tone === "ink" ? "bg-ink" : "bg-[#bdbdbd]")} style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
    </span>
  );
}
