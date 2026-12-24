import { useState } from "react";
import type { ReactNode } from "react";
import type { Folder, Item } from "../types";
import { Verified } from "./Verified";
import { cn, fmt, fmtDur, plain, previewText, visualOf } from "../lib/utils";
import type { Visual } from "../lib/utils";
import { ArrowUpRight, Clock, Heart, Link2, Play, Quote, X } from "lucide-react";
import { api } from "../lib/api";

export function ratioOf(v: Visual) {
  const r = v.h / Math.max(v.w, 0.01);
  if (v.kind === "link" || v.kind === "article") return Math.min(0.8, Math.max(0.5, r));
  return Math.min(1.45, Math.max(0.5, r));
}

export function Avatar({ src, name, square, size = 20 }: { src: string | null; name: string; square?: boolean; size?: number }) {
  return src ? (
    <img src={src} alt="" loading="lazy" width={size} height={size}
      className={cn("shrink-0 bg-[#f2f2f2] object-cover", square ? "rounded-[5px]" : "rounded-full")} style={{ width: size, height: size }} />
  ) : (
    <span className="grid shrink-0 place-items-center rounded-full bg-[#efefef] text-[10px] font-semibold text-mute" style={{ width: size, height: size }}>{(name || "?")[0]}</span>
  );
}

function Img({ src, className }: { src: string; className?: string }) {
  return (
    <img src={src} alt="" loading="lazy" decoding="async" draggable={false}
      className={cn("img-fade h-full w-full object-cover", className)}
      onLoad={(e) => e.currentTarget.classList.add("loaded")} />
  );
}

/** Dribbble-style author line: avatar, name, faint handle; likes appear on hover. */
function Byline({ item, hoverMeta = true }: { item: Item; hoverMeta?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Avatar src={item.author.avatar} name={item.author.name} square={item.author.square} size={20} />
      <span className="flex min-w-0 items-center gap-1 text-[13px] leading-none">
        <span className="truncate font-semibold text-ink">{item.author.name}</span>
        <Verified kind={item.author.verified} size={13} />
        <span className="hidden min-w-0 truncate text-faint min-[1700px]:inline">@{item.author.handle}</span>
      </span>
      {hoverMeta && item.counts.likes ? (
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[12px] tabular-nums text-faint opacity-0 transition duration-200 group-hover:opacity-100">
          <Heart size={12} strokeWidth={2.2} /> {fmt(item.counts.likes)}
        </span>
      ) : null}
    </div>
  );
}

export function Pin({ item, folder, onOpen, selected }: { item: Item; folder?: Folder; onOpen: () => void; selected?: boolean }) {
  const v = visualOf(item);
  return v
    ? <ImagePin item={item} v={v} folder={folder} onOpen={onOpen} selected={selected} />
    : <TextPin item={item} folder={folder} onOpen={onOpen} selected={selected} />;
}

/** "Queued" chip: an Unbookmark on X waiting for the running job; × cancels it (update 4). */
export function QueuedChip({ item, className }: { item: Item; className?: string }) {
  const [busy, setBusy] = useState(false);
  if (!item.unbookmarkQueued) return null;
  const cancel = async (e: React.MouseEvent) => {
    e.stopPropagation(); setBusy(true);
    try { await api("DELETE", `/api/items/${item.id}/unbookmark`); } catch { /* SSE refreshes the card either way */ } finally { setBusy(false); }
  };
  return (
    <span data-testid="queued-chip" title="Unbookmark on X is queued: it runs as soon as the current job finishes"
      className={cn("z-[2] inline-flex h-[24px] items-center gap-1 rounded-full bg-ink pl-2.5 pr-1 text-[11px] font-semibold leading-none text-white shadow-[0_1px_3px_rgba(0,0,0,.18)]", className)}>
      <Clock size={11} strokeWidth={2.6} />Unbookmark queued
      <button type="button" disabled={busy} onClick={cancel} onKeyDown={(e) => e.stopPropagation()} aria-label="Cancel queued unbookmark"
        className="ml-0.5 grid h-[18px] w-[18px] place-items-center rounded-full bg-white/15 hover:bg-white/30"><X size={10} strokeWidth={3} /></button>
    </span>
  );
}

