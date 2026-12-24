/** Same-origin JSON API client. Every mutation carries X-XCache: 1 (CSRF guard, §6). */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body?: any) { super(message); }
}

/** On a shared-post page (/p/<id>/<sig>/) its base path, else null. That page reads only its own post. */
export const SHARED_POST: string | null = location.pathname.match(/^\/p\/[\w-]+\/[\w-]+\//)?.[0].slice(0, -1) ?? null;

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["X-XCache"] = "1";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin" });
  if (r.status === 204) return undefined as T;
  const txt = await r.text();
  let j: any = null;
  try { j = txt ? JSON.parse(txt) : null; } catch { /* not json */ }
  // the session ran out (or was signed out elsewhere): back to the sign-in screen
  if (r.status === 401 && j?.error === "auth_required" && !SHARED_POST) { location.reload(); await new Promise(() => {}); }
  if (!r.ok) throw new ApiError(r.status, j?.error ?? "http", j?.message ?? `${r.status} ${r.statusText}`, j);
  return j as T;
}

export type KeyState = { set: boolean; last4: string | null; tested_at: string | null; ok: boolean | null; detail?: string };
export type Progress = { done: number; total: number; stage: string };
export type Status = {
  last_refresh_at: string | null; snapshot_at: string | null;
  running_run: { id: number; kind: string; progress: Progress } | null;
  to_sort_count: number; other_pile_count: number; new_count: number; removed_on_x_count: number; error_count: number;
  keys: { x_client_id: KeyState; x_connected: boolean; openai: KeyState; gemini: KeyState; typesafe: KeyState };
  x_user: { id: string; username: string; name: string } | null;
  policy_mode_effective: "logprobs" | "nologprobs";
  seed_setup: { embedded: number; captioned: number; total: number; images_total: number; done: boolean };
  month_cost_usd: number; budget_monthly_usd: number;
  schedule: { enabled: boolean; hours: number; minutes?: number; last_at?: string | null; cost?: { empty_poll: number; per_new: number; new_per_month: number; new_cost_month: number }; next_at: string | null; paused: null | "budget" | "x_not_connected" | "rate_limited"; budget: number; month_cost: number } | null;
  rate_limited_until: string | null; suggestions_pending: number; version: string;
  /** update 4: queued Unbookmark on X requests; the one-time "folders restored" notice (null once dismissed) */
  unbookmark_queue?: number;
  restore?: { at: string; misc: number; indie: number; user_labels: number; kept_user: number; run_id: number | null } | null;
  /** first-time setup; null once done and for every library that never needed it. `front`: it takes the place of the empty wall */
  setup: null | {
    folders: boolean; skipped: boolean; front: boolean;
    import: null | { run_id: number; status: "running" | "ok" | "partial" | "failed" | "cancelled"; error: string | null; started_at: string; limit: number | null; more: boolean };
  };
};
export type Run = {
  id: number; kind: string; trigger: string; started_at: string; finished_at: string | null; status: string; error: string | null;
  params: any; stats: any; cost_x: number; cost_openai: number; cost_gemini: number; cost_typesafe: number; cost_total: number;
};
export type RunDetail = Run & {
  result: any;
  calls: { provider: string; endpoint: string; http_status: number | null; n: number; avg_ms: number; cost: number; max_attempt: number }[];
  decisions: { item_id: string; outcome: string; final_slug: string | null; confidence: number | null; reasons: string[]; cost_usd: number }[];
};
export type Decision = {
  id: number; created_at: string; outcome: string; final_slug: string | null; confidence: number | null; reasons: string[]; cost_usd: number; policy_version: string;
  rules: any; knn: any; luna: any; jev: any; models: any; taxonomy_version: number;
};

export const usd = (n: number | null | undefined, d = 4) => n == null ? "–" : n === 0 ? "$0" : n < 0.0001 ? "<$0.0001" : `$${n.toFixed(n >= 1 ? 2 : d)}`;

/** "Fri 9 Oct, 1:12 PM IST" in the user's zone. */
export function exactTime(iso: string) {
  const d = new Date(iso);
  const s = d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
  return s.replace(/\s?(am|pm)/i, (m) => " " + m.trim().toUpperCase()).replace(/,(?=[^,]*$)/, ",") + " IST";
}
export function ago(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return "never";
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
export const until = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** update 5: GET /api/credits (server/src/credits/credits.ts). */
export type Credit = {
  provider: "x" | "openai" | "gemini" | "typesafe"; name: string; source: "balance" | "spend" | "tracked";
  balance_usd: number | null; prepaid_usd: number | null; free_usd: number | null; free_grants: { amount: number; expires_at: string | null }[];
  provider_month_usd: number | null; tracked_month_usd: number; tracked_total_usd: number;
  checked_at: string | null; note: string | null; error: string | null; billing_url: string; docs_url: string;
  admin_key?: { set: boolean; last4: string | null };
};
export type Credits = { providers: Credit[]; cached: boolean; next_refresh_at: string };
/** Dollars for people: $23.41, $0.36, $0.0049 (small amounts keep enough digits to not read as $0). */
export const money = (n: number | null | undefined) => n == null ? "–" : n === 0 ? "$0.00" : Math.abs(n) >= 1 ? `$${n.toFixed(2)}` : Math.abs(n) >= 0.01 ? `$${n.toFixed(2)}` : `$${n.toFixed(4)}`;
