/** X API v2 calls used by the app (§9.1): bookmarks pages and delete bookmark. */
import type { Ctx } from "../context.js";
import { call, ProviderError } from "../providers/http.js";
import { withXToken } from "./oauth.js";
import { PRICES } from "../classify/cost.js";

export const TWEET_FIELDS = "created_at,author_id,note_tweet,lang,attachments,entities";

/** Asked for only for posts about to be stored: everything needed to show one. X bills each extra it sends like a post. */
const FULL = {
  "tweet.fields": `${TWEET_FIELDS},public_metrics,possibly_sensitive,referenced_tweets,in_reply_to_user_id,article`,
  expansions: "author_id,attachments.media_keys,referenced_tweets.id,referenced_tweets.id.author_id,referenced_tweets.id.attachments.media_keys,article.cover_media",
  "user.fields": "name,username,profile_image_url,verified,verified_type",
  "media.fields": "type,url,preview_image_url,width,height,alt_text,duration_ms,variants",
};

export type XUrl = { url: string; expanded_url?: string; display_url?: string; unwound_url?: string; media_key?: string; title?: string; description?: string; images?: { url: string; width: number; height: number }[] };
export type XPost = {
  id: string; text?: string; created_at?: string; author_id?: string; note_tweet?: { text?: string }; lang?: string;
  attachments?: { media_keys?: string[] }; entities?: { urls?: XUrl[]; mentions?: { id?: string; username: string }[] };
  public_metrics?: { like_count?: number; reply_count?: number }; possibly_sensitive?: boolean; in_reply_to_user_id?: string;
  referenced_tweets?: { type: string; id: string }[]; article?: { title?: string; preview_text?: string; cover_media?: string };
};
export type XUser = { id: string; name: string; username: string; profile_image_url?: string; verified?: boolean; verified_type?: string };
export type XMedia = { media_key: string; type: string; url?: string; preview_image_url?: string; width?: number; height?: number; alt_text?: string; duration_ms?: number; variants?: { content_type: string; bit_rate?: number; url: string }[] };
export type XIncludes = { users?: XUser[]; media?: XMedia[]; tweets?: XPost[] };
export type XPage = { data: XPost[]; includes: XIncludes; meta: { result_count?: number; next_token?: string } };

function userId(ctx: Ctx) {
  const u = ctx.settings.get("x_user");
  if (!u?.id) throw new ProviderError("x", null, "auth", "X not connected. Connect X in Settings");
  return u.id;
}

/** One page of bookmarks. `full` adds authors, media and quoted posts; `again` = already read (and billed) in this run. */
export async function getBookmarksPage(ctx: Ctx, runId: number, maxResults: number, token?: string | null, o: { full?: boolean; again?: boolean } = {}): Promise<XPage> {
  const q = new URLSearchParams({ max_results: String(maxResults), ...(o.full ? FULL : { "tweet.fields": TWEET_FIELDS }) });
  if (token) q.set("pagination_token", token);
  const r = await withXToken(ctx, runId, (at) => call(ctx, {
    provider: "x", endpoint: "GET /2/users/:id/bookmarks", runId, retry429: false,
    url: `${ctx.cfg.bases.xApi}/2/users/${userId(ctx)}/bookmarks?${q}`,
    headers: { Authorization: `Bearer ${at}` },
    meter: (j) => {
      const n = Array.isArray(j?.data) ? j.data.length : 0;
      const extras = Object.values(j?.includes ?? {}).reduce((sum: number, l) => sum + (Array.isArray(l) ? l.length : 0), 0);
      return { units: { resources: n, ...(o.full ? { extras } : {}), ...(o.again ? { again: true } : {}) }, cost: ((o.again ? 0 : n) + extras) * PRICES.x.owned_read_per_resource };
    },
  }));
  const data = Array.isArray(r.json?.data) ? r.json.data : [];
  return { data: data.map((p: XPost) => ({ ...p, id: String(p.id) })), includes: r.json?.includes ?? {}, meta: r.json?.meta ?? {} };
}

/** DELETE /2/users/:id/bookmarks/:tweet_id → {"data":{"bookmarked":false}} (§9.5). */
export async function deleteBookmark(ctx: Ctx, runId: number, tweetId: string) {
  const r = await withXToken(ctx, runId, (at) => call(ctx, {
    provider: "x", endpoint: "DELETE /2/users/:id/bookmarks/:tweet_id", runId, retry429: false, method: "DELETE",
    url: `${ctx.cfg.bases.xApi}/2/users/${userId(ctx)}/bookmarks/${encodeURIComponent(tweetId)}`,
    headers: { Authorization: `Bearer ${at}` },
    meter: () => ({ units: { requests: 1 }, cost: PRICES.x.bookmark_delete_per_request }),
  }));
  if (r.json?.data?.bookmarked !== false) throw new ProviderError("x", r.status, "bad", "X did not confirm the bookmark was removed");
}
