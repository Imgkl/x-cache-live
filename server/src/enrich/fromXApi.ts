/**
 * One post from X's API, with its `includes` → the shape normalize() reads. That shape comes from X's embed service,
 * which supplied the previews until X closed it to apps in December 2026.
 */
import type { XIncludes, XMedia, XPost, XUser } from "../x/client.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = any;

const user = (u: XUser): Raw => ({
  name: u.name, screen_name: u.username, profile_image_url_https: u.profile_image_url,
  is_blue_verified: u.verified_type === "blue", verified: !!u.verified,
  verified_type: u.verified_type === "business" ? "Business" : u.verified_type === "government" ? "Government" : null,
  // the API doesn't send the shape; on X the square picture belongs to business accounts
  profile_image_shape: u.verified_type === "business" ? "Square" : "Circle",
});

const media = (m: XMedia): Raw => ({
  type: m.type, media_url_https: m.type === "photo" ? m.url : m.preview_image_url,
  original_info: { width: m.width, height: m.height }, ext_alt_text: m.alt_text ?? null,
  video_info: { duration_millis: m.duration_ms ?? null, variants: (m.variants ?? []).map((v) => ({ content_type: v.content_type, bitrate: v.bit_rate, url: v.url })) },
});

const isMediaLink = (e: Raw) => !!e.media_key || /^pic\.(x|twitter)\.com\//.test(e.display_url ?? "");
const host = (u: string | undefined) => { try { return new URL(u!).hostname.replace(/^(www|m|mobile)\./, ""); } catch { return ""; } };

/** The link card: X shows it for the first link that has one, and only on posts without pictures of their own. */
function card(urls: Raw[]): Raw | undefined {
  const e = urls.find((x) => x.title && !["x.com", "twitter.com"].includes(host(x.unwound_url ?? x.expanded_url)));
  if (!e) return undefined;
  const img = e.images?.[0];
  const image = img?.url ? { image_value: { url: img.url, width: img.width, height: img.height } } : undefined;
  // the API doesn't say which kind of card it is: a wide picture gets the large one, as on X
  const name = /^(youtube\.com|youtu\.be|vimeo\.com)$/.test(host(e.unwound_url ?? e.expanded_url)) ? "player" : image && img.width / img.height >= 1.4 ? "summary_large_image" : "summary";
  return { name, url: e.url, binding_values: { title: { string_value: e.title }, description: { string_value: e.description ?? null }, summary_photo_image_large: image } };
}

/** What a post and a quoted post have in common. */
function body(p: XPost, inc: XIncludes): Raw {
  const urls: Raw[] = p.entities?.urls ?? [];
  const byKey = new Map((inc.media ?? []).map((m) => [m.media_key, m]));
  return {
    id_str: p.id, text: p.text ?? "", created_at: p.created_at,
    entities: { urls: urls.filter((e) => !isMediaLink(e)), media: urls.filter(isMediaLink).map((e) => ({ url: e.url })) },
    mediaDetails: (p.attachments?.media_keys ?? []).map((k) => byKey.get(k)).filter((m): m is XMedia => !!m).map(media).filter((m) => m.media_url_https),
  };
}

/** Null when X didn't say who wrote the post: without that there is nothing to show. */
export function fromXApi(p: XPost, inc: XIncludes): Raw | null {
  const users = new Map((inc.users ?? []).map((u) => [u.id, u]));
  const author = users.get(p.author_id ?? "");
  if (!author) return null;
  const d = body(p, inc);
  const ref = (type: string) => p.referenced_tweets?.find((r) => r.type === type)?.id;

  const quoted = inc.tweets?.find((t) => t.id === ref("quoted"));
  const quotedBy = quoted && users.get(quoted.author_id ?? "");

  const to = p.in_reply_to_user_id;
  const replyTo = to ? users.get(to)?.username ?? p.entities?.mentions?.find((m) => m.id === to)?.username : undefined;

  const cover = p.article?.cover_media ? inc.media?.find((m) => m.media_key === p.article!.cover_media)?.url : undefined;
  const articleId = d.entities.urls.map((e: Raw) => /\/i\/article\/(\d+)/.exec(e.expanded_url ?? "")?.[1]).find(Boolean);

  return {
    ...d, __typename: "Tweet", lang: p.lang, possibly_sensitive: p.possibly_sensitive, user: user(author),
    favorite_count: p.public_metrics?.like_count, conversation_count: p.public_metrics?.reply_count ?? null,
    in_reply_to_screen_name: replyTo, in_reply_to_status_id_str: replyTo ? ref("replied_to") : undefined,
    note_tweet: p.note_tweet,
    card: d.mediaDetails.length ? undefined : card(d.entities.urls),
    article: p.article?.title && articleId
      ? { title: p.article.title, preview_text: p.article.preview_text, rest_id: articleId, cover_media: { media_info: { original_img_url: cover } } } : undefined,
    quoted_tweet: quoted && quotedBy ? { ...body(quoted, inc), user: user(quotedBy) } : undefined,
  };
}
