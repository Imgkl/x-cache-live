/** The app login: one user (made on first visit), scrypt-hashed in data/secrets.json, cookie sessions in SQLite. */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Context, Hono, Next } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import type { Ctx } from "./context.js";
import type { Login } from "./secrets.js";
import { setupStatus } from "./setup.js";
import { HttpError, nowIso, sha256 } from "./util.js";

const COOKIE = "xc_session";
const DAYS = 30;
const DAY_MS = 86400_000;

const hash = (password: string, salt: string) => scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
function makeLogin(username: string, password: string): Login {
  const salt = randomBytes(16).toString("hex");
  return { username, salt, hash: hash(password, salt), updated_at: nowIso() };
}
function checkPassword(l: Login, password: string) {
  const a = Buffer.from(hash(password, l.salt), "hex"), b = Buffer.from(l.hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

const secure = (c: Context) => (c.req.header("x-forwarded-proto") || new URL(c.req.url).protocol.replace(":", "")).split(",")[0].trim() === "https";

function startSession(ctx: Ctx, c: Context) {
  const id = randomBytes(32).toString("base64url");
  const now = Date.now();
  ctx.db.prepare("INSERT INTO sessions (id_hash, created_at, last_seen_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)")
    .run(sha256(id), new Date(now).toISOString(), new Date(now).toISOString(), new Date(now + DAYS * DAY_MS).toISOString(), (c.req.header("user-agent") || "").slice(0, 200));
  // Lax, not Strict: the X OAuth callback is a top-level navigation back from x.com and must carry the cookie
  setCookie(c, COOKIE, id, { path: "/", httpOnly: true, sameSite: "Lax", secure: secure(c), maxAge: DAYS * 86400 });
}

/** The signed-in session's id hash, or null. Sessions slide: each use (at most every 10 min) pushes expiry 30 days out. */
export function sessionOf(ctx: Ctx, c: Context): string | null {
  const id = getCookie(c, COOKIE);
  if (!id || !ctx.secrets.login()) return null;
  const h = sha256(id);
  const row = ctx.db.prepare("SELECT last_seen_at, expires_at FROM sessions WHERE id_hash=?").get(h) as { last_seen_at: string; expires_at: string } | undefined;
  if (!row) return null;
  const now = Date.now();
  if (Date.parse(row.expires_at) <= now) { ctx.db.prepare("DELETE FROM sessions WHERE id_hash=?").run(h); return null; }
  if (now - Date.parse(row.last_seen_at) > 600_000) ctx.db.prepare("UPDATE sessions SET last_seen_at=?, expires_at=? WHERE id_hash=?").run(new Date(now).toISOString(), new Date(now + DAYS * DAY_MS).toISOString(), h);
  return h;
}

/** Wrong passwords: 5 free tries per client, then a lock that doubles (30 s, 1 min, 2 min … up to 15 min). */
const fails = new Map<string, { n: number; until: number }>();
/** The connecting address. Not X-Forwarded-For: anyone can send that, and a new value each time would dodge the lock.
 *  Everyone behind Tailscale Serve shares one address, which only means they share the wait. */
const clientOf = (c: Context) => (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? "local";
function lockedFor(c: Context) { const f = fails.get(clientOf(c)); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0; }
function failed(c: Context) {
  const k = clientOf(c), f = fails.get(k) ?? { n: 0, until: 0 };
  f.n++;
  if (f.n >= 5) f.until = Date.now() + Math.min(900_000, 30_000 * 2 ** (f.n - 5));
  fails.set(k, f);
}

/** No session needed: the sign-in endpoints, health, the MCP (own bearer token), shared posts (own signature) and the web app shell. */
function isPublic(c: Context) {
  const p = c.req.path, get = c.req.method === "GET" || c.req.method === "HEAD";
  if (p === "/api/health" || p === "/mcp" || p.startsWith("/api/auth/") || p.startsWith("/p/")) return true;
  return get && !p.startsWith("/api/") && !p.startsWith("/media/") && !p.startsWith("/eval/") && !p.startsWith("/auth/");
}

export function authGate(ctx: Ctx) {
  return async (c: Context, next: Next) => {
    if (!ctx.cfg.login || isPublic(c) || sessionOf(ctx, c)) return next();
    if (c.req.path.startsWith("/api/")) return c.json({ error: "auth_required", message: "Sign in first" }, 401);
    if (c.req.path.startsWith("/auth/")) return c.redirect("/", 302);
    return c.text("Sign in first", 401);
  };
}

const Username = z.string().trim().min(1, "Pick a username").max(64).regex(/^[\w.@-]+$/, "Letters, numbers and . _ - @ only");
const Password = z.string().min(8, "At least 8 characters").max(200);

export function authRoutes(app: Hono, ctx: Ctx, body: <T>(c: Context, s: z.ZodType<T>) => Promise<T>) {
  app.get("/api/auth/me", (c) => {
    const l = ctx.secrets.login();
    const on = ctx.cfg.login;
    const authed = !on || !!sessionOf(ctx, c);
    return c.json({ required: on, configured: !!l, authed, username: l?.username ?? null, setup: !!setupStatus(ctx)?.front, time_zone: authed ? ctx.cfg.timeZone : null });
  });
  app.post("/api/auth/setup", async (c) => {
    if (ctx.secrets.login()) throw new HttpError(409, "configured", "A login already exists. Sign in instead");
    const b = await body(c, z.object({ username: Username, password: Password }));
    ctx.secrets.setLogin(makeLogin(b.username, b.password));
    startSession(ctx, c);
    ctx.log.info(`login created for ${b.username}`);
    return c.json({ ok: true, username: b.username });
  });
  app.post("/api/auth/login", async (c) => {
    const wait = lockedFor(c);
    if (wait) throw new HttpError(429, "locked", `Too many wrong tries. Wait ${wait} s`);
    const b = await body(c, z.object({ username: z.string().max(64), password: z.string().max(200) }));
    const l = ctx.secrets.login();
    if (!l) throw new HttpError(409, "not_configured", "No login yet. Set one up first");
    // always hash, so a wrong username takes as long as a wrong password
    const okPw = checkPassword(l, b.password);
    if (!okPw || b.username.trim().toLowerCase() !== l.username.toLowerCase()) { failed(c); throw new HttpError(401, "bad_login", "Wrong username or password"); }
    fails.delete(clientOf(c));
    startSession(ctx, c);
    return c.json({ ok: true, username: l.username });
  });
  app.post("/api/auth/logout", (c) => {
    const h = sessionOf(ctx, c);
    if (h) ctx.db.prepare("DELETE FROM sessions WHERE id_hash=?").run(h);
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });
  /** Change the password (and optionally the username). Needs the current password; signs out every other session. */
  app.post("/api/auth/password", async (c) => {
    const me = sessionOf(ctx, c);
    const l = ctx.secrets.login();
    if (!me || !l) throw new HttpError(401, "auth_required", "Sign in first");
    const wait = lockedFor(c);
    if (wait) throw new HttpError(429, "locked", `Too many wrong tries. Wait ${wait} s`);
    const b = await body(c, z.object({ current: z.string().max(200), next: Password, username: Username.optional() }));
    if (!checkPassword(l, b.current)) { failed(c); throw new HttpError(400, "bad_password", "The current password is wrong"); }
    fails.delete(clientOf(c));
    ctx.secrets.setLogin(makeLogin(b.username ?? l.username, b.next));
    const out = ctx.db.prepare("DELETE FROM sessions WHERE id_hash!=?").run(me).changes;
    return c.json({ ok: true, username: b.username ?? l.username, signed_out: out });
  });
  app.get("/api/auth/sessions", (c) => {
    const me = sessionOf(ctx, c);
    const rows = ctx.db.prepare("SELECT id_hash, created_at, last_seen_at, user_agent FROM sessions WHERE expires_at > ? ORDER BY last_seen_at DESC").all(nowIso()) as { id_hash: string; created_at: string; last_seen_at: string; user_agent: string }[];
    return c.json(rows.map((r) => ({ created_at: r.created_at, last_seen_at: r.last_seen_at, user_agent: r.user_agent, current: r.id_hash === me })));
  });
  app.post("/api/auth/sessions/others/revoke", (c) => {
    const me = sessionOf(ctx, c);
    return c.json({ signed_out: ctx.db.prepare("DELETE FROM sessions WHERE id_hash!=?").run(me ?? "").changes });
  });
}
