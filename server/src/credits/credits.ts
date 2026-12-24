/**
 * update 5: real API credits per provider (Activity › Credits).
 *
 * What each provider exposes (official docs, checked 2026-10-09):
 * - X: GET /2/usage/credits returns the payer's developer-platform balance in USD (total/prepaid/free + free grants).
 *   Auth: OAuth2 user token or app bearer (api.x.com/2/openapi.json, docs.x.com/x-api/usage/get-usage-credits).
 *   We use the user token X-Cache already holds; no new scope is needed.
 * - OpenAI: no balance endpoint. GET /v1/organization/costs returns billed spend per day, but only with an
 *   *admin* key (developers.openai.com/api/reference/.../usage/methods/costs). Optional; a normal key can't read it.
 * - Gemini: no balance or spend endpoint for API keys; the Prepay balance is only shown in AI Studio › Billing
 *   (ai.google.dev/gemini-api/docs/billing).
 * - TypeSafe: the public API has only POST /v1/systemone and GET /v1/models (api.typesafe.ai/openapi.json).
 *
 * Where the provider can't tell us, the card shows X-Cache's own measured spend (api_calls), labelled as such.
 * Keys never leave the server; results are cached for 10 minutes.
 */
import type { Ctx } from "../context.js";
import { call, ProviderError } from "../providers/http.js";
import { accessToken } from "../x/oauth.js";

export type CreditProvider = "x" | "openai" | "gemini" | "typesafe";
export const CREDIT_PROVIDERS: CreditProvider[] = ["x", "openai", "gemini", "typesafe"];
export const CACHE_MS = 10 * 60 * 1000;
/** A forced refresh is still throttled, so mashing the button can't hammer the providers. */
export const MIN_REFRESH_MS = 30 * 1000;

export type CreditInfo = {
  provider: CreditProvider;
  name: string;
  /** "balance": the provider reported a balance; "spend": the provider reported this month's spend; "tracked": only X-Cache's own tally. */
  source: "balance" | "spend" | "tracked";
  balance_usd: number | null;
  prepaid_usd: number | null;
  free_usd: number | null;
  free_grants: { amount: number; expires_at: string | null }[];
  /** OpenAI Costs API: billed this calendar month (UTC), whole organisation. */
  provider_month_usd: number | null;
  tracked_month_usd: number;
  tracked_total_usd: number;
  checked_at: string | null;
  /** why the provider value is missing, in plain words (never contains a key) */
  note: string | null;
  error: string | null;
  billing_url: string;
  docs_url: string;
  /** OpenAI only: whether the optional admin key is saved */
  admin_key?: { set: boolean; last4: string | null };
};

const META: Record<CreditProvider, { name: string; billing: string; docs: string }> = {
  x: { name: "X", billing: "https://console.x.com", docs: "https://docs.x.com/x-api/usage/get-usage-credits" },
  openai: { name: "OpenAI", billing: "https://platform.openai.com/settings/organization/billing/overview", docs: "https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs/" },
  gemini: { name: "Gemini", billing: "https://aistudio.google.com/billing", docs: "https://ai.google.dev/gemini-api/docs/billing" },
  typesafe: { name: "TypeSafe", billing: "https://console.typesafe.ai", docs: "https://docs.typesafe.ai/api" },
};

type Cache = { at: number; data: Map<CreditProvider, CreditInfo>; forcedAt: number; inflight: Promise<CreditInfo[]> | null };
const caches = new WeakMap<Ctx, Cache>();
const cacheOf = (ctx: Ctx) => { let c = caches.get(ctx); if (!c) { c = { at: 0, data: new Map(), forcedAt: 0, inflight: null }; caches.set(ctx, c); } return c; };

const monthStartUtc = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

/** X-Cache's own measured spend for a provider (api_calls.cost_usd), this month (local, like the budget) and all time. */
export function tracked(ctx: Ctx, p: CreditProvider, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const m = ctx.db.prepare("SELECT COALESCE(SUM(cost_usd),0) c FROM api_calls WHERE provider=? AND created_at >= ?").get(p, start) as { c: number };
  const t = ctx.db.prepare("SELECT COALESCE(SUM(cost_usd),0) c FROM api_calls WHERE provider=?").get(p) as { c: number };
  return { month: r4(m.c), total: r4(t.c) };
}

