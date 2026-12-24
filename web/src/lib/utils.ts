import type { Item, Media, Seg } from "../types";

export function plain(segs: Seg[] = []) {
  return segs.map((s) => s.v).join("");
}

export function relative(iso?: string, now = Date.now()) {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  const d = new Date(t);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, sameYear
    ? { month: "short", day: "numeric" }
    : { month: "short", day: "numeric", year: "numeric" });
}

export function fmt(n?: number) {
  if (n == null) return "";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}K`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function cn(...xs: Array<string | false | null | undefined>) {
  return xs.filter(Boolean).join(" ");
}

export function fmtDur(ms: number) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export type Visual = {
  src: string; w: number; h: number;
  kind: "photo" | "video" | "gif" | "link" | "article" | "quote";
  media?: Media; count: number; domain?: string | null;
};

/** The single image that best represents a bookmark (own media → article → link card → quoted media). */
export function visualOf(i: Item): Visual | null {
  if (i.status !== "ok") return null;
  const m = i.media.find((x) => x.src);
  if (m) return { src: m.src!, w: m.w, h: m.h, kind: m.type, media: m, count: i.media.length };
  if (i.article?.cover) return { src: i.article.cover, w: 2, h: 1, kind: "article", count: 1 };
  if (i.card?.image) {
    const r = i.card.imageRatio || (i.card.large ? 1.91 : 1);
    return { src: i.card.image, w: r, h: 1, kind: "link", count: 1, domain: i.card.domain };
  }
  const q = i.quote?.media?.find((x) => x.src);
  if (q) return { src: q.src!, w: q.w, h: q.h, kind: "quote", media: q, count: i.quote!.media.length };
  return null;
}

/** Media-type facets used by the refinement chips. */
export const KINDS = [
  { id: "photos", label: "Photos" },
  { id: "video", label: "Video" },
  { id: "links", label: "Links" },
  { id: "quotes", label: "Quotes" },
  { id: "text", label: "Text" },
] as const;

const kindCache = new WeakMap<Item, string[]>();
export function kindsOf(i: Item): string[] {
  let k = kindCache.get(i);
  if (k) return k;
  k = [];
  if (i.media.some((m) => m.type === "photo")) k.push("photos");
  if (i.media.some((m) => m.type !== "photo")) k.push("video");
  if (i.card || i.article || i.segments.some((s) => s.t === "url")) k.push("links");
  if (i.quote) k.push("quotes");
  if (!visualOf(i)) k.push("text");
  kindCache.set(i, k);
  return k;
}

/** Tweet text for previews: drop trailing t.co links that only point at the attached media/card. */
export function previewText(item: Item) {
  return plain(item.segments).replace(/\s*https?:\/\/t\.co\/\S+\s*$/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

export function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
