/**
 * Reads chosen bookmarks again, this time with everything needed to show them: author, pictures, quoted post.
 * X bills each thing it sends (about 3 extra per post), so posts that aren't wanted are stepped over with a bare read:
 * they were billed a moment ago, and X bills the same post once a day.
 */
import type { Ctx } from "../context.js";
import { fromXApi } from "../enrich/fromXApi.js";
import { getBookmarksPage, type XPost } from "./client.js";

export type FullPost = { post: XPost; raw: unknown };
/** What the first reading saw: each page's start and its post ids, in X's order. */
export type ReadPage = { token: string | null; ids: string[] };

/** Unwanted posts in between that cost less than stepping over them (two more requests). */
const SMALL_GAP = 3;
const MOST = 100;

export async function readFull(ctx: Ctx, runId: number, pages: ReadPage[], want: Set<string>): Promise<Map<string, FullPost>> {
  const out = new Map<string, FullPost>();
  let rest = pages.flatMap((p) => p.ids.map((id, i) => ({ id, start: i === 0 ? p.token : undefined })));
  let token: string | null = null;
  let stuck = 0;
  for (;;) {
    let first = rest.findIndex((r) => want.has(r.id));
    if (first < 0) return out;
    // start from the nearest page we already have the address of
    const page = rest.slice(0, first + 1).findLastIndex((r) => r.start !== undefined);
    if (page >= 0) { token = rest[page].start!; rest = rest.slice(page); first -= page; }
    const skip = first > SMALL_GAP;
    let n = first;
    if (!skip) {
      let last = first;
      for (let i = first + 1; i < Math.min(rest.length, MOST) && i - last <= SMALL_GAP + 1; i++) if (want.has(rest[i].id)) last = i;
      n = last + 1;
    }
    const r = await getBookmarksPage(ctx, runId, Math.min(n, MOST), token, { full: !skip, again: true });
    if (!skip) for (const post of r.data) if (want.has(post.id)) { const raw = fromXApi(post, r.includes); if (raw) out.set(post.id, { post, raw }); }
    // go on after the last post X sent. It can send fewer than asked, or one more if something was just bookmarked.
    const sent = new Set(r.data.map((p) => p.id));
    const at = rest.findLastIndex((x) => sent.has(x.id));
    rest = rest.slice(at + 1);
    token = r.meta.next_token ?? null;
    if (!token || (at < 0 && ++stuck > 2)) return out;
  }
}
