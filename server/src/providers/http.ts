/**
 * Provider fetch wrapper (§11): timeouts, retries with backoff (429/5xx/529/network; 1-2-4-8 s + jitter,
 * honouring retry-after), one api_calls row per attempt (never bodies, headers or keys), and cost accounting.
 */
import type { Ctx } from "../context.js";
import { nowIso, round7, sleep } from "../util.js";

/** "syndication" is what the database has always called requests to X's picture server. */
export type Provider = "x" | "openai" | "gemini" | "typesafe" | "syndication";

export class ProviderError extends Error {
  constructor(
    public provider: Provider,
    public status: number | null,
    public kind: "auth" | "credit" | "rate" | "down" | "bad" | "notfound",
    message: string,
    public resetAt?: string,
  ) { super(message); }
}

/** Errors that will hit every following post too (key rejected or missing, account out of credit): the run stops. */
export const stopsRun = (e: unknown): e is ProviderError => e instanceof ProviderError && (e.kind === "auth" || e.kind === "credit");

const NAMES: Record<Provider, string> = { x: "X", openai: "OpenAI", gemini: "Gemini", typesafe: "TypeSafe", syndication: "X pictures" };
export const providerName = (p: Provider) => NAMES[p];

export type CallOpts = {
  provider: Provider;
  endpoint: string;               // label stored in api_calls, e.g. "GET /2/users/:id/bookmarks"
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  runId?: number | null;
  /** 429 handling: X stops the run (§9.1); everyone else retries. */
  retry429?: boolean;
  maxAttempts?: number;
  /** compute units + cost from a successful response */
  meter?: (json: any, res: Response) => { units: Record<string, unknown>; cost: number };
  /** parse body as JSON (default) or return raw bytes */
  raw?: boolean;
  /** statuses to return to the caller instead of throwing */
  passStatuses?: number[];
};

export type CallResult = { status: number; json: any; bytes?: Buffer; headers: Headers; cost: number };

function retryAfterMs(res: Response): number | null {
  const ra = res.headers.get("retry-after");
  if (ra) {
    const n = Number(ra);
    if (Number.isFinite(n)) return n * 1000;
    const t = Date.parse(ra);
    if (Number.isFinite(t)) return Math.max(0, t - Date.now());
  }
  return null;
}

