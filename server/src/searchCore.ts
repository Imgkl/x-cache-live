/** One search for the web app and the MCP: word matching and ranking, in plain TypeScript with no imports, so the browser
 *  runs it over its loaded library (instant) and the server over the same posts for agents.
 *
 *  Words are looked for in the post, a long post's full text, the quote, the link card, alt text, the image description,
 *  tags, folder and author (which weigh differently). They match whole, as a prefix ("anim" → animation), inside a word, or
 *  with one typo; the more of the found word they cover, the better, so "HUD" beats "Hudson". Rare words count for more. */

/** The parts of a post that search reads (the web app's Item and the server's API item both fit). */
export type SearchItem = {
  id: string; saved: number; folder: string | null; tags: string[];
  author: { handle: string; name: string };
  segments: { v: string; href?: string }[];
  media: { alt?: string | null }[];
  card?: { title?: string | null; description?: string | null; domain?: string | null } | null;
  article?: { title?: string; preview?: string } | null;
  quote?: { author: { handle: string; name: string }; segments: { v: string }[] } | null;
  caption?: string | null; fullText?: string | null;
};
const plain = (segs: { v: string }[] = []) => segs.map((s) => s.v).join("");

export const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}+]+/gu, " ").trim();

type Field = { w: number; text: string; words: string[] };
export type Doc<T extends SearchItem = SearchItem> = { item: T; fields: Field[]; handle: string };

const field = (w: number, s: string | null | undefined): Field | null => {
  const text = norm(s || "");
  return text ? { w, text: ` ${text} `, words: text.split(" ") } : null;
};

export function indexItems<T extends SearchItem>(items: T[], folders: { slug: string; name: string }[]): Doc<T>[] {
  const fname = Object.fromEntries(folders.map((f) => [f.slug, f.name]));
  return items.map((it) => {
    const urls = it.segments.filter((s) => s.href).map((s) => s.href!.replace(/^https?:\/\/(www\.)?/, "")).join(" ");
    const body = [plain(it.segments), it.fullText && it.fullText.length > plain(it.segments).length ? it.fullText : ""].join(" ");
    const fields = [
      field(1, `${it.author.handle} ${it.author.name}`),
      field(0.8, [it.card?.title, it.article?.title].filter(Boolean).join(" ")),
      field(0.8, [...it.tags, fname[it.folder ?? ""] ?? ""].join(" ")),
      field(0.7, body),
      field(0.5, it.quote ? `${it.quote.author.handle} ${it.quote.author.name} ${plain(it.quote.segments)}` : ""),
      field(0.5, [it.card?.description, it.card?.domain, it.article?.preview, urls, ...it.media.map((m) => m.alt), it.caption].filter(Boolean).join(" ")),
    ].filter(Boolean) as Field[];
    return { item: it, fields, handle: it.author.handle.toLowerCase() };
  });
}

/** One edit (insert, delete, substitute or swap) apart. */
function near(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === a.length && i === b.length) return true;
  const ra = a.slice(i + 1), rb = b.slice(i + 1);
  return ra === rb || a.slice(i) === rb || ra === b.slice(i) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

/** How well one query word matches one field: 1 for the whole word; less for part of a longer word, by how much it covers. */
function quality(t: string, f: Field) {
  if (f.text.includes(` ${t} `)) return 1;
  if (t.length < 3 || (!f.text.includes(t) && t.length < 5)) return 0; // "ai", "ui": whole words only
  let best = 0;
  for (const w of f.words) {
    const i = w.indexOf(t);
    const q = i >= 0 ? (i === 0 ? 0.85 : 0.5) * (t.length / w.length) ** 2 : t.length >= 5 && near(t, w) ? 0.4 : 0;
    if (q > best) best = q;
  }
  return best;
}
/** A match this good counts as having the word (whole, plural, or most of it). */
const HAS = 0.3;

/** Words that carry no topic ("how do I make…"): left to the meaning search. */
const STOP = new Set("a an and are as at be but by can do does for from get got how i if in into is it its me my of on or our so some that the their them then there these they this to us was we what when where which who why will with you your about any want need find show give things thing stuff something like".split(" "));

/** `score` 0–1ish; `partial`: some words are missing; `share`: how much of the query (rare words count more) it has. */
export type Hit<T extends SearchItem = SearchItem> = { item: T; score: number; partial: boolean; share: number };

/** `hits`: posts with every word, or if there are none, those with most of them. `near`: posts with some of the words,
 *  which only help rank what the meaning search found. */