function base(ctx: Ctx, p: CreditProvider): CreditInfo {
  const tr = tracked(ctx, p);
  return {
    provider: p, name: META[p].name, source: "tracked", balance_usd: null, prepaid_usd: null, free_usd: null, free_grants: [],
    provider_month_usd: null, tracked_month_usd: tr.month, tracked_total_usd: tr.total, checked_at: null, note: null, error: null,
    billing_url: META[p].billing, docs_url: META[p].docs,
  };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const plain = (e: unknown) => (e instanceof ProviderError ? e.message : (e as Error)?.message || "request failed").slice(0, 160);

async function xCredits(ctx: Ctx): Promise<CreditInfo> {
  const out = base(ctx, "x");
  out.checked_at = new Date().toISOString();
  if (!ctx.secrets.tokens()?.access_token) { out.note = "Connect X in Settings to read your balance."; return out; }
  try {
    const at = await accessToken(ctx, null);
    // 4xx answers are returned, not thrown: a credits check must never disconnect X or retry-refresh tokens
    const r = await call(ctx, {
      provider: "x", endpoint: "GET /2/usage/credits", url: `${ctx.cfg.bases.xApi}/2/usage/credits`, runId: null,
      headers: { Authorization: `Bearer ${at}` }, retry429: false, maxAttempts: 2, passStatuses: [400, 401, 403, 404, 429],
      meter: () => ({ units: { requests: 1 }, cost: 0 }),
    });
    const d = r.json?.data;
    const total = num(d?.total_balance);
    if (r.status !== 200 || total == null) {
      out.error = r.status === 200 ? "X answered without a balance" : `X didn't share the balance (HTTP ${r.status})`;
      out.note = "Showing what X-Cache measured instead.";
      return out;
    }
    out.source = "balance";
    out.balance_usd = total;
    out.prepaid_usd = num(d.prepaid_balance);
    out.free_usd = num(d.free_balance);
    out.free_grants = Array.isArray(d.free_grants) ? d.free_grants.map((g: any) => ({ amount: num(g?.amount) ?? 0, expires_at: typeof g?.expires_at === "string" ? g.expires_at : null })) : [];
    return out;
  } catch (e) {
    out.error = plain(e);
    out.note = "Showing what X-Cache measured instead.";
    return out;
  }
}

async function openaiCredits(ctx: Ctx, now = new Date()): Promise<CreditInfo> {
  const out = base(ctx, "openai");
  const key = ctx.secrets.getExtra("openai_admin_key");
  out.admin_key = { set: !!key, last4: key ? key.slice(-4) : null };
  if (!key) { out.note = "OpenAI has no balance API. Add an optional admin key to see this month's billed spend."; return out; }
  out.checked_at = now.toISOString();
  try {
    const start = Math.floor(monthStartUtc(now).getTime() / 1000);
    let total = 0, page: string | null = null;
    for (let i = 0; i < 4; i++) {
      const q = new URLSearchParams({ start_time: String(start), bucket_width: "1d", limit: "31" });
      if (page) q.set("page", page);
      const r = await call(ctx, {
        provider: "openai", endpoint: "GET /v1/organization/costs", url: `${ctx.cfg.bases.openai}/v1/organization/costs?${q}`, runId: null,
        headers: { Authorization: `Bearer ${key}` }, maxAttempts: 2, passStatuses: [400, 401, 403, 404],
        meter: () => ({ units: { requests: 1 }, cost: 0 }),
      });
      if (r.status !== 200) {
        out.error = r.status === 401 || r.status === 403 ? `OpenAI rejected the admin key (HTTP ${r.status})` : `OpenAI costs unavailable (HTTP ${r.status})`;
        out.note = "Showing what X-Cache measured instead.";
        return out;
      }
      for (const b of Array.isArray(r.json?.data) ? r.json.data : []) for (const x of Array.isArray(b?.results) ? b.results : []) total += num(x?.amount?.value) ?? 0;
      page = r.json?.has_more && typeof r.json?.next_page === "string" ? r.json.next_page : null;
      if (!page) break;
    }
    out.source = "spend";
    out.provider_month_usd = r4(total);
    out.note = "Billed this month across your whole OpenAI organisation (OpenAI has no balance API).";
    return out;
  } catch (e) {
    out.error = plain(e);
    out.note = "Showing what X-Cache measured instead.";
    return out;
  }
}

function trackedOnly(ctx: Ctx, p: "gemini" | "typesafe"): CreditInfo {
  const out = base(ctx, p);
  out.note = p === "gemini" ? "Google doesn't offer a balance API for Gemini keys; your Prepay balance is in AI Studio › Billing."
    : "TypeSafe's API has no balance endpoint; check the console.";
  return out;
}

async function fetchAll(ctx: Ctx): Promise<CreditInfo[]> {
  const [x, oa] = await Promise.all([xCredits(ctx), openaiCredits(ctx)]);
  return [x, oa, trackedOnly(ctx, "gemini"), trackedOnly(ctx, "typesafe")];
}

/** Cached for 10 minutes. force=true refetches unless the last forced fetch was under 30 s ago. Tracked numbers are always live. */
export async function getCredits(ctx: Ctx, force = false): Promise<{ providers: CreditInfo[]; cached: boolean; next_refresh_at: string }> {
  const c = cacheOf(ctx);
  const now = Date.now();
  const fresh = c.at && now - c.at < CACHE_MS;
  const throttled = now - c.forcedAt < MIN_REFRESH_MS;
  let cached = true;
  if (!fresh || (force && !throttled)) {
    if (force) c.forcedAt = now;
    if (!c.inflight) c.inflight = fetchAll(ctx).finally(() => { c.inflight = null; });
    const list = await c.inflight;
    c.data = new Map(list.map((x) => [x.provider, x]));
    c.at = Date.now();
    cached = false;
  }
  // provider numbers from the cache, X-Cache's own tally recomputed every time
  const providers = CREDIT_PROVIDERS.map((p) => {
    const v = c.data.get(p)!;
    const tr = tracked(ctx, p);
    const key = p === "openai" ? ctx.secrets.getExtra("openai_admin_key") : undefined;
    return { ...v, tracked_month_usd: tr.month, tracked_total_usd: tr.total, ...(p === "openai" ? { admin_key: { set: !!key, last4: key ? key.slice(-4) : null } } : {}) };
  });
  return { providers, cached, next_refresh_at: new Date(c.at + CACHE_MS).toISOString() };
}

export function invalidateCredits(ctx: Ctx) { const c = cacheOf(ctx); c.at = 0; c.forcedAt = 0; }
