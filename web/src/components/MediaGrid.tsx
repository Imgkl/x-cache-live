import { useState } from "react";
import type { Media } from "../types";
import { Play } from "lucide-react";
import { cn } from "../lib/utils";

export function MediaGrid({
  media, onOpen, compact = false, hoverPlay = true,
}: {
  media: Media[];
  onOpen?: (i: number) => void;
  compact?: boolean;
  hoverPlay?: boolean;
}) {
  const [playing, setPlaying] = useState<number | null>(null);
  if (!media.length) return null;
  const n = Math.min(media.length, 4);
  const items = media.slice(0, 4);

  return (
    <div
      className={cn(
        "mt-3 grid gap-[2px] overflow-hidden rounded-xl bg-white",
        n === 1 ? "grid-cols-1" : "grid-cols-2",
        n >= 3 && "grid-rows-2",
      )}
      style={n >= 2 ? { aspectRatio: n === 2 ? "16 / 10" : "16 / 11" } : undefined}
    >
      {items.map((m, i) => {
        const single = n === 1;
        // X-like clamp for a single item: no ultra-tall or ultra-wide boxes
        const ratio = Math.min(1.25, Math.max(0.5, m.h / Math.max(m.w, 1)));
        const span = n === 3 && i === 0 ? "row-span-2" : "";
        const isMotion = m.type === "video" || m.type === "gif";
        return (
          <button
            key={i}
            type="button"
            onClick={(e) => { e.stopPropagation(); onOpen?.(i); }}
            onMouseEnter={() => hoverPlay && isMotion && m.mp4 && setPlaying(i)}
            onMouseLeave={() => setPlaying(null)}
            className={cn("relative block h-full w-full overflow-hidden bg-[#f2f2f2] text-left", span)}
            style={single ? { aspectRatio: `1 / ${ratio}`, maxHeight: compact ? 300 : 460 } : undefined}
          >
            {m.src ? (
              <img src={m.src} alt={m.alt || ""} loading="lazy" decoding="async"
                className="h-full w-full object-cover transition-opacity duration-300"
                onLoad={(e) => (e.currentTarget.style.opacity = "1")}
                style={{ opacity: 0 }} />
            ) : (
              <div className="flex h-full min-h-28 items-center justify-center text-xs text-faint">Media unavailable</div>
            )}
            {playing === i && m.mp4 && (
              <video src={m.mp4} autoPlay muted loop playsInline className="absolute inset-0 h-full w-full object-cover" />
            )}
            {isMotion && playing !== i && (
              <span className="absolute inset-0 flex items-center justify-center">
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/55 text-white shadow-lg backdrop-blur-sm">
                  {m.type === "gif" ? <span className="text-[11px] font-semibold tracking-wide">GIF</span> : <Play size={18} fill="currentColor" className="ml-0.5" />}
                </span>
              </span>
            )}
            {m.type === "video" && m.duration ? (
              <span className="absolute bottom-2 left-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums">
                {fmtDur(m.duration)}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function fmtDur(ms: number) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
