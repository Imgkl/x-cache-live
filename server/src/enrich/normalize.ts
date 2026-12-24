/**
 * Port of enrich/build_data.py (v3): syndication tweet JSON → v3 `Item`.
 * Golden-tested against tests/fixtures/golden.json (test T4).
 * Asset paths are computed exactly like build_data.asset(): media/<kind>/<sha1(url)[:16]>.<ext>.
 */
import { sha1 } from "../util.js";
import type { Author, Card, Item, Media, ModelImage, Seg, StoredItem } from "../types.js";
import { TAGS } from "./tags.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = any;

/** A remote asset to download: remote url → local relative path ("media/img/…"). */
export type Asset = { url: string; rel: string; kind: "img" | "avatars" | "cards" };

export class AssetRegistry {
  map = new Map<string, Asset>();
  add(url: string | null | undefined, kind: Asset["kind"], ext?: string): string | null {
    if (!url) return null;
    const hit = this.map.get(url);
    if (hit) return hit.rel;
    const h = sha1(url).slice(0, 16);
    const last = url.split("/").pop() || "";
    const e = ext || (url.includes("format=webp") ? "webp" : (last.includes(".") ? url.split("?")[0].split(".").pop()! : "jpg"));
    const rel = `media/${kind}/${h}.${e}`;
    this.map.set(url, { url, rel, kind });
    return rel;
  }
}

export function pbsSized(url: string, name = "small", fmt = "webp"): string {
  const base = url.split("?")[0];
  const dot = base.lastIndexOf(".");
  const stem = dot >= 0 ? base.slice(0, dot) : "";
  if (base.startsWith("https://pbs.twimg.com/media/") || base.includes("_video_thumb") || base.includes("/ext_tw_video_thumb/") || base.includes("tweet_video_thumb"))
    return `${stem}?format=${fmt}&name=${name}`;
  return url;
}

function verified(u: Raw): Author["verified"] {
  if (u.verified_type === "Business") return "business";
  if (u.verified_type === "Government") return "gov";
  if (u.is_blue_verified || u.verified) return "blue";
  return null;
}

function authorObj(u: Raw, reg: AssetRegistry): Author {
  const url = (u.profile_image_url_https || "").replace("_normal.", "_x96.");
  return {
    name: u.name || u.screen_name, handle: u.screen_name,
    avatar: reg.add(url, "avatars"), verified: verified(u),
    square: u.profile_image_shape === "Square",
  };
}

