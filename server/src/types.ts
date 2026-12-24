/** v3 frontend types (web/src/types.ts), mirrored for the server. */
export type Seg = { t: "text" | "url" | "mention" | "hashtag"; v: string; href?: string };
export type Media = {
  type: "photo" | "video" | "gif"; w: number; h: number;
  src: string | null; large?: string | null; alt?: string | null; mp4?: string; duration?: number | null;
};
export type Author = { name: string; handle: string; avatar: string | null; verified: "blue" | "business" | "gov" | null; square?: boolean };
export type Card = {
  title?: string | null; description?: string | null; domain?: string | null; href?: string | null;
  large?: boolean; player?: boolean; image?: string | null; imageRatio?: number | null;
};
export type Item = {
  id: string; url: string; saved: number; folder: string;
  status: "ok" | "unavailable"; reason?: string;
  author: Author; createdAt?: string | null;
  segments: Seg[]; media: Media[]; counts: { likes?: number | null; replies?: number | null };
  lang?: string | null; sensitive?: boolean; replyTo?: string; parentUrl?: string;
  truncated?: boolean; card?: Card;
  article?: { title?: string | null; preview?: string | null; cover?: string | null; href?: string };
  quote?: { id: string; url: string; author: Author; createdAt?: string | null; segments: Seg[]; media: Media[] };
  tags: string[]; kinds: string[]; year: string; tint?: string;
};
export type Folder = { slug: string; name: string; description: string; count: number; design: boolean; hue: number; covers?: string[] };
export type ModelImage = { url: string; kind: string; w: number; h: number; local?: string | null };
/** Item as stored in items.data_json: v3 Item minus folder/saved/tags. */
export type StoredItem = Omit<Item, "folder" | "saved" | "tags">;
