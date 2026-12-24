/** The search engine itself is shared with the server (MCP): server/src/searchCore.ts. Here: showing where a post matched. */
import type { Item } from "../types";
import { plain } from "./utils";

export { indexItems, keywordSearch, norm, rankResults } from "../../../server/src/searchCore";
export type { Rel } from "../../../server/src/searchCore";
export type Result = import("../../../server/src/searchCore").Result<Item>;

const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Where a query word shows in text: at a word start ("anim" in "animation"); short words ("ai") only as whole words. */
export const wordPattern = (words: string[]) => words.length ? new RegExp(words.map((w) => w.length < 3 ? `(?<![\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])` : `(?<![\\p{L}\\p{N}])${esc(w)}`).join("|"), "iu") : null;

/** The best line of a post to show for a query: the first text that contains a query word, trimmed around it. */
export function snippetFor(it: Item, words: string[], len = 150) {
  const texts = [plain(it.segments), it.fullText || "", it.quote ? plain(it.quote.segments) : "", it.card?.title || "", it.card?.description || "", it.caption || ""];
  const re = wordPattern(words);
  for (const t of re ? texts : []) {
    const i = t.search(re!);
    if (i >= 0) return i < 60 ? t.slice(0, len) + (t.length > len ? "…" : "") : "…" + t.slice(i - 40, i - 40 + len) + (t.length > i - 40 + len ? "…" : "");
  }
  const t = texts.find(Boolean) || "";
  return t.slice(0, len) + (t.length > len ? "…" : "");
}