const W = "\\p{L}\\p{N}_";
const TOKEN_RE = new RegExp(
  `(https?://t\\.co/[${W}]+)|(?<![${W}@])@([${W}]{1,15})|(?<![${W}&#])#([${W}]*[\\p{L}\\p{Nl}\\p{No}][${W}]*)|(?<![${W}$])\\$([A-Za-z]{1,6})(?![${W}])`,
  "gu",
);

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", hellip: "…", mdash: "—", ndash: "–", copy: "©", reg: "®", trade: "™", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
/** html.unescape for the entities X actually emits (named subset + numeric). */
export function htmlUnescape(s: string): string {
  return s.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/g, (m, g: string) => {
    if (g[0] === "#") {
      const cp = g[1] === "x" || g[1] === "X" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    return NAMED[g] ?? m;
  });
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pyStrip = (s: string, side: "l" | "r") => (side === "l" ? s.replace(/^\s+/u, "") : s.replace(/\s+$/u, ""));

export function segments(d: Raw, stripLeadingMentions = false): Seg[] {
  const text: string = d.text || "";
  const ents = d.entities || {};
  const urlmap = new Map<string, Raw>((ents.urls || []).map((e: Raw) => [e.url, e]));
  const mediaUrls = new Set<string>((ents.media || []).map((e: Raw) => e.url));
  for (const m of d.mediaDetails || []) if (m.url) mediaUrls.add(m.url);
  const segs: Seg[] = [];
  let pos = 0;
  TOKEN_RE.lastIndex = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    const start = m.index!;
    if (start > pos) segs.push({ t: "text", v: text.slice(pos, start) });
    if (m[1]) {
      const u = m[1];
      if (mediaUrls.has(u)) { /* media link: dropped */ }
      else if (urlmap.has(u)) {
        const e = urlmap.get(u);
        const exp = e.expanded_url || u;
        const q = d.quoted_tweet;
        if (q && new RegExp("(x|twitter)\\.com/\\w+/status/" + escapeRe(q.id_str ?? "-")).test(exp)) { /* quote link: rendered as inset */ }
        else segs.push({ t: "url", v: e.display_url || exp, href: exp });
      } else segs.push({ t: "url", v: u, href: u });
    } else if (m[2]) segs.push({ t: "mention", v: "@" + m[2], href: `https://x.com/${m[2]}` });
    else if (m[3]) segs.push({ t: "hashtag", v: "#" + m[3], href: `https://x.com/hashtag/${m[3]}` });
    else if (m[4]) segs.push({ t: "hashtag", v: "$" + m[4], href: `https://x.com/search?q=%24${m[4]}` });
    pos = start + m[0].length;
  }
  if (pos < text.length) segs.push({ t: "text", v: text.slice(pos) });
  let out: Seg[] = [];
  for (const s of segs) {
    if (s.t === "text") s.v = htmlUnescape(s.v);
    const last = out[out.length - 1];
    if (last && s.t === "text" && last.t === "text") last.v += s.v;
    else out.push(s);
  }
  if (stripLeadingMentions) {
    while (out.length && (out[0].t === "mention" || (out[0].t === "text" && !out[0].v.trim()))) out.shift();
  }
  if (out.length && out[0].t === "text") out[0].v = pyStrip(out[0].v, "l");
  if (out.length && out[out.length - 1].t === "text") out[out.length - 1].v = pyStrip(out[out.length - 1].v, "r");
  out = out.filter((s) => !(s.t === "text" && s.v === ""));
  return out;
}

export const plain = (segs: Seg[] = []) => segs.map((s) => s.v).join("");

export function mediaList(d: Raw, reg: AssetRegistry): Media[] {
  const out: Media[] = [];
  for (const m of d.mediaDetails || []) {
    const t = m.type;
    const w = (m.original_info || {}).width || 1;
    const h = (m.original_info || {}).height || 1;
    const src: string = m.media_url_https;
    const item: Media = {
      type: t === "photo" ? "photo" : t === "animated_gif" ? "gif" : "video",
      w, h, src: reg.add(pbsSized(src, "small"), "img"),
      large: src.includes("pbs.twimg.com") ? pbsSized(src, "large", "jpg") : src,
      alt: m.ext_alt_text ?? null,
    };
    if (item.type !== "photo") {
      const vs = ((m.video_info || {}).variants || []).filter((v: Raw) => v.content_type === "video/mp4");
      vs.sort((a: Raw, b: Raw) => (a.bitrate || 0) - (b.bitrate || 0));
      if (vs.length) {
        const pick = item.type === "gif" ? vs[0] : (vs.find((v: Raw) => (v.bitrate || 0) >= 700000 && (v.bitrate || 0) <= 2500000) ?? vs[vs.length - 1]);
        item.mp4 = pick.url;
      }
      item.duration = (m.video_info || {}).duration_millis ?? null;
    }
    out.push(item);
  }
  return out;
}

function bv(card: Raw, ...keys: string[]): Raw {
  const b = card.binding_values || {};
  for (const k of keys) {
    const v = b[k];
    if (!v) continue;
    if ("string_value" in v) return v.string_value;
    if ("image_value" in v) return v.image_value;
  }
  return null;
}

