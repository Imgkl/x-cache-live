/** X OAuth 2.0 Authorization Code + PKCE, public client (spec §8). */
import crypto from "node:crypto";
import type { Ctx } from "../context.js";
import { b64url } from "../util.js";
import { call, ProviderError } from "../providers/http.js";
import type { XTokens } from "../secrets.js";

export const SCOPES = "tweet.read users.read bookmark.read bookmark.write offline.access";
const STATE_TTL = 10 * 60 * 1000;

export function startAuth(ctx: Ctx, origin: string, back: "setup" | "settings" = "settings"): string {
  const clientId = ctx.secrets.get("x_client_id");
  if (!clientId) throw new ProviderError("x", null, "auth", "Add your X Client ID first");
  const redirectUri = origin + "/auth/x/callback";
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const state = b64url(crypto.randomBytes(24));
  const now = Date.now();
  for (const [k, v] of ctx.oauthStates) if (now - v.created > STATE_TTL) ctx.oauthStates.delete(k);
  ctx.oauthStates.set(state, { verifier, redirectUri, created: now, back });
  const q = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: SCOPES,
    state, code_challenge: challenge, code_challenge_method: "S256",
  });
  return `${ctx.cfg.bases.xAuth}/i/oauth2/authorize?${q.toString().replace(/\+/g, "%20")}`;
}

function tokensFrom(json: any): XTokens {
  if (!json?.access_token) throw new ProviderError("x", 200, "bad", "X token response had no access_token");
  return {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expires_at: new Date(Date.now() + (Number(json.expires_in) || 7200) * 1000).toISOString(),
    scope: json.scope,
  };
}

export async function handleCallback(ctx: Ctx, code: string, state: string, runId: number | null) {
  const st = ctx.oauthStates.get(state);
  if (!st || Date.now() - st.created > STATE_TTL) throw new ProviderError("x", 400, "bad", "state mismatch");
  ctx.oauthStates.delete(state);
  const clientId = ctx.secrets.get("x_client_id")!;
  // exchange immediately: X allows 30 s (§8)
  const r = await call(ctx, {
    provider: "x", endpoint: "POST /2/oauth2/token", url: `${ctx.cfg.bases.xApi}/2/oauth2/token`, method: "POST", runId,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, grant_type: "authorization_code", client_id: clientId, redirect_uri: st.redirectUri, code_verifier: st.verifier }).toString(),
    maxAttempts: 1,
  });
  const prev = ctx.secrets.tokens();
  const t = tokensFrom(r.json);
  if (!t.refresh_token && prev?.refresh_token) t.refresh_token = prev.refresh_token;
  ctx.secrets.setTokens(t);
  const me = await getMe(ctx, runId);
  ctx.settings.set("x_user", me);
  setKeyStatus(ctx, "x", true, `@${me.username} connected`);
  return me;
}

export function setKeyStatus(ctx: Ctx, key: "x" | "openai" | "gemini" | "typesafe", ok: boolean | null, detail = "") {
  const ks = ctx.settings.get("key_status");
  ks[key] = { tested_at: new Date().toISOString(), ok, detail };
  ctx.settings.set("key_status", ks);
}

/** Returns a valid access token, refreshing when it expires within 5 minutes (§8). */
const inflight = new WeakMap<object, Promise<string>>();

/** Valid access token, refreshing when < 5 min remain. Concurrent callers share one refresh (tokens rotate). */
export async function accessToken(ctx: Ctx, runId: number | null, force = false): Promise<string> {
  const p = inflight.get(ctx);
  if (p) return p;
  const q = accessTokenInner(ctx, runId, force).finally(() => inflight.delete(ctx));
  inflight.set(ctx, q);
  return q;
}

async function accessTokenInner(ctx: Ctx, runId: number | null, force: boolean): Promise<string> {
  const t = ctx.secrets.tokens();
  if (!t?.access_token) throw new ProviderError("x", null, "auth", "X not connected. Connect X in Settings");
  if (!force && Date.parse(t.expires_at) - Date.now() > 5 * 60 * 1000) return t.access_token;
  if (!t.refresh_token) { markDisconnected(ctx); throw new ProviderError("x", 401, "auth", "Reconnect X in Settings (no refresh token)"); }
  try {
    const r = await call(ctx, {
      provider: "x", endpoint: "POST /2/oauth2/token (refresh)", url: `${ctx.cfg.bases.xApi}/2/oauth2/token`, method: "POST", runId,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: ctx.secrets.get("x_client_id") || "" }).toString(),
      maxAttempts: 2,
    });
    const nt = tokensFrom(r.json);
    // save whichever refresh_token comes back (assume rotation, ⚠ V9)
    if (!nt.refresh_token) nt.refresh_token = t.refresh_token;
    ctx.secrets.setTokens(nt);
    return nt.access_token;
  } catch (e) {
    if (e instanceof ProviderError && (e.status === 400 || e.status === 401)) {
      markDisconnected(ctx);
      throw new ProviderError("x", e.status, "auth", "Reconnect X in Settings");
    }
    throw e;
  }
}

/**
 * Run an X call with a bearer token. If X answers 401 to a token we still think is valid
 * (revoked on x.com, clock skew), refresh once and retry; a failed refresh disconnects X.
 */
export async function withXToken<T>(ctx: Ctx, runId: number | null, fn: (token: string) => Promise<T>): Promise<T> {
  const at = await accessToken(ctx, runId);
  try { return await fn(at); }
  catch (e) {
    if (!(e instanceof ProviderError && e.status === 401) || !ctx.secrets.tokens()?.refresh_token) throw e;
    const fresh = ctx.secrets.tokens()?.access_token !== at ? ctx.secrets.tokens()!.access_token : await accessToken(ctx, runId, true);
    return fn(fresh);
  }
}

function markDisconnected(ctx: Ctx) {
  ctx.secrets.setTokens(undefined);
  setKeyStatus(ctx, "x", false, "Reconnect X in Settings");
}

export async function getMe(ctx: Ctx, runId: number | null) {
  const token = await accessToken(ctx, runId);
  const r = await call(ctx, {
    provider: "x", endpoint: "GET /2/users/me", url: `${ctx.cfg.bases.xApi}/2/users/me`, runId, retry429: false,
    headers: { Authorization: `Bearer ${token}` },
    meter: () => ({ units: { resources: 1 }, cost: 0.001 }),
  });
  const d = r.json?.data;
  if (!d?.id) throw new ProviderError("x", r.status, "bad", "X /2/users/me returned no user");
  return { id: String(d.id), username: String(d.username), name: String(d.name ?? d.username) };
}

export async function revoke(ctx: Ctx) {
  const t = ctx.secrets.tokens();
  const clientId = ctx.secrets.get("x_client_id");
  if (t?.access_token && clientId) {
    try {
      await call(ctx, {
        provider: "x", endpoint: "POST /2/oauth2/revoke", url: `${ctx.cfg.bases.xApi}/2/oauth2/revoke`, method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: t.access_token, client_id: clientId, token_type_hint: "access_token" }).toString(),
        maxAttempts: 1,
      });
    } catch (e) { ctx.log.warn("X revoke failed (tokens deleted locally anyway)", (e as Error).message); }
  }
  ctx.secrets.setTokens(undefined);
  ctx.settings.set("x_user", null);
  setKeyStatus(ctx, "x", null, "");
}
