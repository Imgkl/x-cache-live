/** /p/<id>/<sig>/: someone opened a shared post. They see that post and nothing else until they sign in. */
import { useEffect, useState } from "react";
import type { Folder, Item } from "../types";
import { api, ApiError } from "../lib/api";
import { DetailModal } from "../components/DetailModal";
import { Logo } from "../components/Logo";

export function SharedPostPage({ base }: { base: string }) {
  const [post, setPost] = useState<{ item: Item; folder: Folder | null } | null>(null);
  const [gone, setGone] = useState(false);
  const [open, setOpen] = useState(true);
  useEffect(() => { void api<{ item: Item; folder: Folder | null }>("GET", `${base}/api/post`).then(setPost).catch((e) => setGone(e instanceof ApiError && e.status === 404)); }, [base]);
  // anything past this post (its folder, tags, author, the library) is behind the login; after signing in the post opens there
  const signIn = () => { location.href = post ? `/#open=${encodeURIComponent(post.item.id)}` : "/"; };
  return (
    <div className="min-h-screen bg-white">
      <header className="flex h-16 items-center justify-between px-4 sm:px-8">
        <Logo height={16} className="block text-ink" />
        <button type="button" onClick={signIn} className="h-10 rounded-full bg-ink px-5 text-[14px] font-medium text-white transition hover:bg-black">Sign in</button>
      </header>
      <div className="grid place-items-center px-4 pt-[18vh] text-center">
        <div>
          <div className="text-[18px] font-semibold tracking-[-0.02em] text-ink">{gone ? "This post isn’t shared any more" : "Someone shared a post with you"}</div>
          <p className="mt-1.5 text-[14px] text-mute">{gone ? "It may have been removed from the library." : "Sign in to see the rest of the library."}</p>
          {post && !open && <button type="button" onClick={() => setOpen(true)} className="mt-5 h-10 rounded-full bg-[#f3f3f3] px-5 text-[14px] font-medium text-ink hover:bg-[#e9e9e9]">Show the post</button>}
        </div>
      </div>
      {post && open && (
        <DetailModal item={post.item} folder={post.folder ?? undefined} folders={post.folder ? [post.folder] : []}
          onClose={() => setOpen(false)} onTag={signIn} onFolder={signIn} onAuthor={signIn} />
      )}
    </div>
  );
}