/** Returns the v3 card plus the remote card image url (for model images, §10.3). */
export function cardObj(d: Raw, reg: AssetRegistry): { card: Card; imageUrl: string | null; w?: number; h?: number } | null {
  const c = d.card;
  if (!c) return null;
  const name: string = c.name || "";
  const ents = (d.entities || {}).urls || [];
  const href: string | null = ents.find((e: Raw) => e.url === c.url)?.expanded_url ?? null;
  if (name === "unified_card") {
    try {
      const u = JSON.parse(bv(c, "unified_card"));
      const det = (Object.values(u.component_objects || {}) as Raw[]).find((o) => o.type === "details")?.data ?? {};
      const br = (Object.values(u.destination_objects || {}) as Raw[]).find((o) => o.type === "browser")?.data ?? {};
      const me = (Object.values(u.media_entities || {})[0] as Raw) ?? {};
      const img: string | undefined = me.media_url_https;
      return {
        card: {
          title: (det.title ?? {}).content ?? null, domain: (det.subtitle ?? {}).content ?? null,
          description: null, href: (br.url_data ?? {}).url ?? null, large: true,
          image: img ? reg.add(pbsSized(img, "small"), "img") : null,
        },
        imageUrl: img ? pbsSized(img, "large", "jpg") : null,
        w: me.original_info?.width, h: me.original_info?.height,
      };
    } catch { return null; }
  }
  const large = name === "summary_large_image" || name === "player";
  const img = bv(c, "summary_photo_image_large", "player_image_large", "thumbnail_image_large", "photo_image_full_size_large", "thumbnail_image");
  const imgUrl: string | null = img && typeof img === "object" ? img.url ?? null : null;
  const big = bv(c, "photo_image_full_size_original", "summary_photo_image_original", "thumbnail_image_original", "player_image_original");
  return {
    card: {
      title: bv(c, "title"), description: bv(c, "description"),
      domain: bv(c, "vanity_url", "domain") || ((href || "").replace(/^https?:\/\/(www\.)?/, "").split("/")[0] || null),
      href: href || bv(c, "card_url"), large, player: name === "player",
      image: imgUrl ? reg.add(imgUrl, "cards", "jpg") : null,
      imageRatio: img && typeof img === "object" && img.height ? img.width / img.height : null,
    },
    imageUrl: (big && typeof big === "object" && big.url) || imgUrl,
    w: (big && big.width) || (img && img.width), h: (big && big.height) || (img && img.height),
  };
}

/** The minimal bookmark record we have from X's payload (or the seed jsonl). */
export type BookmarkRecord = { id: string; url?: string; author?: string; name?: string; text?: string; date?: string | null };

export type Normalized = { item: StoredItem; tags: string[]; modelImages: ModelImage[]; assets: AssetRegistry; noteText?: string };

const TAG_RES = TAGS.map(([label, pats]) => [label, pats.map((p) => pyRePattern(p))] as const);
import { pyRe } from "./pyre.js";
function pyRePattern(p: string) { return pyRe(p, "i"); }

export function tagsFor(it: Pick<Item, "segments" | "quote" | "card" | "article">): string[] {
  const txt = plain(it.segments);
  const hay = [txt, plain(it.quote?.segments || []), it.card?.title || "", it.card?.domain || "", it.article?.title || ""].join(" ")
    + " " + it.segments.map((s) => s.href ?? "").join(" ");
  return TAG_RES.filter(([, res]) => res.some((r) => r.test(hay))).map(([l]) => l);
}

export function kindsFor(it: Pick<Item, "media" | "quote" | "card" | "article" | "segments">): string[] {
  const kinds = new Set([...it.media.map((m) => m.type), ...(it.quote?.media || []).map((m) => m.type)]);
  const k: string[] = [];
  if (kinds.has("photo")) k.push("images");
  if (kinds.has("video") || kinds.has("gif")) k.push("video");
  if (it.card || it.article || it.segments.some((s) => s.t === "url")) k.push("links");
  if (!k.length) k.push("text");
  return k;
}

