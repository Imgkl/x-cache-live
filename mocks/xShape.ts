/**
 * A raw post in the embed service's shape (mocks/sample.ts) → the same post as X's API v2 sends it, with its `includes`.
 * The shape follows real answers to GET /2/users/:id/bookmarks and /2/tweets, checked on 24 Dec 2026.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = any;
export type Includes = { users: Raw[]; media: Raw[]; tweets: Raw[] };

const uid = (name: string) => name; // the mock's user ids are the handles

const user = (u: Raw) => ({
  id: uid(u.screen_name), name: u.name, username: u.screen_name, profile_image_url: u.profile_image_url_https, verified: !!(u.verified || u.is_blue_verified || u.verified_type),
  verified_type: u.verified_type === "Business" ? "business" : u.verified_type === "Government" ? "government" : u.is_blue_verified || u.verified ? "blue" : "none",
});

function post(d: Raw, inc: Includes): Raw {
  const urls = (d.entities?.urls ?? []).map((e: Raw) => ({ url: e.url, expanded_url: e.expanded_url, display_url: e.display_url }));
  const media_keys = (d.mediaDetails ?? []).map((m: Raw, i: number) => {
    const media_key = `3_${d.id_str}_${i}`;
    const v = m.type === "photo" ? { url: m.media_url_https } : { preview_image_url: m.media_url_https, duration_ms: m.video_info?.duration_millis,
      variants: (m.video_info?.variants ?? []).map((x: Raw) => ({ content_type: x.content_type, url: x.url, ...(x.bitrate != null ? { bit_rate: x.bitrate } : {}) })) };
    inc.media.push({ media_key, type: m.type, width: m.original_info?.width, height: m.original_info?.height, ...(m.ext_alt_text ? { alt_text: m.ext_alt_text } : {}), ...v });
    // one entry per picture, all with the same link, as X sends them
    if (m.url) urls.push({ url: m.url, expanded_url: m.expanded_url, display_url: "pic.x.com/" + m.url.split("/").pop(), media_key });
    return media_key;
  });
  const b = d.card?.binding_values ?? {}, on = urls.find((e: Raw) => e.url === d.card?.url);
  if (on && b.title?.string_value) {
    const img = (b.photo_image_full_size_original ?? b.summary_photo_image_original ?? b.thumbnail_image_original ?? b.player_image_original)?.image_value;
    Object.assign(on, { status: 200, title: b.title.string_value, description: b.description?.string_value, unwound_url: on.expanded_url, ...(img ? { images: [{ url: img.url, width: img.width, height: img.height }, { url: img.url.replace(/name=\w+$/, "name=150x150"), width: 150, height: 150 }] } : {}) });
  }
  inc.users.push(user(d.user));
  return {
    id: d.id_str, text: d.text, created_at: d.created_at, author_id: uid(d.user.screen_name), edit_history_tweet_ids: [d.id_str], lang: d.lang ?? "en", possibly_sensitive: !!d.possibly_sensitive,
    public_metrics: { like_count: d.favorite_count, reply_count: d.conversation_count ?? d.reply_count, retweet_count: 0, quote_count: 0 },
    entities: { urls, mentions: (d.entities?.user_mentions ?? []).map((m: Raw) => ({ id: uid(m.screen_name), username: m.screen_name })) },
    ...(media_keys.length ? { attachments: { media_keys } } : {}),
  };
}

/** `long` = the whole text of a long post (X sends it in note_tweet and cuts `text` short). */
export function apiPost(d: Raw, long: string | null): { post: Raw; includes: Includes } {
  const includes: Includes = { users: [], media: [], tweets: [] };
  const p = post(d, includes);
  if (d.note_tweet) p.note_tweet = { text: long ?? d.text, entities: {} };
  const refs: Raw[] = [];
  if (d.quoted_tweet) { refs.push({ type: "quoted", id: d.quoted_tweet.id_str }); includes.tweets.push(post(d.quoted_tweet, includes)); }
  if (d.in_reply_to_screen_name) {
    const to = d.in_reply_to_screen_name;
    p.in_reply_to_user_id = uid(to);
    if (d.in_reply_to_status_id_str) {
      refs.push({ type: "replied_to", id: d.in_reply_to_status_id_str });
      includes.tweets.push({ id: d.in_reply_to_status_id_str, text: "The post it answers", author_id: uid(to), edit_history_tweet_ids: [d.in_reply_to_status_id_str] });
      if (to !== d.user.screen_name) includes.users.push({ id: uid(to), name: to, username: to, verified: false, verified_type: "none" });
    }
  }
  if (refs.length) p.referenced_tweets = refs;
  if (d.article) {
    const cover = d.article.cover_media?.media_info, media_key = `3_${d.article.rest_id}`;
    p.article = { title: d.article.title, preview_text: d.article.preview_text, plain_text: d.article.preview_text, ...(cover ? { cover_media: media_key } : {}) };
    if (cover) includes.media.push({ media_key, type: "photo", url: cover.original_img_url, width: cover.original_img_width, height: cover.original_img_height });
  }
  return { post: p, includes };
}

/** What a request without `expansions` gets: the asked-for fields and no includes. */
export const bare = ({ id, text, created_at, author_id, note_tweet, lang, attachments, entities, edit_history_tweet_ids }: Raw) => ({ id, text, created_at, author_id, note_tweet, lang, attachments, entities, edit_history_tweet_ids });

/** One list each, nothing twice: as X sends them, and as it bills them. */
export function mergeIncludes(all: Includes[]) {
  const uniq = (l: Raw[], k: string) => [...new Map(l.map((x) => [x[k], x])).values()];
  const out = { users: uniq(all.flatMap((i) => i.users), "id"), media: uniq(all.flatMap((i) => i.media), "media_key"), tweets: uniq(all.flatMap((i) => i.tweets), "id") };
  return Object.fromEntries(Object.entries(out).filter(([, l]) => l.length));
}
