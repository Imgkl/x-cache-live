import { folderTagMap, shownTags } from "../lib/tags";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Folder, Item, Media } from "../types";
import { TweetText } from "./TweetText";
import { LinkCard } from "./LinkCard";
import { QuoteCard } from "./QuoteCard";
import { Verified } from "./Verified";
import { exactTime, local } from "../lib/time";
import { cn, fmt } from "../lib/utils";
import type { Live } from "../hooks/useLive";
import { DetailLive, MoveTo } from "./DetailLive";
import { api } from "../lib/api";
import { copyText } from "../lib/clipboard";
import {
  ArrowUpRight, ChevronLeft, ChevronRight, Code2, Copy, Check, Heart, Maximize2,
  MessageCircle, MessagesSquare, X, AlertTriangle, Share2,
} from "lucide-react";

declare global {
  interface Window { twttr?: { widgets?: { load: (el?: HTMLElement) => void; createTweet?: (id: string, el: HTMLElement, o?: object) => Promise<HTMLElement | undefined> } } }
}

function loadWidgets(): Promise<void> {
  if (window.twttr?.widgets) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://platform.twitter.com/widgets.js";
    s.async = true;
    s.onload = () => {
      const wait = () => (window.twttr?.widgets ? res() : setTimeout(wait, 50));
      wait();
    };
    s.onerror = () => rej(new Error("offline"));
    document.head.appendChild(s);
  });
}

