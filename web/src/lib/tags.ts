/** Folder-matching tags (update 3). A post's folder implies that folder's tag, so filtering by "Animation" shows the
 *  Animations / motion folder plus posts filed elsewhere that carry the Animation tag. Pure helpers (unit-tested). */
type Tagged = { folder: string; tags: string[]; state?: string };
type WithTag = { slug: string; tag?: string | null };

export type FolderTagMap = Record<string, string | null | undefined>;
export const folderTagMap = (folders: WithTag[]): FolderTagMap => Object.fromEntries(folders.map((f) => [f.slug, f.tag ?? null]));

/** The post's own folder tag (null while it waits in To sort). */
export function impliedTag(i: Tagged, map: FolderTagMap): string | null {
  if (i.state === "to_sort" || i.folder === "to-sort") return null;
  return map[i.folder] ?? null;
}

/** Stored tags plus the implied folder tag, without duplicates. */
export function effectiveTags(i: Tagged, map: FolderTagMap): string[] {
  const own = impliedTag(i, map);
  return own && !i.tags.includes(own) ? [own, ...i.tags] : i.tags;
}

/** Tags to show on a post: stored tags minus the one its folder already says. */
export const shownTags = (i: Tagged, map: FolderTagMap) => { const own = impliedTag(i, map); return i.tags.filter((t) => t !== own); };

export const matchesTags = (i: Tagged, wanted: string[], map: FolderTagMap) => !wanted.length || effectiveTags(i, map).some((t) => wanted.includes(t));

/** Chip row: hide a chip that just repeats the single selected folder. */
export function visibleTagChips(top: string[], selectedFolders: string[], map: FolderTagMap, active: string[] = []) {
  const hide = selectedFolders.length === 1 ? map[selectedFolders[0]] : null;
  return top.filter((t) => t !== hide || active.includes(t));
}
