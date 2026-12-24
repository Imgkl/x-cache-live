/**
 * The made-up library the tests, the mock server and the end-to-end run use: 620 posts by invented people, always the same.
 * Raw posts have the shape X's embed service used (mocks/xShape.ts turns them into X's API shape). Built once into a temp folder
 * as a bundle the app can import (SEED_DIR). By hand: npm run sample -- /some/folder
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { normalize } from "../server/src/enrich/normalize.js";
import { TAGS } from "../server/src/enrich/tags.js";
import { readTaxonomyYaml } from "../server/src/taxonomy.js";
import { seeded } from "../server/src/util.js";
import { FIRST_NAMES, MORE, SAYINGS, TOPICS } from "./sampleText.js";

const ROOT = path.resolve(import.meta.dirname, "..");
/** The 20 folders the sample is sorted in, and the rules the tests start with. */
export const SAMPLE_CONFIG = path.join(ROOT, "mocks", "config");
export const SAMPLE_SIZE = Object.values(TOPICS).reduce((n, t) => n + t.n, 0);
const GENERATED = "2026-10-07T07:42:00.000Z";

export const sampleId = (i: number) => String(1900000000000000000n + BigInt(i));
type Sample = { id: string; folder: string; raw: any; rec: { id: string; url: string; author: string; name: string; text: string; date: string } };

const SIZES: [number, number][] = [[1200, 675], [1080, 1350], [1080, 1080], [1600, 900], [900, 1600], [1179, 2556], [2048, 1152]];
const people = FIRST_NAMES.flatMap((f) => [{ name: `${f} Demo`, handle: `${f.toLowerCase()}_demo` }, { name: `${f} B. Demo`, handle: `${f.toLowerCase()}b_demo` }]);
const user = (p: (typeof people)[number]) => {
  const n = people.indexOf(p);
  return { id_str: String(5000 + n), name: p.name, screen_name: p.handle, is_blue_verified: n % 3 === 0, verified: false, profile_image_shape: n % 17 === 5 ? "Square" : "Circle",
    ...(n % 17 === 5 ? { verified_type: "Business" } : {}), profile_image_url_https: `https://pbs.twimg.com/profile_images/${5000 + n}/sample${n}_normal.jpg` };
};

