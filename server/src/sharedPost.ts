/** Share one post: /p/<id>/<sig>/ shows that post to anyone, signed in or not, for as long as the post is in the library.
 *  The signature (HMAC of the id) only reaches that post's data and its media; everything else still needs the login. */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Ctx } from "./context.js";
import { itemById } from "./api/serialize.js";

function secret(ctx: Ctx) {
  let s = ctx.secrets.getExtra("share_secret");
  if (!s) { s = randomBytes(32).toString("base64url"); ctx.secrets.setExtra("share_secret", s); }
  return s;
}

export const postSig = (ctx: Ctx, id: string) => createHmac("sha256", secret(ctx)).update("post:" + id).digest("base64url").slice(0, 22);

export function sharedPath(ctx: Ctx, id: string) { return `/p/${encodeURIComponent(id)}/${postSig(ctx, id)}/`; }

/** The post behind a link, trimmed to what a visitor may see; null for a bad signature or a post that's gone. */
export function sharedPost(ctx: Ctx, id: string, sig: string) {
  const want = Buffer.from(postSig(ctx, id)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const row = ctx.db.prepare("SELECT status, folder_slug, state FROM items WHERE id=?").get(id) as { status: string; folder_slug: string | null; state: string } | undefined;
  if (!row || row.status === "archived") return null;
  const it = itemById(ctx, id)!;
  const { unbookmarkQueued: _q, ...item } = it as typeof it & { unbookmarkQueued?: boolean };
  const f = row.state !== "to_sort" && row.folder_slug
    ? ctx.db.prepare("SELECT slug, name, hue FROM folders WHERE slug=?").get(row.folder_slug) as { slug: string; name: string; hue: number } | undefined
    : undefined;
  return {
    item: { ...item, saved: 0, isNew: false, unsure: false, decision: null, suggested: null, labelSource: null, removedOnX: false },
    folder: f ? { slug: f.slug, name: f.name, hue: f.hue, description: "", count: 0, design: false, covers: [], tag: null } : null,
  };
}

/** Media a shared post may load: exactly the files its own JSON points at. */
export function sharedMediaAllowed(post: NonNullable<ReturnType<typeof sharedPost>>, rel: string) {
  let ok = false;
  JSON.stringify(post.item, (_k, v) => { if (typeof v === "string" && v === "media/" + rel) ok = true; return v; });
  return ok;
}
