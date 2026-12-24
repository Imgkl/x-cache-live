/** Post text block (§10.2): the canonical text sent to every model. Identical to the cost model's post_block. */
import type { Seg, StoredItem } from "../types.js";

export const MAX_POST_CHARS = 2000;

/** URLs are expanded to their href (cost model seg_text). */
export function segText(segs: Seg[] | undefined): string {
  return (segs || []).map((s) => (s.t === "url" && s.href ? s.href : s.v ?? "")).join("").trim();
}

export function postBlock(it: Pick<StoredItem, "segments" | "author" | "quote" | "card" | "media">, longText?: string | null): string {
  let txt = segText(it.segments);
  if (longText && longText.length > txt.length) txt = longText;
  const a = it.author || ({} as StoredItem["author"]);
  const lines = [`@${a.handle ?? ""} (${a.name ?? ""})`, txt.slice(0, MAX_POST_CHARS)];
  const q = it.quote;
  if (q) lines.push(`[Quoting @${q.author?.handle ?? ""}: ${segText(q.segments).slice(0, 600)}]`);
  const c = it.card;
  // the cost model printed Python's "None" for missing card fields; empty strings are used here (same token count ±1)
  if (c) lines.push(`[Link card: ${c.title ?? ""} - ${c.description ?? ""} (${c.domain ?? ""})]`);
  const alts = (it.media || []).map((m) => m.alt).filter(Boolean) as string[];
  if (alts.length) lines.push("[Image alt text: " + alts.join(" | ").slice(0, 400) + "]");
  return lines.filter((l) => l).join("\n");
}