/** Media `k` of post `i`: a photo, a video or a GIF, with the t.co link X puts at the end of the text. */
function media(i: number, k: number, type: "photo" | "video" | "animated_gif", id: string, handle: string) {
  const [width, height] = type === "photo" ? SIZES[(i + k) % SIZES.length] : SIZES[i % 2 ? 0 : 4];
  const base = { type, url: `https://t.co/sm${i}m`, expanded_url: `https://x.com/${handle}/status/${id}/${type === "photo" ? "photo" : "video"}/1`, display_url: `pic.x.com/sm${i}m`, original_info: { width, height } };
  if (type === "photo") return { ...base, media_url_https: `https://pbs.twimg.com/media/SAMPLE${i}p${k}.jpg`, ...(i % 9 === 0 ? { ext_alt_text: `Picture ${k + 1} of sample post ${i}` } : {}) };
  if (type === "animated_gif") return { ...base, media_url_https: `https://pbs.twimg.com/tweet_video_thumb/SAMPLE${i}g.jpg`, video_info: { variants: [{ bitrate: 0, content_type: "video/mp4", url: `https://video.twimg.com/tweet_video/SAMPLE${i}g.mp4` }] } };
  const v = (kbps: number, size: string) => ({ bitrate: kbps * 1000, content_type: "video/mp4", url: `https://video.twimg.com/ext_tw_video/${id}/pu/vid/avc1/${size}/SAMPLE${i}.mp4` });
  return { ...base, media_url_https: `https://pbs.twimg.com/ext_tw_video_thumb/${id}/pu/img/SAMPLE${i}v.jpg`,
    video_info: { duration_millis: 4000 + ((i * 731) % 56000), variants: [{ content_type: "application/x-mpegURL", url: `https://video.twimg.com/ext_tw_video/${id}/pu/pl/SAMPLE${i}.m3u8` }, v(2176, "1280x720"), v(256, "480x270"), v(832, "640x360")] } };
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const when = (i: number, rnd: () => number) => new Date(Date.parse(GENERATED) - (i + rnd() * 3) * 1.55 * 86400_000).toISOString().replace(/\.\d+Z$/, ".000Z"); // newest saves first, back to early 2024

/** Every post, newest save first. */
export function samplePosts(): Sample[] {
  const slots = Object.entries(TOPICS).flatMap(([folder, t]) => Array.from({ length: t.n }, (_, r) => ({ folder, r, at: seeded(`slot:${folder}:${r}`)() }))).sort((a, b) => a.at - b.at);
  const folders = Object.keys(TOPICS);
  return slots.map(({ folder, r }, i) => {
    const rnd = seeded("post:" + i), t = TOPICS[folder], f = folders.indexOf(folder), id = sampleId(SAMPLE_SIZE - i);
    // seven people per folder, the first ones post most; the palettes all come from one or two; every 14th post is by someone who writes about everything
    const who = i % 14 === 9 ? people.length - 1 - (i % 5) : (f * 6 + (folder === "color-palettes" ? (r % 5 ? 0 : 1) : Math.floor(rnd() ** 2 * 6))) % (people.length - 5);
    const p = people[who], thing = t.things[r % t.things.length], say = SAYINGS[Math.floor(r / t.things.length) % SAYINGS.length];
    const created_at = when(i, rnd), date = created_at;
    const lead = cap(say(thing));
    const kind = rnd(), links: any[] = [], mediaDetails: any[] = [];
    const slug = thing.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24).replace(/-$/, "");
    const long = i % 7 === 3;
    let text = lead;
    if (long) { const from = Math.floor(rnd() * MORE.length); text += "\n\n" + Array.from({ length: 5 }, (_, k) => MORE[(from + k) % MORE.length]).join(" "); }
    const extra: any = {};
    const article = i % 200 === 60; // an article post is only its link
    if (article) {
      links.push({ url: `https://t.co/sm${i}a`, expanded_url: `https://x.com/i/article/${id}`, display_url: "x.com/i/article/" + id.slice(0, 8) + "…" });
      text = links[0].url;
      extra.article = { rest_id: id, title: cap(thing) + ", in full", preview_text: MORE[i % MORE.length], cover_media: { media_info: { original_img_url: `https://pbs.twimg.com/media/SAMPLE${i}a.jpg`, original_img_width: 1500, original_img_height: 600 } } };
    }
    const hasLink = !!t.link && !article && (kind < 0.12 || kind > 0.72 || (folder === "open-source" && kind < 0.6));
    if (hasLink) {
      const expanded_url = t.link!.startsWith("https://pub.dev") ? t.link + slug.replace(/-/g, "_") : t.link + slug;
      links.push({ url: `https://t.co/sm${i}l`, expanded_url, display_url: expanded_url.replace("https://", "").slice(0, 32) });
      text += (long ? "\n\n" : " ") + links[0].url;
    }
    if (i % 23 === 4) text += " #buildinpublic";
    if (i % 41 === 7) text += " &amp; thanks @" + people[(who + 3) % people.length].handle;
    if (article) { /* no pictures of its own */ } else if (kind < 0.12) {
      const large = i % 4 !== 0, pic = (name: string, width: number, height: number) => ({ type: "IMAGE", image_value: { url: `https://pbs.twimg.com/card_img/${id}/SAMPLE${i}?format=jpg&name=${name}`, width, height } });
      extra.card = { name: large ? "summary_large_image" : "summary", url: links[0]?.url ?? `https://t.co/sm${i}l`, binding_values: {
        title: { type: "STRING", string_value: cap(thing) }, description: { type: "STRING", string_value: "A page about " + thing + "." }, vanity_url: { type: "STRING", string_value: new URL(t.link ?? "https://example.com").hostname },
        ...(large ? { summary_photo_image_large: pic("800x419", 800, 419), summary_photo_image_original: pic("orig", 1200, 630) } : { thumbnail_image: pic("144x144", 144, 144), thumbnail_image_original: pic("orig", 400, 400) }) } };
      if (!links.length) delete extra.card;
    } else if (kind < 0.62) {
      const n = i % 11 === 0 ? 4 : i % 13 === 0 ? 2 : 1;
      for (let k = 0; k < n; k++) mediaDetails.push(media(i, k, "photo", id, p.handle));
    } else if (kind < 0.88) mediaDetails.push(media(i, 0, i % 25 === 0 ? "animated_gif" : "video", id, p.handle));
    if (mediaDetails.length) text += " " + mediaDetails[0].url;
    if (i % 7 === 5) {
      const q = people[(who + 20) % people.length], qid = String(1800000000000000000n + BigInt(i)), qm = i % 3 ? [media(10000 + i, 0, "photo", qid, q.handle)] : [];
      extra.quoted_tweet = { id_str: qid, user: user(q), created_at: when(i + 4, rnd), text: `Working on ${t.things[(r + 3) % t.things.length]}.${qm.length ? " " + qm[0].url : ""}`, entities: { urls: [] }, mediaDetails: qm };
      text += ` https://t.co/sm${i}q`;
      links.push({ url: `https://t.co/sm${i}q`, expanded_url: `https://x.com/${q.handle}/status/${qid}`, display_url: `x.com/${q.handle}/stat…` });
    }
    if (i % 9 === 2) {
      const to = people[(who + 11) % people.length];
      Object.assign(extra, { in_reply_to_screen_name: to.handle, in_reply_to_status_id_str: String(1700000000000000000n + BigInt(i)) });
      text = `@${to.handle} ${text}`;
    }
    const rec = { id, url: `https://x.com/${p.handle}/status/${id}`, author: p.handle, name: p.name, text, date };
    if (GONE.includes(i)) return { id, folder, rec, raw: { __typename: "TweetTombstone", tombstone: i === GONE[2] ? {} : { text: { text: "This Post is from an account that no longer exists. Learn more" } } } };
    // X cuts a long post short in `text` and marks it; links and pictures past the cut are gone from the text
    if (long) { extra.note_tweet = { id: "note" + i }; text = text.slice(0, 276).replace(/\s\S*$/, "") + "…"; }
    return { id, folder, rec, raw: { __typename: "Tweet", id_str: id, lang: "en", possibly_sensitive: false, created_at, favorite_count: Math.floor(rnd() ** 3 * 9000), conversation_count: Math.floor(rnd() ** 3 * 300),
      text, entities: { urls: links.filter((l) => text.includes(l.url)) }, user: user(p), ...(mediaDetails.length ? { mediaDetails } : {}), ...extra } };
  });
}
/** Posts X no longer has. */
const GONE = [140, 333, 500];

