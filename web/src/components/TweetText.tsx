import type { Seg } from "../types";

export function TweetText({ segs, className = "" }: { segs: Seg[]; className?: string }) {
  return (
    <p className={`tweet-text whitespace-pre-wrap break-words text-[15px] leading-[1.45] text-ink ${className}`}>
      {segs.map((s, i) =>
        s.t === "text" ? (
          <span key={i}>{s.v}</span>
        ) : (
          <a key={i} href={s.href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
            {s.v}
          </a>
        ),
      )}
    </p>
  );
}
