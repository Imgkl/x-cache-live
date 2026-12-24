/**
 * One token per agent, so one can be removed without cutting off the others. Only a hash is kept: a token is shown once.
 * The token from before there were several (mcp_token) goes on working, under the name FIRST.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Ctx } from "../context.js";
import { HttpError, nowIso } from "../util.js";

export const FIRST = "First token";
const FIRST_ID = "first", MOST = 20;
const sha = (s: string) => createHash("sha256").update(s).digest();

type Kept = { id: string; name: string; hash: Buffer; last4: string; created_at: string | null };
function kept(ctx: Ctx): Kept[] {
  const first = ctx.secrets.getExtra("mcp_token");
  return [
    ...(first ? [{ id: FIRST_ID, name: FIRST, hash: sha(first), last4: first.slice(-4), created_at: null }] : []),
    ...ctx.secrets.mcpTokens().map((t) => ({ ...t, hash: Buffer.from(t.hash, "hex") })),
  ];
}

export const mcpOn = (ctx: Ctx) => kept(ctx).length > 0;

/** Whose token this is, or null. */
export function tokenFor(ctx: Ctx, header: string | undefined): { id: string; name: string } | null {
  const given = /^Bearer +(\S+) *$/i.exec(header ?? "")?.[1];
  if (!given) return null;
  const h = sha(given);
  let hit: Kept | null = null;
  for (const t of kept(ctx)) if (t.hash.length === h.length && timingSafeEqual(t.hash, h)) hit = t; // no early exit
  return hit && { id: hit.id, name: hit.name };
}

/** For Settings: every token with what it has read. Never the token or its hash. */
export function listTokens(ctx: Ctx) {
  const use = new Map((ctx.db.prepare("SELECT token, MAX(at) last_at, COUNT(*) reads FROM mcp_calls WHERE token IS NOT NULL GROUP BY token").all() as { token: string; last_at: string; reads: number }[]).map((u) => [u.token, u]));
  return kept(ctx).map((t) => ({ id: t.id, name: t.name, last4: t.last4, created_at: t.created_at, last_at: use.get(t.name)?.last_at ?? null, reads: use.get(t.name)?.reads ?? 0 }));
}

export function addToken(ctx: Ctx, asked?: string) {
  const all = kept(ctx), taken = new Set(all.map((t) => t.name.toLowerCase()));
  if (all.length >= MOST) throw new HttpError(409, "too_many", `There are already ${MOST} tokens. Remove one you no longer use`);
  let name = asked?.trim().replace(/\s+/g, " ") ?? "";
  if (!name) for (let n = 1; !name || taken.has(name.toLowerCase()); n++) name = `Agent ${n}`;
  if (taken.has(name.toLowerCase())) throw new HttpError(409, "name_taken", `There is already a token called ${name}`);
  const token = "xc_" + randomBytes(24).toString("base64url");
  const t = { id: randomBytes(6).toString("hex"), name, hash: sha(token).toString("hex"), last4: token.slice(-4), created_at: nowIso() };
  ctx.secrets.setMcpTokens([...ctx.secrets.mcpTokens(), t]);
  return { token, id: t.id, name, last4: t.last4 };
}

export function removeToken(ctx: Ctx, id: string) {
  if (!kept(ctx).some((t) => t.id === id)) throw new HttpError(404, "not_found", "No such token");
  if (id === FIRST_ID) ctx.secrets.setExtra("mcp_token", null);
  else ctx.secrets.setMcpTokens(ctx.secrets.mcpTokens().filter((t) => t.id !== id));
}

export function removeAllTokens(ctx: Ctx) { ctx.secrets.setExtra("mcp_token", null); ctx.secrets.setMcpTokens([]); }
