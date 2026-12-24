/** Tool arguments as agents send them: checked, with errors that say what to send instead. */
import { z } from "zod";

export class ToolInputError extends Error {}

const today = () => new Date().toISOString().slice(0, 10);
const blank = (v: unknown) => (v === "" || v === null ? undefined : v);
const int = (min: number, what: string) => z.preprocess((v) => (typeof v === "string" && /^\s*-?\d+\s*$/.test(v) ? Number(v) : blank(v)),
  z.number({ error: `${what} must be a whole number` }).int(`${what} must be a whole number`).min(min, `${what} must be ${min} or more`).optional());
const text = (what: string) => z.preprocess(blank, z.string({ error: `${what} must be text` }).trim().max(500, `${what} is too long (500 characters at most)`).optional());
const realDay = (s: string) => { const d = new Date(s.slice(0, 10) + "T00:00:00Z"); return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === s.slice(0, 10); };
const date = (what: string) => z.preprocess(blank, z.string({ error: `${what} must be a date like ${today()}` }).trim()
  .refine((s) => /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(s) && realDay(s), { error: (i) => `${what} must be a date like ${today()} (today), not "${String(i.input).slice(0, 40)}"` })
  .transform((s) => s.slice(0, 10)).optional());
/** Post ids are longer than a JSON number can hold exactly, so a number is already wrong by the time it gets here. */
const postRef = z.string({ error: (i) => typeof i.input === "number" ? "Send post ids as text in quotes: numbers this long lose digits" : "Each id must be text: a post id or an x.com status URL" }).trim()
  .transform((s, c) => { const id = /^\d{1,25}$/.test(s) ? s : s.match(/status(?:es)?\/(\d+)/)?.[1]; if (!id) { c.addIssue(`"${s.slice(0, 80)}" isn't a post id or an x.com status URL`); return z.NEVER; } return id; });

const filters = { folder: text("folder"), tag: text("tag"), author: text("author"), since: date("since"), until: date("until") };
const page = { limit: int(1, "limit"), offset: int(0, "offset"), pictures: int(0, "pictures") };
const range = <T extends { since?: string; until?: string }>(a: T, c: z.RefinementCtx) => { if (a.since && a.until && a.since > a.until) c.addIssue(`since (${a.since}) is after until (${a.until})`); };

export const schemas = {
  search_bookmarks: z.object({
    query: z.preprocess((v) => (v == null ? "" : v), z.string({ error: "query must be text" }).trim().min(1, "query is missing: say what to look for in plain words").max(500, "query is too long (500 characters at most)")),
    mode: z.preprocess(blank, z.enum(["auto", "keyword", "semantic"], { error: "mode must be auto, keyword or semantic" }).optional()), ...filters, ...page,
  }).superRefine(range),
  recent_bookmarks: z.object({ ...filters, ...page }).superRefine(range),
  get_bookmark: z.object({ id: z.preprocess(blank, postRef.optional()), url: z.preprocess(blank, postRef.optional()), pictures: int(0, "pictures") })
    .superRefine((a, c) => { if (!a.id && !a.url) c.addIssue("Give an id or an x.com status URL"); }),
  get_bookmarks: z.object({ ids: z.preprocess((v) => (typeof v === "string" ? v.split(/[\s,]+/).filter(Boolean) : v), z.array(postRef, { error: "ids must be a list of post ids or x.com status URLs" }).min(1, "ids is empty: give 1 to 25 post ids or x.com status URLs").max(25, "At most 25 posts per call: split the list")), pictures: int(0, "pictures") }),
  list_folders: z.object({}),
  list_tags: z.object({}),
};
export type ToolName = keyof typeof schemas;
export type Args<K extends ToolName> = z.output<(typeof schemas)[K]>;

/** The checked arguments, and the names of any this tool doesn't take. */
export function parseArgs<K extends ToolName>(tool: K, raw: unknown): { args: Args<K>; unknown: string[] } {
  if (raw != null && (typeof raw !== "object" || Array.isArray(raw))) throw new ToolInputError("arguments must be an object");
  const r = schemas[tool].safeParse(raw ?? {});
  if (!r.success) throw new ToolInputError([...new Set(r.error.issues.map((i) => i.message))].join(". ") + ".");
  const known = Object.keys((schemas[tool] as z.ZodObject).shape);
  return { args: r.data as Args<K>, unknown: Object.keys(raw ?? {}).filter((k) => !known.includes(k)) };
}
