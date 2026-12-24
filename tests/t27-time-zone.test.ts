/** One time zone, from TZ: what counts as one, how times read, and the server, the pages and the reports agreeing on it. */
import { describe, it, expect, afterEach, vi } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setup, runJob, type T } from "./helpers.js";
import { loadConfig } from "../server/src/config.js";
import { monthCost } from "../server/src/jobs/scheduler.js";
import { renderReportHtml } from "../server/src/jobs/evalReport.js";
import { mcpUsage } from "../server/src/mcp/server.js";
import { clock, date, dayIn, exactTime, stamp, until, zoneLabel, zoneOf } from "../server/src/time.js";
import * as page from "../web/src/lib/time.js";

let t: T | undefined;
const TZ = process.env.TZ;
afterEach(async () => { vi.useRealTimers(); page.setZone(null); if (TZ == null) delete process.env.TZ; else process.env.TZ = TZ; await t?.close(); t = undefined; });
const at = (iso: string) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(iso)); };
const WINTER = "2026-12-24T19:11:00.000Z", SUMMER = "2026-07-15T12:05:00.000Z";

describe("time zone", () => {
  it("takes real zone names in any case, and nothing else", () => {
    for (const z of ["Asia/Kolkata", "asia/kolkata", "Europe/Berlin", "America/New_York", "UTC", "EST5EDT"]) expect(zoneOf(z), z).toBeTruthy();
    for (const z of [undefined, "", "Asia/Kolkatta", '"Asia/Kolkata"', "+05:30", "IST-5:30", ":Asia/Kolkata", "Mars/Base"]) expect(zoneOf(z), String(z)).toBeNull();
    process.env.TZ = "asia/tokyo"; expect(loadConfig().timeZone).toBe("Asia/Tokyo");
    process.env.TZ = "Asia/Kolkatta"; expect(loadConfig().timeZone).toBe("UTC");
    delete process.env.TZ; expect(loadConfig().timeZone).toBe("UTC");
  });

  it("labels a time the way people there do, summer time included", () => {
    const l = (z: string) => [zoneLabel(WINTER, zoneOf(z)!), zoneLabel(SUMMER, zoneOf(z)!)].join(" ");
    expect(l("Asia/Kolkata")).toBe("IST IST");
    expect(l("UTC")).toBe("UTC UTC");
    expect(l("Europe/London")).toBe("GMT BST");
    expect(l("Europe/Berlin")).toBe("CET CEST");
    expect(l("America/New_York")).toBe("EST EDT");
    expect(l("Asia/Singapore")).toBe("GMT+8 GMT+8"); // no short name in English
  });

  it("writes times as before for India, and in the zone's own time elsewhere", () => {
    const [IN, NY] = ["Asia/Kolkata", "America/New_York"];
    expect([exactTime(WINTER, IN), stamp(WINTER, IN), date(WINTER, IN), clock(WINTER, IN), until(WINTER, IN)])
      .toEqual(["Fri 25 Dec, 12:41 AM IST", "25 Dec 2026, 00:41 IST", "25 Dec 2026", "12:41 AM", "00:41 IST"]);
    expect([exactTime(WINTER, NY), stamp(SUMMER, NY), date(WINTER, NY), clock(WINTER, NY), until(WINTER, NY)])
      .toEqual(["Thu 24 Dec, 2:11 PM EST", "15 Jul 2026, 08:05 EDT", "24 Dec 2026", "2:11 PM", "14:11 EST"]);
    expect([dayIn(IN)(WINTER), dayIn(NY)(WINTER)]).toEqual(["2026-12-25", "2026-12-24"]);
  });

  it("the pages use the server's zone, and it goes only to someone signed in", async () => {
    process.env.TZ = "Asia/Kolkata";
    t = await setup({ connect: false, seedSetup: false, over: { login: true, timeZone: loadConfig().timeZone } });
    const me = async (cookie?: string) => (await (await t!.app.request("/api/auth/me", { headers: { host: "127.0.0.1:8080", ...(cookie ? { cookie } : {}) } })).json()) as any;
    expect((await me()).time_zone).toBeNull();
    const r = await t.app.request("/api/auth/setup", { method: "POST", headers: { host: "127.0.0.1:8080", origin: "http://127.0.0.1:8080", "content-type": "application/json", "x-xcache": "1" }, body: JSON.stringify({ username: "me", password: "password1" }) });
    const mine = await me(r.headers.get("set-cookie")!.split(";")[0]);
    page.setZone(mine.time_zone);
    expect(page.exactTime(WINTER)).toBe("Fri 25 Dec, 12:41 AM IST");
    // a year turns where the zone says it does
    expect(page.shortDate("2025-12-31T19:00:00Z", Date.parse("2026-06-01T00:00:00Z"))).not.toMatch(/202\d/);
    page.setZone("America/New_York");
    expect(page.shortDate("2025-12-31T19:00:00Z", Date.parse("2026-06-01T00:00:00Z"))).toMatch(/2025/);
    page.setZone("Not/AZone"); // a zone this browser doesn't know must not break the page
    expect(page.exactTime(WINTER)).toMatch(/2[45] Dec/);
  });

  it("run messages and accuracy reports are in it", async () => {
    t = await setup({ connect: true, over: { timeZone: "America/New_York" } });
    const reset = Math.floor(Date.now() / 1000) + 600;
    t.mock.state.faults["x.bookmarks"] = [{ status: 429, headers: { "x-rate-limit-reset": String(reset) }, times: 1 }];
    const there = until(new Date(reset * 1000).toISOString(), "America/New_York");
    expect(there).toMatch(/^\d\d:\d\d E[SD]T$/);
    expect((await runJob(t, "POST", "/api/sync/refresh")).error).toBe(`X rate limit, resumes at ${there}`);
    const report = { generated_at: SUMMER, names: {}, layers: {}, auto_errors: [], confused_pairs: [], confusion: { slugs: [], matrix: [] }, advice: [], cost: { openai: 0, gemini: 0, typesafe: 0, total: 0 }, tokens: {}, target_precision: 0.95 };
    const html = renderReportHtml(report, "America/New_York");
    expect(html).toContain("15 Jul 2026, 08:05 EDT");
  });

  it("agent reads are counted by the zone's own days, across a clock change", async () => {
    at("2026-11-02T04:30:00Z"); // 23:30 on 1 Nov in New York, the day its clocks went back
    t = await setup({ seedSetup: false, over: { timeZone: "America/New_York" } });
    const add = (iso: string) => t!.ctx.db.prepare("INSERT INTO mcp_calls (at, tool, args_json, ms, ok) VALUES (?,?,?,?,1)").run(iso, "list_folders", "{}", 1);
    for (const iso of ["2026-11-02T04:00:00Z", "2026-11-01T03:59:00Z", "2026-11-01T04:00:00Z", "2026-10-03T04:00:00Z", "2026-10-03T03:59:00Z"]) add(iso);
    const u = mcpUsage(t.ctx);
    expect(u.days.length).toBe(30);
    expect([u.days[0].date, u.days[28].date, u.days[29].date]).toEqual(["2026-10-03", "2026-10-31", "2026-11-01"]);
    expect([u.days[0].count, u.days[28].count, u.days[29].count, u.total]).toEqual([1, 1, 2, 4]); // the last one was still 2 Oct
  });

  it("the budget month starts there too, and a TZ that isn't a zone is reported at start", async () => {
    t = await setup({ seedSetup: false });
    t.ctx.db.prepare("DELETE FROM api_calls").run();
    const cols = "(created_at, provider, endpoint, cost_usd)";
    t.ctx.db.prepare(`INSERT INTO api_calls ${cols} VALUES ('2026-11-30T19:00:00.000Z','x','t',1)`).run();
    const now = new Date("2026-12-10T00:00:00Z");
    process.env.TZ = zoneOf("asia/kolkata")!; expect(monthCost(t.ctx, now)).toBe(1); // already 1 Dec in India
    process.env.TZ = "UTC"; expect(monthCost(t.ctx, now)).toBe(0);

    const out = async (tz: string | undefined) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-tz-"));
      const p = spawn(process.execPath, ["--import", "tsx", "server/src/index.ts"], { env: { ...process.env, TZ: tz, PORT: "0", HOST: "127.0.0.1", DATA_DIR: dir, DISABLE_SCHEDULER: "1" } });
      let s = "";
      try {
        await new Promise<void>((ok, no) => {
          const late = setTimeout(() => no(new Error("no start: " + s)), 40000);
          const on = (b: Buffer) => { s += b; if (/listening/.test(s)) { clearTimeout(late); setTimeout(ok, 300); } };
          p.stdout.on("data", on); p.stderr.on("data", on);
        });
      } finally { const gone = new Promise((r) => p.once("exit", r)); p.kill("SIGTERM"); await gone; fs.rmSync(dir, { recursive: true, force: true }); }
      return s;
    };
    const [wrong, none, right] = await Promise.all([out("Asia/Kolkatta"), out(undefined), out("asia/kolkata")]);
    expect(wrong).toContain('TZ "Asia/Kolkatta" is not a time zone, so times are in UTC');
    expect(none).toContain("TZ is not set, so times are in UTC");
    expect(right).not.toContain("times are in UTC");
  });
});
