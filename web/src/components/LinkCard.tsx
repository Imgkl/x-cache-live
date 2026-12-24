import type { Card } from "../types";
import { ExternalLink } from "lucide-react";

export function LinkCard({ card }: { card: Card }) {
  if (!card.href && !card.title) return null;
  const body = (
    <div className={`overflow-hidden rounded-2xl border border-[#eaeaea] bg-white transition hover:border-[#d6d6d6] ${card.large && card.image ? "" : "flex"}`}>
      {card.image && (
        <div className={card.large ? "aspect-[1.9/1] w-full bg-[#f2f2f2]" : "h-24 w-24 shrink-0 bg-[#f2f2f2]"}>
          <img src={card.image} alt="" loading="lazy" className="h-full w-full object-cover" />
        </div>
      )}
      <div className="min-w-0 flex-1 p-3">
        {card.domain && <div className="truncate text-[12px] text-faint">{card.domain.replace(/^www\./, "")}</div>}
        {card.title && <div className="mt-0.5 line-clamp-2 text-[14px] font-medium leading-snug text-ink">{card.title}</div>}
        {card.description && !card.large && (
          <div className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-mute">{card.description}</div>
        )}
        {card.player && (
          <div className="mt-1 inline-flex items-center gap-1 text-[12px] text-mute">
            <ExternalLink size={12} /> Watch
          </div>
        )}
      </div>
    </div>
  );
  return card.href ? (
    <a href={card.href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="mt-4 block">
      {body}
    </a>
  ) : (
    <div className="mt-4">{body}</div>
  );
}
