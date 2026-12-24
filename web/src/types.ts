export type Seg = { t: "text" | "url" | "mention" | "hashtag"; v: string; href?: string };
export type Media = {
  type: "photo" | "video" | "gif";
  w: number; h: number;
  src: string | null;
  large?: string | null;
  alt?: string | null;
  mp4?: string;
  duration?: number;
};
export type Author = {
  name: string; handle: string;
  avatar: string | null;
  verified: "blue" | "business" | "gov" | null;
  square?: boolean;
};
export type Card = {
  title?: string | null; description?: string | null; domain?: string | null;
  href?: string | null; large?: boolean; player?: boolean; image?: string | null;
  imageRatio?: number | null;
};
export type Item = {
  id: string; url: string; saved: number; folder: string;
  status: "ok" | "unavailable"; reason?: string;
  author: Author; createdAt?: string;
  segments: Seg[]; media: Media[]; counts: { likes?: number; replies?: number };
  lang?: string; sensitive?: boolean; replyTo?: string; parentUrl?: string;
  truncated?: boolean; card?: Card;
  article?: { title?: string; preview?: string; cover?: string | null; href?: string };
  quote?: { id: string; url: string; author: Author; createdAt?: string; segments: Seg[]; media: Media[] };
  tags: string[]; kinds: string[]; year: string;
  tint?: string;
  // live extras (§5.1)
  state?: "filed" | "to_sort" | "confirmed";
  isNew?: boolean; ingestedAt?: string; removedOnX?: boolean;
  decision?: CompactDecision | null; seq?: number; source?: "seed" | "sync";
  suggested?: string | null; caption?: string | null; fullText?: string | null;
  labelSource?: "user" | "taxonomy" | null;
  /** best guess filed, not a confirmed label */
  unsure?: boolean;
  /** update 4: an Unbookmark on X waiting for the current job to finish */
  unbookmarkQueued?: boolean;
};
export type Folder = {
  slug: string; name: string; description: string; count: number; design: boolean; hue: number;
  covers?: string[];
  /** folder-matching tag (update 3): implied for every post in this folder; null when switched off */
  tag?: string | null;
};
export type Data = {
  generatedAt: string; folders: Folder[]; items: Item[]; allCovers?: string[];
  tags: string[]; tagCounts: Record<string, number>;
  /** tags that used to be folders (taxonomy change), shown first in the refine row */
  featuredTags?: string[];
};

/** Live extras added by the server (§5.1). */
export type CompactDecision = { id: number; outcome: "rule" | "auto_filed" | "to_sort" | "error" | "filed_unsure"; confidence: number | null; final: string | null; reasons: string[]; top3?: { slug: string; p: number }[] };