export async function call(ctx: Ctx, o: CallOpts): Promise<CallResult> {
  const reuse = ctx.answers && typeof o.body === "string" ? ctx.answers.key(o.provider, o.url, o.body) : null;
  const known = reuse ? ctx.answers!.get(reuse) : null;
  if (known) return { status: 200, json: known, headers: new Headers(), cost: 0 };
  const max = o.maxAttempts ?? 4;
  let lastErr: ProviderError | null = null;
  for (let attempt = 1; attempt <= max; attempt++) {
    const t0 = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ctx.cfg.timeoutMs);
    let res: Response | null = null;
    let netErr: unknown = null;
    try {
      res = await fetch(o.url, { method: o.method || "GET", headers: o.headers, body: o.body as any, signal: ac.signal });
    } catch (e) { netErr = e; }
    const ms = Date.now() - t0;
    if (!res) {
      clearTimeout(timer);
      record(ctx, o, null, ms, attempt, {}, 0);
      lastErr = new ProviderError(o.provider, null, "down", `${NAMES[o.provider]} unreachable (${ac.signal.aborted ? "timeout" : (netErr as Error)?.message || "network error"})`);
      if (attempt < max) { await backoff(ctx, attempt, null); continue; }
      throw lastErr;
    }
    // read the body inside the timeout window
    let bytes: Buffer | undefined, json: any = null, parseErr = false;
    try {
      const ab = await res.arrayBuffer();
      bytes = Buffer.from(ab);
      if (!o.raw && bytes.length) { try { json = JSON.parse(bytes.toString("utf8")); } catch { parseErr = true; } }
    } catch (e) {
      clearTimeout(timer);
      record(ctx, o, res.status, Date.now() - t0, attempt, {}, 0);
      lastErr = new ProviderError(o.provider, res.status, "down", `${NAMES[o.provider]} response interrupted (${ac.signal.aborted ? "timeout" : (e as Error).message})`);
      if (attempt < max) { await backoff(ctx, attempt, null); continue; }
      throw lastErr;
    }
    clearTimeout(timer);
    const st = res.status;
    if (st >= 200 && st < 300) {
      if (parseErr) {
        record(ctx, o, st, ms, attempt, { error: "malformed_json" }, 0);
        lastErr = new ProviderError(o.provider, st, "bad", `${NAMES[o.provider]} returned malformed JSON`);
        if (attempt < max) { await backoff(ctx, attempt, null); continue; }
        throw lastErr;
      }
      let units: Record<string, unknown> = {}, cost = 0;
      if (o.meter) { const m = o.meter(json, res); units = m.units; cost = round7(m.cost); }
      record(ctx, o, st, ms, attempt, units, cost);
      if (reuse) ctx.answers!.put(reuse, json);
      return { status: st, json, bytes: o.raw ? bytes : undefined, headers: res.headers, cost };
    }
    record(ctx, o, st, ms, attempt, {}, 0);
    if (o.passStatuses?.includes(st)) return { status: st, json, headers: res.headers, cost: 0 };
    const msg = errMessage(json) || res.statusText || "error";
    if (st === 401 || st === 403) throw new ProviderError(o.provider, st, "auth", `${NAMES[o.provider]} key rejected (HTTP ${st})`);
    if (st === 402 || outOfQuota(json)) throw new ProviderError(o.provider, st, "credit", `${NAMES[o.provider]} is out of credit. Top it up, then run this again`);
    if (st === 404) throw new ProviderError(o.provider, st, "notfound", `${NAMES[o.provider]} HTTP 404: ${msg}`);
    if (st === 429 && o.retry429 === false) {
      const reset = Number(res.headers.get("x-rate-limit-reset"));
      const resetAt = Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : undefined;
      throw new ProviderError(o.provider, st, "rate", `${NAMES[o.provider]} rate limit`, resetAt);
    }
    const retryable = st === 429 || st === 529 || st >= 500;
    lastErr = new ProviderError(o.provider, st, st === 429 ? "rate" : retryable ? "down" : "bad", `${NAMES[o.provider]} unavailable (HTTP ${st})${retryable ? "" : ": " + msg}`);
    if (retryable && attempt < max) { await backoff(ctx, attempt, retryAfterMs(res)); continue; }
    throw lastErr;
  }
  throw lastErr ?? new ProviderError(o.provider, null, "down", "unknown error");
}

/** OpenAI reports an empty balance as a 429; waiting doesn't help, so it isn't a rate limit. */
const outOfQuota = (json: any) => json?.error?.code === "insufficient_quota" || json?.error?.type === "insufficient_quota";

function errMessage(json: any): string {
  if (!json) return "";
  const e = json.error ?? json.detail ?? json.message ?? json.title;
  if (typeof e === "string") return e.slice(0, 200);
  if (e && typeof e.message === "string") return e.message.slice(0, 200);
  return "";
}

async function backoff(ctx: Ctx, attempt: number, retryAfter: number | null) {
  const base = ctx.cfg.retryBaseMs * 2 ** (attempt - 1);
  const jitter = Math.random() * ctx.cfg.retryBaseMs * 0.25;
  const wait = retryAfter != null ? Math.min(ctx.cfg.retryAfterMaxMs, Math.max(retryAfter, base)) : base + jitter;
  await sleep(wait);
}

function record(ctx: Ctx, o: CallOpts, status: number | null, ms: number, attempt: number, units: Record<string, unknown>, cost: number) {
  ctx.db.prepare("INSERT INTO api_calls (run_id, provider, endpoint, http_status, ms, attempt, units_json, cost_usd, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(o.runId ?? null, o.provider, o.endpoint, status, ms, attempt, JSON.stringify(units), cost, nowIso());
  if (cost && o.runId) {
    const col = o.provider === "x" ? "cost_x" : o.provider === "openai" ? "cost_openai" : o.provider === "gemini" ? "cost_gemini" : o.provider === "typesafe" ? "cost_typesafe" : null;
    if (col) ctx.db.prepare(`UPDATE runs SET ${col} = round(${col} + ?, 7) WHERE id=?`).run(cost, o.runId);
  }
}