export function DetailModal({
  item, folder, onClose, onPrev, onNext, onTag, onFolder, onAuthor, position, folders = [], live,
}: {
  item: Item; folder?: Folder; folders?: Folder[]; live?: Live;
  onClose: () => void; onPrev?: () => void; onNext?: () => void;
  onTag: (t: string) => void; onFolder: (s: string) => void; onAuthor: (h: string) => void;
  position?: string;
}) {
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [slide, setSlide] = useState(0);
  const [copied, setCopied] = useState(false);
  const [embed, setEmbed] = useState<"idle" | "loading" | "done" | "error">("idle");
  const embedRef = useRef<HTMLDivElement>(null);
  const media: Media[] = item.media.length ? item.media : item.quote?.media || [];
  const stage = media.length > 0 && item.status === "ok";
  const cur = media[slide];
  const tags = useMemo(() => shownTags(item, folderTagMap(folders)), [item, folders]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.metaKey || e.ctrlKey) return;
      if (e.key === "Escape") { e.preventDefault(); lightbox != null ? setLightbox(null) : onClose(); return; }
      if (lightbox != null) {
        if (e.key === "ArrowLeft") setLightbox((i) => (i! - 1 + media.length) % media.length);
        if (e.key === "ArrowRight") setLightbox((i) => (i! + 1) % media.length);
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "k") onPrev?.();
      if (e.key === "ArrowRight" || e.key === "j") onNext?.();
      if (e.key === "o") window.open(item.url, "_blank", "noopener");
      if (e.key === "Enter" && stage) setLightbox(slide);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onPrev, onNext, lightbox, media.length, item.url, slide, stage]);

  const copy = async () => {
    if (await copyText(item.url)) { setCopied(true); setTimeout(() => setCopied(false), 1400); } else live?.say("Couldn’t copy the link", "error");
  };
  // Share: a link that shows just this post to anyone until they sign in. Fetched up front so the click copies right away.
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shared, setShared] = useState(false);
  useEffect(() => { if (live) void api<{ url: string }>("GET", `/api/items/${item.id}/share`).then((r) => setShareUrl(r.url)).catch(() => {}); }, [live, item.id]);
  const share = async () => {
    if (!shareUrl) return;
    if (await copyText(shareUrl)) { setShared(true); live?.say("Share link copied. It shows just this post"); setTimeout(() => setShared(false), 1400); }
    else live?.say("Couldn’t copy the link", "error");
  };

  const showEmbed = async () => {
    setEmbed("loading");
    try {
      await loadWidgets();
      const el = embedRef.current!;
      el.innerHTML = "";
      const out = await window.twttr!.widgets!.createTweet!(item.id, el, { dnt: true, conversation: "all", align: "center" });
      setEmbed(out ? "done" : "error");
    } catch { setEmbed("error"); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={`Post by ${item.author.name}`}>
      <div className="fade-in absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />

      {onPrev && (
        <button type="button" onClick={onPrev} aria-label="Previous"
          className="absolute left-5 top-1/2 z-10 hidden h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-white text-ink shadow-[0_8px_24px_-6px_rgba(0,0,0,.3)] transition hover:scale-105 xl:grid">
          <ChevronLeft size={22} strokeWidth={2.2} />
        </button>
      )}
      {onNext && (
        <button type="button" onClick={onNext} aria-label="Next"
          className="absolute right-5 top-1/2 z-10 hidden h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-white text-ink shadow-[0_8px_24px_-6px_rgba(0,0,0,.3)] transition hover:scale-105 xl:grid">
          <ChevronRight size={22} strokeWidth={2.2} />
        </button>
      )}

      <div className={cn(
        "modal-in relative z-10 flex max-h-[94vh] w-full flex-col overflow-hidden rounded-t-[24px] bg-white shadow-[0_40px_100px_-24px_rgba(0,0,0,.45)] sm:rounded-[28px]",
        stage ? "max-w-[1180px] lg:h-[min(860px,90vh)] lg:flex-row" : "max-w-[620px]",
      )}>
        {/* Media stage */}
        {stage && cur && (
          <div className="relative flex min-h-[240px] shrink-0 items-center justify-center overflow-hidden bg-[#f6f6f6] lg:min-h-0 lg:w-[62%]">
            {cur.type !== "photo" && cur.mp4 ? (
              <div className="flex h-full w-full items-center justify-center lg:p-8">
                <video key={cur.mp4} src={cur.mp4} poster={cur.src || undefined} controls playsInline autoPlay={cur.type === "gif"} loop={cur.type === "gif"} muted={cur.type === "gif"}
                  className="max-h-[46vh] w-full bg-black object-contain lg:max-h-full lg:w-auto lg:max-w-full lg:rounded-xl" />
              </div>
            ) : cur.src ? (
              <button type="button" onClick={() => setLightbox(slide)} className="group relative flex h-full w-full cursor-zoom-in items-center justify-center p-4 lg:p-10" aria-label="Open full screen">
                <img src={cur.src} alt={cur.alt || ""} className="max-h-[40vh] max-w-full rounded-xl object-contain lg:max-h-full" />
                <span className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-full bg-white text-ink opacity-0 shadow-[0_1px_3px_rgba(0,0,0,.15)] transition group-hover:opacity-100"><Maximize2 size={15} /></span>
              </button>
            ) : (
              <div className="text-sm text-faint">Media unavailable</div>
            )}
            {media.length > 1 && (
              <>
                <button type="button" aria-label="Previous image" onClick={() => setSlide((s) => (s - 1 + media.length) % media.length)}
                  className="absolute left-3 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,.15)] hover:scale-105"><ChevronLeft size={18} /></button>
                <button type="button" aria-label="Next image" onClick={() => setSlide((s) => (s + 1) % media.length)}
                  className="absolute right-3 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,.15)] hover:scale-105"><ChevronRight size={18} /></button>
                <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-white px-2.5 py-1.5 shadow-[0_1px_3px_rgba(0,0,0,.15)]">
                  {media.map((_, i) => (
                    <button key={i} type="button" onClick={() => setSlide(i)} aria-label={`Image ${i + 1}`}
                      className={cn("h-1.5 rounded-full transition-all", i === slide ? "w-4 bg-ink" : "w-1.5 bg-[#cfcfcf]")} />
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* Info column */}
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center justify-between gap-2 px-5 pb-2 pt-4 sm:px-6">
            <div className="text-[12.5px] tabular-nums text-faint">{position}</div>
            <div className="flex items-center gap-1">
              {live && (
                <button type="button" onClick={share} disabled={!shareUrl} title="Copy a share link: shows just this post until someone signs in"
                  className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13.5px] font-medium text-ink transition hover:bg-[#f3f3f3] disabled:opacity-40">
                  {shared ? <Check size={15} /> : <Share2 size={15} />} Share
                </button>
              )}
              <button type="button" onClick={copy} title="Copy the X link"
                className="grid h-9 w-9 place-items-center rounded-full text-ink transition hover:bg-[#f3f3f3]">
                {copied ? <Check size={16} /> : <Copy size={16} />}
              </button>
              <a href={item.url} target="_blank" rel="noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13.5px] font-medium text-white transition hover:bg-black">
                Open on X <ArrowUpRight size={15} />
              </a>
              <button type="button" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full text-ink transition hover:bg-[#f3f3f3]" aria-label="Close">
                <X size={18} />
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-3 sm:px-6">
            <button type="button" onClick={() => onAuthor(item.author.handle)} className="group flex items-center gap-3 text-left" title="Show all saves from this person">
              {item.author.avatar ? (
                <img src={item.author.avatar} alt="" className={cn("h-11 w-11 object-cover", item.author.square ? "rounded-xl" : "rounded-full")} />
              ) : <div className="grid h-11 w-11 place-items-center rounded-full bg-[#efefef] font-semibold text-mute">{item.author.name[0]}</div>}
              <div className="min-w-0">
                <div className="flex items-center gap-1 text-[15.5px] font-semibold leading-tight tracking-[-0.01em] group-hover:underline">
                  <span className="truncate">{item.author.name}</span>
                  <Verified kind={item.author.verified} />
                </div>
                <div className="text-[13.5px] text-faint">@{item.author.handle}</div>
              </div>
            </button>

            {item.replyTo && (
              <div className="mt-3 text-[13.5px] text-faint">
                Replying to <a className="text-accent" href={`https://x.com/${item.replyTo}`} target="_blank" rel="noreferrer">@{item.replyTo}</a>
              </div>
            )}

            {item.status !== "ok" ? (
              <div className="mt-5 rounded-2xl border border-dashed border-[#dcdcdc] p-4 text-[14px]">
                <div className="flex items-center gap-2 font-semibold text-ink"><AlertTriangle size={15} /> Preview unavailable</div>
                <p className="mt-1 text-mute">{item.reason}</p>
                {item.segments.length > 0 && <TweetText segs={item.segments} className="mt-3 !text-[14px] text-mute" />}
              </div>
            ) : (
              <>
                <TweetText segs={item.segments} className={cn("mt-4 tracking-[-0.006em]", stage ? "!text-[16.5px] !leading-[1.5]" : "!text-[19px] !leading-[1.45]")} />
                {item.truncated && (
                  <a href={item.url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-[13.5px] font-medium text-ink underline decoration-[#d0d0d0] underline-offset-4 hover:decoration-ink">Long post · read the rest on X <ArrowUpRight size={13} /></a>
                )}
                {item.article && (
                  <a href={item.article.href} target="_blank" rel="noreferrer" className="mt-4 block overflow-hidden rounded-2xl border border-[#eaeaea] transition hover:border-[#d6d6d6]">
                    {item.article.cover && <img src={item.article.cover} alt="" className="aspect-[2/1] w-full object-cover" />}
                    <div className="p-4">
                      <div className="text-[12px] text-faint">Article on X</div>
                      <div className="mt-1 text-[15.5px] font-semibold tracking-[-0.01em]">{item.article.title}</div>
                      {item.article.preview && <p className="mt-1 line-clamp-3 text-[13.5px] text-mute">{item.article.preview}</p>}
                    </div>
                  </a>
                )}
                {item.card && !item.media.length && !item.article && <LinkCard card={item.card} />}
                {item.quote && <QuoteCard quote={item.quote} hideMedia={!item.media.length} />}
              </>
            )}

            <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-mute">
              {item.createdAt && <time dateTime={item.createdAt} title={exactTime(item.createdAt)} className="text-faint">{local(item.createdAt, { dateStyle: "medium", timeStyle: "short" })}</time>}
              {item.counts.replies != null && <span className="inline-flex items-center gap-1.5"><MessageCircle size={14} /> <b className="font-semibold text-ink">{fmt(item.counts.replies)}</b></span>}
              {item.counts.likes != null && <span className="inline-flex items-center gap-1.5"><Heart size={14} /> <b className="font-semibold text-ink">{fmt(item.counts.likes)}</b></span>}
              <a href={item.parentUrl || item.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-medium text-ink hover:underline">
                <MessagesSquare size={14} /> {item.parentUrl ? "See thread" : "See replies"}
              </a>
            </div>

            <div className="mt-6 border-t border-[#efefef] pt-5">
              <div className="mb-2.5 text-[12px] font-semibold text-mute">{item.folder === "to-sort" ? "Not filed yet" : "Filed under"}</div>
              <div className="flex flex-wrap gap-1.5">
                <MoveTo item={item} folder={folder} folders={folders} live={live} onFolder={onFolder} />
              </div>
              {tags.length > 0 && (
                <>
                  <div className="mb-2.5 mt-4 text-[12px] font-semibold text-mute">Tags</div>
                  <div className="flex flex-wrap gap-1.5" data-testid="detail-tags">
                    {tags.map((t) => (
                      <button key={t} type="button" onClick={() => onTag(t)} title={`Show everything tagged ${t}`}
                        className="inline-flex h-8 items-center rounded-full bg-[#f3f3f3] px-3 text-[13px] font-medium text-ink transition hover:bg-[#e9e9e9]">{t}</button>
                    ))}
                  </div>
                </>
              )}
            </div>

            <DetailLive item={item} folders={folders} live={live} onClose={onClose} />

            {item.status === "ok" && (
              <div className="mt-6">
                {embed === "idle" && (
                  <button type="button" onClick={showEmbed}
                    className="inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-[13px] font-medium text-ink ring-1 ring-inset ring-[#e6e6e6] transition hover:bg-[#f7f7f7]">
                    <Code2 size={14} /> Load the live X embed
                  </button>
                )}
                {embed === "loading" && <div className="skel h-40 w-full" />}
                {embed === "error" && <p className="text-[12.5px] text-faint">Couldn’t load the embed (offline or blocked). Use “Open on X”.</p>}
                <div ref={embedRef} className={embed === "done" ? "" : "hidden"} />
              </div>
            )}
          </div>

          <div className="flex items-center justify-between border-t border-[#efefef] px-3 py-2.5 text-[12px] text-faint">
            <button type="button" disabled={!onPrev} onClick={onPrev} className="inline-flex h-9 items-center gap-1 rounded-full px-3 text-[13px] font-medium text-ink transition hover:bg-[#f3f3f3] disabled:opacity-30">
              <ChevronLeft size={16} /> Previous
            </button>
            <span className="hidden sm:inline">← → browse · o open on X · esc close</span>
            <button type="button" disabled={!onNext} onClick={onNext} className="inline-flex h-9 items-center gap-1 rounded-full px-3 text-[13px] font-medium text-ink transition hover:bg-[#f3f3f3] disabled:opacity-30">
              Next <ChevronRight size={16} />
            </button>
          </div>
        </div>
      </div>

      {lightbox != null && media[lightbox] && (
        <Lightbox media={media} index={lightbox} onIndex={setLightbox} onClose={() => setLightbox(null)} />
      )}
    </div>
  );
}

function Lightbox({ media, index, onIndex, onClose }: { media: Media[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const m = media[index];
  const [hi, setHi] = useState<string | null>(null);
  useEffect(() => {
    setHi(null);
    if (m.type !== "photo" || !m.large) return;
    const img = new Image();
    img.onload = () => setHi(m.large!);
    img.src = m.large; // full-res when online; local copy shows instantly meanwhile
  }, [m]);
  return (
    <div className="fade-in fixed inset-0 z-[60] flex items-center justify-center bg-black/90" onClick={onClose}>
      <button type="button" className="absolute right-4 top-4 grid h-10 w-10 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20" onClick={onClose} aria-label="Close">
        <X size={20} />
      </button>
      {media.length > 1 && (
        <>
          <button type="button" aria-label="Previous" className="absolute left-4 grid h-12 w-12 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20"
            onClick={(e) => { e.stopPropagation(); onIndex((index - 1 + media.length) % media.length); }}>
            <ChevronLeft size={22} />
          </button>
          <button type="button" aria-label="Next" className="absolute right-4 grid h-12 w-12 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20"
            onClick={(e) => { e.stopPropagation(); onIndex((index + 1) % media.length); }}>
            <ChevronRight size={22} />
          </button>
          <div className="absolute bottom-5 left-1/2 -translate-x-1/2 text-[12px] tabular-nums text-white/70">{index + 1} / {media.length}</div>
        </>
      )}
      <div onClick={(e) => e.stopPropagation()}>
        {m.type !== "photo" && m.mp4 ? (
          <video src={m.mp4} poster={m.src || undefined} controls autoPlay playsInline className="max-h-[90vh] max-w-[92vw] rounded-lg" />
        ) : (
          <img src={hi || m.src || ""} alt={m.alt || ""} className="max-h-[90vh] max-w-[92vw] rounded-lg object-contain" />
        )}
      </div>
    </div>
  );
}