/** Model images (§10.3): own media (poster for video/GIF), then quoted media, then the link-card image. Cap 6. */
export function modelImagesFor(it: Pick<Item, "media" | "quote">, card: { imageUrl: string | null; w?: number; h?: number } | null): ModelImage[] {
  const out: ModelImage[] = [];
  for (const m of it.media) if (m.large) out.push({ url: m.large, kind: m.type, w: m.w, h: m.h });
  for (const m of it.quote?.media || []) if (m.large) out.push({ url: m.large, kind: "quote-" + m.type, w: m.w, h: m.h });
  if (card?.imageUrl) out.push({ url: card.imageUrl, kind: "card", w: card.w || 0, h: card.h || 0 });
  return out.slice(0, 6);
}

/** Normalise one syndication response (or an unavailable placeholder) into a stored item. */
export function normalize(rec: BookmarkRecord, d: Raw | null): Normalized {
  const reg = new AssetRegistry();
  const tid = rec.id;
  const url = rec.url || `https://x.com/${rec.author || d?.user?.screen_name || "i"}/status/${tid}`;
  let item: StoredItem;
  let cardInfo: ReturnType<typeof cardObj> = null;
  if (!d || d.__typename !== "Tweet") {
    let reason: string = d?.tombstone?.text?.text
      || ({ NotFound: "Post not found (deleted or private)", Missing: "Not fetched" } as Record<string, string>)[d?.__typename ?? "Missing"]
      || "Unavailable";
    reason = reason.replace(/\s*Learn more\.?$/, "");
    item = {
      id: tid, url, status: "unavailable", reason,
      author: { name: rec.name || rec.author || "", handle: rec.author || "", avatar: null, verified: null },
      createdAt: rec.date ?? null, segments: [{ t: "text", v: rec.text || "" }], media: [], counts: {},
      kinds: [], year: "",
    } as StoredItem;
  } else {
    const isReply = !!d.in_reply_to_screen_name;
    const segs = segments(d, isReply);
    const it: StoredItem = {
      id: tid, url, status: "ok", author: authorObj(d.user, reg), createdAt: d.created_at ?? null,
      segments: segs, media: mediaList(d, reg),
      counts: { likes: d.favorite_count ?? null, replies: "conversation_count" in d ? d.conversation_count : (d.reply_count ?? null) },
      lang: d.lang ?? null, sensitive: !!d.possibly_sensitive, kinds: [], year: "",
    } as StoredItem;
    if (isReply) it.replyTo = d.in_reply_to_screen_name;
    if (d.in_reply_to_status_id_str) it.parentUrl = `https://x.com/${d.in_reply_to_screen_name}/status/${d.in_reply_to_status_id_str}`;
    if (d.note_tweet) it.truncated = true;
    cardInfo = cardObj(d, reg);
    if (cardInfo && (cardInfo.card.title || cardInfo.card.image)) it.card = cardInfo.card; else cardInfo = null;
    if (d.article) {
      const a = d.article;
      const cov = a.cover_media?.media_info?.original_img_url;
      it.article = { title: a.title ?? null, preview: a.preview_text ?? null, cover: cov ? reg.add(pbsSized(cov, "small"), "img") : null, href: `https://x.com/i/article/${a.rest_id}` };
    }
    const q = d.quoted_tweet;
    if (q && q.user) {
      it.quote = {
        id: q.id_str, url: `https://x.com/${q.user.screen_name}/status/${q.id_str}`,
        author: authorObj(q.user, reg), createdAt: q.created_at ?? null, segments: segments(q), media: mediaList(q, reg),
      };
    }
    item = it;
  }
  const tags = tagsFor(item as Item);
  item.kinds = kindsFor(item as Item);
  item.year = (item.createdAt || "").slice(0, 4);
  return { item, tags, modelImages: item.status === "ok" ? modelImagesFor(item as Item, cardInfo) : [], assets: reg };
}

/** Null-out local asset paths whose download failed, like build_data.scrub(). */
export function scrub(o: unknown, missing: Set<string>): void {
  if (Array.isArray(o)) { for (const v of o) scrub(v, missing); return; }
  if (o && typeof o === "object") {
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "string" && missing.has(v)) (o as Record<string, unknown>)[k] = null;
      else scrub(v, missing);
    }
  }
}