/** "New" badge (green dot + New, 11 px) until opened or 48 h pass (§13.3). */
export function NewBadge({ item }: { item: Item }) {
  if (!item.isNew || item.unbookmarkQueued) return null;
  return (
    <span className="pointer-events-none inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full bg-white px-2 text-[11px] font-semibold leading-none text-ink shadow-[0_1px_3px_rgba(0,0,0,.12)]">
      <span className="h-1.5 w-1.5 rounded-full bg-[#16B364]" />New
    </span>
  );
}

function LiveMeta({ item }: { item: Item }) {
  if (!item.removedOnX) return null;
  return <div className="mt-1.5 text-[11.5px] font-medium text-faint">Removed on X</div>;
}

function Shell({ onOpen, children, onEnter, onLeave, label }: { onOpen: () => void; children: ReactNode; onEnter?: () => void; onLeave?: () => void; label: string }) {
  return (
    <article
      role="button" tabIndex={0} aria-label={label} onClick={onOpen}
      onKeyDown={(e) => { if (e.key === "Enter") onOpen(); }}
      onMouseEnter={onEnter} onMouseLeave={onLeave}
      className="group relative w-full cursor-pointer select-none text-left outline-none"
    >{children}</article>
  );
}

function HoverChrome({ item }: { item: Item }) {
  return (
    <>
      <div className="pointer-events-none absolute inset-0 bg-black/0 transition duration-300 group-hover:bg-black/[.14]" />
      <a href={item.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} aria-label="Open on X" title="Open on X"
        className="absolute right-2.5 top-2.5 grid h-8 w-8 translate-y-1 place-items-center rounded-full bg-white text-ink opacity-0 shadow-[0_1px_3px_rgba(0,0,0,.12)] transition duration-200 hover:scale-105 group-hover:translate-y-0 group-hover:opacity-100">
        <ArrowUpRight size={16} strokeWidth={2.2} />
      </a>
    </>
  );
}