export function keywordSearch<T extends SearchItem>(docs: Doc<T>[], q: string): { hits: Hit<T>[]; near: Hit<T>[]; words: string[] } {
  // "@name" narrows to that author; everything else is a word to find
  const raw = q.trim().split(/\s+/).filter(Boolean);
  const people = raw.filter((w) => /^@\w/.test(w)).map((w) => w.slice(1).toLowerCase());
  const all = [...new Set(norm(raw.filter((w) => !/^@\w/.test(w)).join(" ")).split(" ").filter((w) => w.length > 1 || /\d/.test(w)))];
  const words = all.filter((w) => !STOP.has(w)).length ? all.filter((w) => !STOP.has(w)) : all;
  if (!words.length && !people.length) return { hits: [], near: [], words: [] };
  const phrase = words.length > 1 ? ` ${words.join(" ")}` : "";
  const pool = people.length ? docs.filter((d) => people.some((p) => d.handle.startsWith(p))) : docs;
  // best match of each word in each post, and how many posts have the word: a word few posts have says more
  const m = pool.map((d) => words.map((t) => { let s = 0, q = 0; for (const f of d.fields) { const x = quality(t, f); if (x * f.w > s) s = x * f.w; if (x > q) q = x; } return { s, q }; }));
  const have = words.map((_, i) => m.reduce((n, x) => n + (x[i].q >= HAS ? 1 : 0), 0));
  const weight = have.map((n) => Math.log(1 + pool.length / (1 + n)));
  const total = weight.reduce((a, b) => a + b, 0) || 1, found = weight.reduce((a, b, i) => a + (have[i] ? b : 0), 0) || 1;
  const full: Hit<T>[] = [], some: Hit<T>[] = [];
  pool.forEach((d, j) => {
    let score = 0, matched = 0, share = 0;
    m[j].forEach((x, i) => { if (x.s) matched++; score += (x.s * weight[i]) / total; if (x.q >= HAS) share += weight[i] / found; });
    if (phrase && d.fields.some((f) => f.text.includes(phrase))) score += 0.5;
    if (matched === words.length) full.push({ item: d.item, score: people.length ? score + 1 : score, partial: false, share: words.length ? share : 1 });
    else if (matched) some.push({ item: d.item, score, partial: true, share });
  });
  const by = (a: Hit<T>, b: Hit<T>) => b.score - a.score || a.item.saved - b.item.saved;
  some.sort(by);
  const most = () => words.length > 2 ? some.filter((h) => h.share * (found / total) >= 0.5) : []; // of the whole query, missing words included
  return { hits: full.length ? full.sort(by) : most(), near: some.filter((h) => h.share > 0), words };
}

export type Rel = { available: boolean; top: number; cut: number; results: { id: string; score: number }[] };
export type Result<T extends SearchItem = SearchItem> = { item: T; score: number; meaning: boolean; words: boolean };

/** One list: closeness in meaning (scaled 0–1 between the cut and the best) plus a boost for matching words. Both
 *  together beat either alone; a post with every word (a name, a tool) ranks high on its own, one with only some of the
 *  words needs half of what makes the query specific. */
export function rankResults<T extends SearchItem>(hits: Hit<T>[], r: Rel | null, items: T[], near: Hit<T>[] = []): Result<T>[] {
  const max = hits[0]?.score || 1;
  if (r?.available && !r.results.length) hits = hits.filter((h) => !h.partial); // nothing close in meaning: "some of the words" is chance
  if (!r?.available || !r.results.length) return hits.map((h) => ({ item: h.item, score: h.score / max, meaning: false, words: true }));
  const span = r.top - r.cut || 1;
  const byId = new Map(items.map((i) => [i.id, i]));
  const m = new Map<string, { item: T; sem: number; kw: number; full: boolean }>();
  for (const x of r.results) { const it = byId.get(x.id); if (it) m.set(x.id, { item: it, sem: Math.max(0, (x.score - r.cut) / span), kw: 0, full: false }); }
  const kw = hits.filter((h) => !h.partial), best = Math.max(kw[0]?.score ?? 0, near[0]?.score ?? 0) || 1;
  for (const h of [...kw, ...near]) {
    const e = m.get(h.item.id) ?? (!h.partial || h.share >= 0.5 ? { item: h.item, sem: 0, kw: 0, full: false } : null);
    if (!e) continue;
    e.kw = (h.score / best) * Math.max(h.share, h.partial ? 0 : 0.3); e.full = !h.partial && h.share > 0.99;
    m.set(h.item.id, e);
  }
  return [...m.values()]
    .map((e) => ({ e, s: 0.6 * e.sem + 0.45 * e.kw + (e.full ? 0.2 : 0) }))
    .sort((a, b) => b.s - a.s || a.e.item.saved - b.e.item.saved)
    .map(({ e, s }) => ({ item: e.item, score: s / 1.25, meaning: e.sem > 0, words: e.kw > 0 }));
}
