import { describe, it, expect, afterEach } from "vitest";
import { setup, json, KEYS, type T } from "./helpers.js";
import { invalidateCredits } from "../server/src/credits/credits.js";

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
const ADMIN = "sk-admin-TESTSECRETopenaiadmin00000000009z8y";
const hits = (t: T, route: string) => t.mock.state.calls.filter((c) => c.route === route).length;
const byP = (b: any, p: string) => b.providers.find((x: any) => x.provider === p);

describe("update 5: API credits", () => {
  it("C1 X balance from GET /2/usage/credits with the user token; cached 10 min; forced refresh throttled", async () => {
    t = await setup();
    const r = await json(t, "GET", "/api/credits");
    expect(r.status).toBe(200);
    const x = byP(r.body, "x");
    expect(x).toMatchObject({ source: "balance", balance_usd: 23.41, prepaid_usd: 4.41, free_usd: 19 });
    expect(x.free_grants[0]).toEqual({ amount: 19, expires_at: "2027-03-01T00:00:00Z" });
    expect(x.checked_at).toBeTruthy();
    const call = t.mock.state.calls.find((c) => c.route === "x.credits")!;
    expect(call.auth).toMatch(/^Bearer /);
    expect(new URL(call.url!).pathname).toBe("/2/usage/credits");
    // cached
    await json(t, "GET", "/api/credits");
    expect(hits(t, "x.credits")).toBe(1);
    // first forced refresh goes through, an immediate second one is throttled
    const f1 = await json(t, "POST", "/api/credits/refresh");
    expect(f1.body.cached).toBe(false);
    const f2 = await json(t, "POST", "/api/credits/refresh");
    expect(f2.body.cached).toBe(true);
    expect(hits(t, "x.credits")).toBe(2);
    // costs nothing
    const cost = t.ctx.db.prepare("SELECT COALESCE(SUM(cost_usd),0) c FROM api_calls WHERE endpoint='GET /2/usage/credits'").get() as { c: number };
    expect(cost.c).toBe(0);
  });

  it("C2 X refuses (403) → falls back to X-Cache's tally, X stays connected; not connected → note", async () => {
    t = await setup();
    t.mock.state.faults["x.credits"] = [{ status: 403, body: { title: "Forbidden" }, times: 2 }];
    const r = await json(t, "GET", "/api/credits");
    const x = byP(r.body, "x");
    expect(x.source).toBe("tracked");
    expect(x.balance_usd).toBeNull();
    expect(x.error).toMatch(/HTTP 403/);
    expect(t.ctx.secrets.tokens()?.access_token).toBeTruthy();
    expect(typeof x.tracked_month_usd).toBe("number");
    // network failure / malformed also degrade gracefully
    invalidateCredits(t.ctx);
    t.mock.state.faults["x.credits"] = [{ type: "malformed", times: 2 }];
    const r2 = await json(t, "GET", "/api/credits");
    expect(byP(r2.body, "x").source).toBe("tracked");
    expect(byP(r2.body, "x").error).toBeTruthy();
    t.ctx.secrets.setTokens(undefined);
    invalidateCredits(t.ctx);
    const r3 = await json(t, "GET", "/api/credits");
    expect(byP(r3.body, "x").note).toMatch(/Connect X/);
  });

  it("C3 OpenAI: tracked without an admin key; with one, this month's billed spend (paged); bad key → error", async () => {
    t = await setup();
    let r = await json(t, "GET", "/api/credits");
    let o = byP(r.body, "openai");
    expect(o).toMatchObject({ source: "tracked", provider_month_usd: null, admin_key: { set: false, last4: null } });
    expect(hits(t, "openai.costs")).toBe(0);
    expect((await json(t, "PUT", "/api/credits/openai-admin-key", { value: KEYS.openai_api_key })).status).toBe(400);
    const put = await json(t, "PUT", "/api/credits/openai-admin-key", { value: ADMIN });
    expect(put.body).toEqual({ set: true, last4: "9z8y" });
    r = await json(t, "GET", "/api/credits");
    o = byP(r.body, "openai");
    expect(o).toMatchObject({ source: "spend", provider_month_usd: 0.3475, admin_key: { set: true, last4: "9z8y" } });
    const calls = t.mock.state.calls.filter((c) => c.route === "openai.costs");
    expect(calls).toHaveLength(2);
    const u = new URL(calls[0].url!);
    expect(u.searchParams.get("bucket_width")).toBe("1d");
    const now = new Date();
    expect(Number(u.searchParams.get("start_time"))).toBe(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000);
    expect(calls[0].auth).toBe(`Bearer ${ADMIN}`);
    expect(new URL(calls[1].url!).searchParams.get("page")).toBe("p2");
    // a rejected admin key
    t.mock.state.faults["openai.costs"] = [{ status: 403, times: 2 }];
    r = await json(t, "POST", "/api/credits/refresh");
    o = byP(r.body, "openai");
    expect(o.source).toBe("tracked");
    expect(o.error).toMatch(/rejected the admin key/);
    // remove
    await json(t, "DELETE", "/api/credits/openai-admin-key");
    r = await json(t, "GET", "/api/credits");
    expect(byP(r.body, "openai").admin_key.set).toBe(false);
    // keys never appear in a response
    const all = JSON.stringify(r.body) + JSON.stringify(put.body);
    for (const v of [ADMIN, ...Object.values(KEYS)]) expect(all.includes(v)).toBe(false);
  });

  it("C4 Gemini and TypeSafe: X-Cache's own tally per provider (month + all time) with a billing link", async () => {
    t = await setup();
    const now = new Date().toISOString();
    const ins = t.ctx.db.prepare("INSERT INTO api_calls (run_id, provider, endpoint, http_status, ms, attempt, units_json, cost_usd, created_at) VALUES (NULL,?,?,200,1,1,'{}',?,?)");
    ins.run("gemini", "embed", 0.25, now); ins.run("typesafe", "systemone", 0.125, now);
    ins.run("gemini", "embed", 1, "2020-01-01T00:00:00.000Z");
    const r = await json(t, "GET", "/api/credits");
    const g = byP(r.body, "gemini"), ts = byP(r.body, "typesafe");
    expect(g).toMatchObject({ source: "tracked", tracked_month_usd: 0.25, tracked_total_usd: 1.25, billing_url: "https://aistudio.google.com/billing" });
    expect(ts).toMatchObject({ source: "tracked", tracked_month_usd: 0.125 });
    expect(g.note).toMatch(/AI Studio/);
    expect(hits(t, "gemini.embed") + hits(t, "typesafe.models")).toBe(0);
  });
});
