import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { setup, req, type T } from "./helpers.js";

let t: T;
afterAll(async () => { await t?.close(); });

/** `from` is the connecting address (what the lock counts by). */
const call = async (method: string, p: string, body?: unknown, h: Record<string, string> = {}, from?: string) => {
  const r = await req(t, method, p, body, h, from);
  const txt = await r.text();
  let j: any = null; try { j = txt ? JSON.parse(txt) : null; } catch { j = txt; }
  return { status: r.status, body: j, cookie: (r.headers.get("set-cookie") || "").match(/xc_session=([^;]*)/)?.[1] ?? null };
};
const as = (sid: string) => ({ Cookie: `xc_session=${sid}` });

describe("login", () => {
  let sid = "";
  it("everything but the shell, health and sign-in needs a session; first visit sets the login", async () => {
    t = await setup({ connect: false, over: { login: true } });
    expect((await call("GET", "/api/data")).status).toBe(401);
    expect((await call("GET", "/media/avatars/x.jpg")).status).toBe(401);
    expect((await call("POST", "/api/sync/refresh")).status).toBe(401);
    expect((await call("GET", "/api/health")).status).toBe(200);
    expect((await call("GET", "/api/auth/me")).body).toMatchObject({ required: true, configured: false, authed: false });
    expect((await call("POST", "/api/auth/setup", { username: "me", password: "short" })).status).toBe(400);
    const s = await call("POST", "/api/auth/setup", { username: "owner", password: "correct horse" });
    expect(s.status).toBe(200);
    sid = s.cookie!;
    expect(sid).toBeTruthy();
    expect((await call("GET", "/api/data", undefined, as(sid))).status).toBe(200);
    expect((await call("GET", "/api/auth/me", undefined, as(sid))).body).toMatchObject({ configured: true, authed: true, username: "owner" });
    expect((await call("POST", "/api/auth/setup", { username: "evil", password: "takeover123" })).status).toBe(409);
    // only a hash is stored
    expect(fs.readFileSync(path.join(t.dir, "secrets.json"), "utf8")).not.toContain("correct horse");
  });

  it("wrong passwords fail and lock after five tries", async () => {
    const wrong = (h = {}) => call("POST", "/api/auth/login", { username: "owner", password: "nope" }, h, "10.0.0.9");
    expect((await wrong()).status).toBe(401);
    // a new X-Forwarded-For each time is still the same client
    for (let i = 0; i < 4; i++) await wrong({ "X-Forwarded-For": `10.1.0.${i}` });
    expect((await wrong({ "X-Forwarded-For": "10.1.0.99" })).status).toBe(429);
    expect((await call("POST", "/api/auth/login", { username: "owner", password: "correct horse" }, {}, "10.0.0.9")).status).toBe(429);
    const ok = await call("POST", "/api/auth/login", { username: "Owner", password: "correct horse" }, {}, "10.0.0.10");
    expect(ok.status).toBe(200);
    expect(ok.cookie).toBeTruthy();
  });

  it("changing the password needs the current one and signs out other sessions", async () => {
    const other = (await call("POST", "/api/auth/login", { username: "owner", password: "correct horse" }, {}, "10.0.0.11")).cookie!;
    expect((await call("POST", "/api/auth/password", { current: "wrong pass", next: "battery staple" }, as(sid))).status).toBe(400);
    const ch = await call("POST", "/api/auth/password", { current: "correct horse", next: "battery staple" }, as(sid));
    expect(ch.status).toBe(200);
    expect(ch.body.signed_out).toBeGreaterThanOrEqual(1);
    expect((await call("GET", "/api/data", undefined, as(sid))).status).toBe(200);
    expect((await call("GET", "/api/data", undefined, as(other))).status).toBe(401);
    expect((await call("POST", "/api/auth/login", { username: "owner", password: "correct horse" }, {}, "10.0.0.12")).status).toBe(401);
    expect((await call("POST", "/api/auth/login", { username: "owner", password: "battery staple" }, {}, "10.0.0.12")).status).toBe(200);
    await call("POST", "/api/auth/logout", undefined, as(sid));
    expect((await call("GET", "/api/data", undefined, as(sid))).status).toBe(401);
    sid = (await call("POST", "/api/auth/login", { username: "owner", password: "battery staple" }, {}, "10.0.0.13")).cookie!;
    (globalThis as any).SID = sid;
  });
});

describe("shared post", () => {
  it("shows only that post (no internals) and its media to anyone; nothing else; bad signatures get nothing", async () => {
    const sid = (globalThis as any).SID as string;
    const own = (await call("GET", "/api/data", undefined, as(sid))).body;
    const it0 = own.items.find((i: any) => i.folder !== "to-sort");
    expect((await call("GET", `/api/items/${it0.id}/share`)).status).toBe(401);
    const url = (await call("GET", `/api/items/${it0.id}/share`, undefined, as(sid))).body.url;
    expect(url).toBe((await call("GET", `/api/items/${it0.id}/share`, undefined, as(sid))).body.url); // stable: same link every time
    const base = new URL(url).pathname.replace(/\/$/, "");
    const p = await call("GET", `${base}/api/post`);
    expect(p.status).toBe(200);
    expect(p.body.item).toMatchObject({ id: it0.id, decision: null, suggested: null });
    expect(p.body.folder.slug).toBe(it0.folder);
    expect((await call("GET", `${base}/api/data`)).status).toBe(403);
    expect((await call("POST", `${base}/api/items/${it0.id}/move`, { slug: "misc" })).status).toBe(403);
    expect((await call("GET", "/api/data")).status).toBe(401);
    const other = own.items.find((i: any) => i.author.avatar && i.author.avatar !== it0.author.avatar);
    expect((await call("GET", `${base}/${other.author.avatar}`)).status).toBe(404);
    if (it0.author.avatar && fs.existsSync(path.join(t.dir, it0.author.avatar))) expect((await call("GET", `${base}/${it0.author.avatar}`)).status).toBe(200);
    const [, , id, sig] = base.split("/");
    expect((await call("GET", `/p/${own.items[1].id}/${sig}/api/post`)).status).toBe(404);
    expect((await call("GET", `/p/${id}/${sig.slice(0, -1)}x/api/post`)).status).toBe(404);
  });
});