/** Seven shapes in eight colours; the sample's pictures are copies of these. */
async function drawings() {
  const out: { file: Buffer; tint: string; w: number; h: number }[] = [];
  for (const [w, h] of SIZES) for (let c = 0; c < 8; c++) {
    const W = 480, H = Math.round((W * h) / w), hue = c * 45, rnd = seeded(`draw:${w}x${h}:${c}`);
    const dots = Array.from({ length: 6 }, () => `<circle cx="${Math.round(rnd() * W)}" cy="${Math.round(rnd() * H)}" r="${Math.round(20 + rnd() * 90)}" fill="hsl(${Math.round(hue + rnd() * 60)},60%,${Math.round(45 + rnd() * 35)}%)" fill-opacity=".8"/>`).join("");
    const file = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="hsl(${hue},45%,88%)"/>${dots}</svg>`)).webp({ quality: 70 }).toBuffer();
    const { channels } = await sharp(file).removeAlpha().stats();
    out.push({ file, w, h, tint: "#" + channels.slice(0, 3).map((x) => Math.round(x.mean).toString(16).padStart(2, "0")).join("") });
  }
  return out;
}

/** Writes the bundle: bookmarks.json, the long texts, the model images, the raw posts and the pictures. */
export async function buildSample(dir: string) {
  const pics = await drawings(), tax = readTaxonomyYaml(path.join(SAMPLE_CONFIG, "taxonomy.yaml"));
  for (const k of ["img", "avatars", "cards"]) fs.mkdirSync(path.join(dir, "media", k), { recursive: true });
  const pick = (rel: string, w = 0, h = 0) => { const same = pics.filter((p) => p.w === w && p.h === h), from = same.length ? same : pics.slice(16, 24); return from[parseInt(rel.replace(/^.*\/([0-9a-f]{6}).*$/, "$1"), 16) % from.length]; };
  const items: any[] = [], raws: Record<string, any> = {}, modelImages: Record<string, unknown> = {}, texts: string[] = [], counts = new Map<string, number>();
  samplePosts().forEach(({ id, folder, raw, rec }, saved) => {
    const n = normalize(rec, raw), it: any = n.item, dims = new Map([...it.media ?? [], ...it.quote?.media ?? []].map((m: any) => [m.src, m]));
    let tint: string | undefined;
    for (const a of n.assets.map.values()) {
      const m = dims.get(a.rel), p = pick(a.rel, m?.w, m?.h);
      fs.writeFileSync(path.join(dir, a.rel), p.file);
      if (a.kind !== "avatars") tint ??= p.tint;
    }
    if (tint) it.tint = tint;
    for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    items.push({ ...it, tags: n.tags, folder, saved });
    raws[id] = raw; modelImages[id] = n.modelImages; texts.push(JSON.stringify(rec));
  });
  // as the app shows them: tags used three times or more
  const tags = TAGS.map(([l]) => l).filter((l) => (counts.get(l) ?? 0) >= 3).sort((a, b) => counts.get(b)! - counts.get(a)!), keep = new Set(tags);
  for (const it of items) it.tags = it.tags.filter((t: string) => keep.has(t));
  const per = (slug: string) => items.filter((i) => i.folder === slug), cover = (l: any[]) => l.flatMap((i) => i.media.map((m: any) => m.src)).slice(0, 3);
  const folders = tax.map((f, i) => ({ slug: f.slug, name: f.name, description: f.description, count: per(f.slug).length, design: f.design, hue: f.hue, covers: cover(per(f.slug)), i }))
    .sort((a, b) => (a.slug === "misc" ? 1 : 0) - (b.slug === "misc" ? 1 : 0) || b.count - a.count || a.i - b.i).map(({ i: _, ...f }) => f);
  const write = (f: string, v: unknown) => fs.writeFileSync(path.join(dir, f), typeof v === "string" ? v : JSON.stringify(v));
  write("bookmarks.json", { generatedAt: GENERATED, folders, items, tags, tagCounts: Object.fromEntries(tags.map((t) => [t, counts.get(t)])), allCovers: cover(items) });
  write("x-bookmarks-full.jsonl", texts.join("\n") + "\n");
  write("model-images.json", modelImages);
  write("raw.json", raws);
}

const KEY = (() => {
  const h = crypto.createHash("sha1");
  for (const f of ["mocks/sample.ts", "mocks/sampleText.ts", "mocks/config/taxonomy.yaml", "server/src/enrich/normalize.ts", "server/src/enrich/tags.ts"]) h.update(fs.readFileSync(path.join(ROOT, f)));
  return h.digest("hex").slice(0, 10);
})();
/** Where the sample is once `sampleDir()` has run. */
export const SAMPLE_DIR = path.join(os.tmpdir(), `xcache-sample-${KEY}`);

export async function sampleDir(): Promise<string> {
  if (fs.existsSync(path.join(SAMPLE_DIR, "raw.json"))) return SAMPLE_DIR;
  // built aside and renamed into place, so processes running side by side never see a half-built one
  const build = fs.mkdtempSync(SAMPLE_DIR + "-build-");
  await buildSample(build);
  try { fs.renameSync(build, SAMPLE_DIR); }
  catch (e) { if (!fs.existsSync(path.join(SAMPLE_DIR, "raw.json"))) throw e; fs.rmSync(build, { recursive: true, force: true }); }
  return SAMPLE_DIR;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const to = process.argv[2];
  if (to) { fs.mkdirSync(to, { recursive: true }); await buildSample(path.resolve(to)); }
  console.log(to ? path.resolve(to) : await sampleDir());
}
