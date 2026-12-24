import type { Item } from "../types";
import { TweetText } from "./TweetText";
import { MediaGrid } from "./MediaGrid";
import { Verified } from "./Verified";
import { relative } from "../lib/utils";

export function QuoteCard({ quote, hideMedia = false }: { quote: NonNullable<Item["quote"]>; hideMedia?: boolean }) {
  return (
    <a
      href={quote.url}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => e.stopPropagation()}
      className="mt-4 block overflow-hidden rounded-2xl border border-[#eaeaea] bg-white p-3.5 transition hover:border-[#d6d6d6]"
    >
      <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[13px]">
        {quote.author.avatar ? (
          <img src={quote.author.avatar} alt="" className={`h-5 w-5 shrink-0 ${quote.author.square ? "rounded-md" : "rounded-full"}`} />
        ) : (
          <span className="h-5 w-5 shrink-0 rounded-full bg-line" />
        )}
        <span className="min-w-0 shrink truncate font-semibold text-ink">{quote.author.name}</span>
        <span className="shrink-0"><Verified kind={quote.author.verified} /></span>
        <span className="min-w-0 shrink-[2] truncate text-faint">@{quote.author.handle}</span>
        {quote.createdAt && <span className="shrink-0 text-faint">· {relative(quote.createdAt)}</span>}
      </div>
      {quote.segments.length > 0 && <TweetText segs={quote.segments} className="mt-1.5 !text-[14px] line-clamp-4" />}
      {!hideMedia && quote.media?.length ? <MediaGrid media={quote.media} compact /> : null}
    </a>
  );
}
