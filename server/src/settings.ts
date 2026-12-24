import type { DB } from "./db/index.js";

export type Thresholds = { luna_min_p: number; jev_min_p: number; knn_min_share: number; knn_k: number; examples_n: number };
export type KeyName = "x" | "openai" | "gemini" | "typesafe";
export type KeyStatus = { tested_at: string | null; ok: boolean | null; detail?: string };

/** Non-secret settings (spec §4.1) plus a few bookkeeping keys. Keys never live here (§14). */
export const DEFAULTS = {
  last_refresh_at: null as string | null,
  x_user: null as { id: string; username: string; name: string } | null,
  thresholds: { luna_min_p: 0.85, jev_min_p: 0.8, knn_min_share: 0.5, knn_k: 10, examples_n: 5 } as Thresholds,
  policy_mode: "auto" as "auto" | "logprobs" | "nologprobs",
  logprobs_supported: null as boolean | null,
  decision_model: "gpt-6-luna" as string,
  /** v1 = one-letter Luna decision (spec §11.4); v2 = judge: images, filing guide, author history, owner's examples */
  decision_engine: "v1" as "v1" | "v2",
  decision_reasoning: "none" as "none" | "low" | "medium",
  decision_images: false,
  decision_guide: true,
  decision_user_examples: true,
  decision_author_history: true,
  luna_image_detail: "high" as "high" | "low",
  embedding_dim: 768,
  embedding_variant: "plain" as "plain" | "prefix" | "average",
  schedule_hours: 0,
  /** scheduled Refresh interval in minutes (0 = off); null = not set yet, then schedule_hours × 60 applies */
  schedule_minutes: null as number | null,
  taxonomy_version: 1,
  budget_monthly_usd: 5,
  seed_setup: { embedded: 0, captioned: 0, done: false } as { embedded: number; captioned: number; done: boolean; total?: number; images_total?: number },
  // bookkeeping (not in §4.1 but non-secret)
  /** when an imported library was saved from X (null: nothing was imported) */
  snapshot_at: null as string | null,
  key_status: {} as Partial<Record<KeyName, KeyStatus>>,
  data_rev: 0,
  tag_order: [] as string[],
  all_covers: [] as string[],
  diagnostics: {} as Record<string, { at: string; ok: boolean; detail: string }>,
  latest_eval: null as null | { run_id: number; dir: string; at: string },
  rate_limited_until: null as string | null,
  /** e.g. https://pi.tailnet.ts.net, used for the X callback when the request comes in on that host */
  public_base_url: "" as string,
  /** tags created by an applied taxonomy change (former folders); Jev asks a yes/no question for each */
  converted_tags: [] as { key: string; label: string; criteria: string; from: string; replaces?: string[] }[],
  /** a tag from Jev's yes/no answer is applied at or above this probability */
  tag_min_p: 0.6,
  /** file a best guess with an Unsure mark, or leave disagreements in To sort */
  unsure_mode: "to_sort" as "file_best_guess" | "to_sort",
  /** rules written from Teach answers (Settings shows them; the guide's "Learned from you" section is generated from this) */
  learned_rules: [] as { at: string; pair: string; rule: string; ids: string[] }[],
  /** when each boundary was last learned; only answers given after that are asked about again */
  learned_pairs: {} as Record<string, string>,
  learn_model: "gpt-6-sol" as string,
  /** the Teach set (#teach): fuzzy posts picked to cover every unclear boundary; null until first opened */
  teach_set: null as null | { created_at: string; items: { id: string; current: string; alt: string; reason: string | null; source: "unsure" | "judge_vs_you"; pair: string }[] },
  /** update-3 one-time tag upgrade (seed tag names → folder tag names, tags for moves already made) */
  tags_upgrade: 0,
  /** update-4 one-time taxonomy restore (Misc + Indie tools / apps back as folders); null until it has run */
  taxonomy_restore: null as null | RestoreState,
  /** first-time setup, open on a new install until its first import is dismissed; null = done, or never needed */
  setup: null as null | { folders: boolean; skipped: boolean },
};
export type RestoreState = {
  status: "applied" | "skipped" | "undone"; at: string; reason?: string; change_id?: number; run_id?: number;
  misc?: number; indie?: number; user_labels?: number; kept_user?: number; from_version?: number; to_version?: number; backup?: string | null;
  dismissed?: boolean; described?: string[];
  pre?: { folders: unknown[]; converted_tags: unknown; tag_order: string[] };
};
export type SettingsShape = typeof DEFAULTS;
export type SettingKey = keyof SettingsShape;

export class Settings {
  constructor(private db: DB) {}
  get<K extends SettingKey>(k: K): SettingsShape[K] {
    const row = this.db.prepare("SELECT value_json FROM settings WHERE key=?").get(k) as { value_json: string } | undefined;
    if (!row) return structuredClone(DEFAULTS[k]);
    try { return JSON.parse(row.value_json); } catch { return structuredClone(DEFAULTS[k]); }
  }
  set<K extends SettingKey>(k: K, v: SettingsShape[K]) {
    this.db.prepare("INSERT INTO settings(key, value_json) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json")
      .run(k, JSON.stringify(v));
  }
  /** Bump the data revision used as the /api/data ETag. */
  touch() { this.set("data_rev", (this.get("data_rev") || 0) + 1); }
  all(): SettingsShape {
    const out = structuredClone(DEFAULTS) as Record<string, unknown>;
    for (const r of this.db.prepare("SELECT key, value_json FROM settings").all() as { key: string; value_json: string }[]) {
      try { out[r.key] = JSON.parse(r.value_json); } catch { /* keep default */ }
    }
    return out as SettingsShape;
  }
  effectivePolicyMode(): "logprobs" | "nologprobs" {
    const m = this.get("policy_mode");
    if (m === "auto") return this.get("logprobs_supported") === false ? "nologprobs" : "logprobs";
    return m;
  }
}