function ImagePin({ item, v, folder, onOpen, selected }: { item: Item; v: Visual; folder?: Folder; onOpen: () => void; selected?: boolean }) {
  const [playing, setPlaying] = useState(false);
  const motion = v.media && (v.media.type === "video" || v.media.type === "gif") && v.media.mp4 ? v.media : null;
  const isLink = v.kind === "link" || v.kind === "article";
  const title = isLink ? (item.article?.title || item.card?.title) : null;
  const text = previewText(item);

  return (
    <Shell onOpen={onOpen} label={`Post by ${item.author.name}`} onEnter={() => motion && setPlaying(true)} onLeave={() => setPlaying(false)}>
      <div
        className={cn(
          "relative overflow-hidden rounded-2xl [transform:translateZ(0)]",
          selected && "outline-2 outline-offset-[3px] outline-ink",
        )}
        style={{ aspectRatio: `1 / ${ratioOf(v)}`, background: item.tint || "#f2f2f2" }}
      >
        <Img src={v.src} className="transition-transform duration-[900ms] ease-[cubic-bezier(.2,.75,.2,1)] group-hover:scale-[1.035]" />
        {playing && motion && (
          <video src={motion.mp4} poster={v.src} autoPlay muted loop playsInline className="absolute inset-0 h-full w-full object-cover" />
        )}
        {isLink && <div className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-inset ring-black/[.06]" />}
        <HoverChrome item={item} />
        <div className="absolute left-2.5 right-12 top-2.5 z-[1] flex min-w-0 items-center gap-1.5">
          {item.unbookmarkQueued ? <QueuedChip item={item} /> : <NewBadge item={item} />}
          {folder && (
            <span className="pointer-events-none min-w-0 truncate rounded-full bg-white px-2.5 py-[5px] text-[11.5px] font-medium leading-none text-ink shadow-[0_1px_3px_rgba(0,0,0,.12)]">{folder.name}</span>
          )}
        </div>
        {item.unsure && <span data-testid="unsure-dot" title="Best guess, not confirmed" className="pointer-events-none absolute right-2.5 top-2.5 z-[1] h-2.5 w-2.5 rounded-full bg-[#f5a524] ring-2 ring-white" />}
        <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex items-end justify-between gap-2">
          <span className="flex min-w-0 gap-1.5">
            {v.media?.type === "video" && (
              <Badge dark><Play size={9} fill="currentColor" strokeWidth={0} className="-ml-px" />{v.media.duration ? fmtDur(v.media.duration) : "Video"}</Badge>
            )}
            {v.media?.type === "gif" && <Badge dark>GIF</Badge>}
            {isLink && (item.card?.domain || v.kind === "article") && (
              <Badge><Link2 size={11} strokeWidth={2.4} className="shrink-0" /><span className="truncate">{v.kind === "article" ? "Article on X" : item.card!.domain!.replace(/^www\./, "")}</span></Badge>
            )}
            {v.kind === "quote" && v.media?.type === "photo" && <Badge><Quote size={10} strokeWidth={2.6} />Quoted</Badge>}
          </span>
          {v.count > 1 && <Badge dark>1/{v.count}</Badge>}
        </div>
      </div>

      <div className="px-0.5 pt-2.5">
        <Byline item={item} />
        {title && <h3 className="mt-2 line-clamp-2 text-[13.5px] font-semibold leading-[1.32] tracking-[-0.006em] text-ink">{title}</h3>}
        {text && (
          <p className={cn("break-words text-[13px] leading-[1.42] text-[#5e5e5e]", title ? "mt-0.5 line-clamp-1" : "mt-1.5 line-clamp-2")}>
            {text.replace(/\s*\n+\s*/g, " ")}
          </p>
        )}
        <LiveMeta item={item} />
      </div>
    </Shell>
  );
}

function Badge({ children, dark }: { children: ReactNode; dark?: boolean }) {
  return (
    <span className={cn(
      "inline-flex h-[22px] min-w-0 items-center gap-1 rounded-full px-2 text-[11px] font-semibold tabular-nums leading-none",
      dark ? "bg-black/60 text-white backdrop-blur-md" : "bg-white text-ink shadow-[0_1px_3px_rgba(0,0,0,.12)]",
    )}>{children}</span>
  );
}

function textSize(n: number) {
  if (n <= 60) return "text-[17px] sm:text-[22px] leading-[1.16] font-[560] tracking-[-0.024em] sm:tracking-[-0.028em]";
  if (n <= 120) return "text-[15.5px] sm:text-[19px] leading-[1.24] font-[540] tracking-[-0.018em] sm:tracking-[-0.022em]";
  if (n <= 220) return "text-[14px] sm:text-[16.5px] leading-[1.34] font-[500] tracking-[-0.012em]";
  return "text-[13.5px] sm:text-[15px] leading-[1.4] font-[450] tracking-[-0.006em]";
}

/** Are.na-style typographic tile for posts without any image. */
function TextPin({ item, folder, onOpen, selected }: { item: Item; folder?: Folder; onOpen: () => void; selected?: boolean }) {
  const unavailable = item.status !== "ok";
  const text = previewText(item);
  const link = !unavailable && !item.quote ? item.card : null;
  const urlSeg = !unavailable && !link && !item.quote ? item.segments.find((s) => s.t === "url" && !/t\.co\//.test(s.href || "")) : null;
  const domain = link?.domain || (urlSeg?.href ? safeHost(urlSeg.href) : null);

  return (
    <Shell onOpen={onOpen} label={`Post by ${item.author.name}`}>
      <div className={cn(
        "relative flex min-h-[150px] flex-col overflow-hidden rounded-2xl border bg-white px-4 pb-4 pt-4 transition duration-300 sm:min-h-[180px] sm:px-5 sm:pb-5 sm:pt-[18px]",
        unavailable ? "border-dashed border-[#dcdcdc]" : "border-[#eaeaea] group-hover:border-[#d6d6d6]",
        selected && "outline-2 outline-offset-[3px] outline-ink",
      )}>
        {item.unbookmarkQueued && <QueuedChip item={item} className="mb-2.5 self-start" />}
        {item.isNew && !item.unbookmarkQueued && <div className="mb-2.5 inline-flex items-center gap-1.5 self-start text-[11px] font-semibold text-ink"><span className="h-1.5 w-1.5 rounded-full bg-[#16B364]" />New</div>}
        {item.unsure && <div data-testid="unsure-dot" className="mb-2.5 inline-flex items-center gap-1.5 self-start text-[11px] font-semibold text-ink"><span className="h-1.5 w-1.5 rounded-full bg-[#f5a524]" />Unsure</div>}
        {unavailable && <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Post unavailable</div>}
        {domain && (
          <div className="mb-2.5 flex items-center gap-1 text-[11.5px] font-medium text-faint"><Link2 size={12} strokeWidth={2.4} />{domain.replace(/^www\./, "")}</div>
        )}
        {text ? (
          <p className={cn("line-clamp-[8] whitespace-pre-line break-words text-ink", textSize(text.length))}>{text}</p>
        ) : unavailable ? <p className="text-[15px] text-mute">{item.reason || "This post can’t be loaded."}</p> : null}
        {link?.title && <p className="mt-3 line-clamp-2 text-[13px] font-semibold leading-snug text-ink">{link.title}</p>}

        {item.quote && !unavailable && (
          <div className="mt-4 rounded-xl border border-[#ececec] px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-ink">
              <Avatar src={item.quote.author.avatar} name={item.quote.author.name} square={item.quote.author.square} size={16} />
              <span className="truncate">{item.quote.author.name}</span>
              <Verified kind={item.quote.author.verified} size={12} />
            </div>
            <p className="mt-1 line-clamp-3 whitespace-pre-line text-[12.5px] leading-[1.4] text-[#5e5e5e]">{plain(item.quote.segments)}</p>
          </div>
        )}
        <div className="pointer-events-none absolute inset-0 bg-black/0 transition duration-300 group-hover:bg-black/[.02]" />
        <a href={item.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} aria-label="Open on X" title="Open on X"
          className="absolute right-2.5 top-2.5 grid h-8 w-8 translate-y-1 place-items-center rounded-full bg-[#f3f3f3] text-ink opacity-0 transition duration-200 hover:bg-[#e9e9e9] group-hover:translate-y-0 group-hover:opacity-100">
          <ArrowUpRight size={16} strokeWidth={2.2} />
        </a>
      </div>
      <div className="px-0.5 pt-2.5">
        <Byline item={item} />
        <LiveMeta item={item} />
      </div>
    </Shell>
  );
}

function safeHost(u: string) {
  try { return new URL(u).hostname; } catch { return null; }
}

/** Dense image-only tile for the Images view. */
export function ImageTile({ item, onOpen, selected }: { item: Item; onOpen: () => void; selected?: boolean }) {
  const v = visualOf(item);
  if (!v) return null;
  return (
    <button type="button" onClick={onOpen}
      className={cn("group relative block w-full cursor-pointer overflow-hidden rounded-xl", selected && "outline-2 outline-offset-2 outline-ink")}
      style={{ aspectRatio: `1 / ${Math.min(1.6, Math.max(0.5, v.h / v.w))}`, background: item.tint || "#f2f2f2" }}>
      <Img src={v.src} className="transition-transform duration-700 group-hover:scale-[1.04]" />
      {v.media?.type === "video" && (
        <span className="pointer-events-none absolute bottom-2 left-2"><Badge dark><Play size={9} fill="currentColor" strokeWidth={0} />{v.media.duration ? fmtDur(v.media.duration) : "Video"}</Badge></span>
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-black/0 to-transparent opacity-0 transition group-hover:opacity-100" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 p-3 text-left text-white opacity-0 transition group-hover:opacity-100">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold">
          <Avatar src={item.author.avatar} name={item.author.name} size={16} />
          <span className="truncate">{item.author.name}</span>
        </div>
        <div className="mt-1 line-clamp-2 text-[12.5px] leading-snug text-white/90">{previewText(item).slice(0, 140)}</div>
      </div>
    </button>
  );
}
