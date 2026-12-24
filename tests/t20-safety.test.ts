import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { setup, json, runJob, type T } from "./helpers.js";
import { snapshot } from "../server/src/jobs/snapshot.js";
import { healLatestEval } from "../server/src/jobs/eval.js";

let t: T;
afterEach(async () => { await t?.close(); });
const calls = () => (t.ctx.db.prepare("SELECT COUNT(*) n FROM api_calls WHERE provider='typesafe'").get() as { n: number }).n;

describe("out of credit", () => {
  it("stops an accuracy test at once and keeps the last good report", async () => {
    t = await setup();
    await runJob(t, "POST", "/api/eval/run", { limit: 40 });
    const good = t.ctx.settings.get("latest_eval");
    expect(good).toBeTruthy();
    const before = calls();
    t.mock.state.faults["typesafe.systemone"] = [{ status: 402, times: 1000 }];
    const run = await runJob(t, "POST", "/api/eval/run", { limit: 40, fresh: true });
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/TypeSafe is out of credit/);
    expect(calls() - before).toBeLessThanOrEqual(t.cfg.concurrency);
    expect(t.ctx.settings.get("latest_eval")).toEqual(good);
    // an empty balance isn't a bad key
    expect((await json(t, "GET", "/api/status")).body.keys.typesafe.ok).not.toBe(false);
  });

  it("OpenAI's insufficient_quota 429 counts as out of credit and isn't retried", async () => {
    t = await setup();
    t.mock.state.faults["openai.responses"] = [{ status: 429, body: { error: { code: "insufficient_quota", message: "You exceeded your current quota" } }, times: 1000 }];
    const run = await runJob(t, "POST", "/api/eval/run", { limit: 20 });
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/OpenAI is out of credit/);
    expect((t.ctx.db.prepare("SELECT MAX(attempt) a FROM api_calls WHERE provider='openai'").get() as { a: number }).a).toBe(1);
  });
});

describe("accuracy report in use", () => {
  it("a test that mostly failed doesn't replace it, and one already in use is swapped back on start", async () => {
    t = await setup();
    await runJob(t, "POST", "/api/eval/run", { limit: 40 });
    const good = t.ctx.settings.get("latest_eval")!;
    t.mock.state.faults["typesafe.systemone"] = [{ status: 500, times: 100000 }];
    const run = await runJob(t, "POST", "/api/eval/run", { limit: 12, fresh: true });
    expect(run.status).toBe("partial");
    expect(run.error).toMatch(/previous accuracy report stays/);
    expect(t.ctx.settings.get("latest_eval")).toEqual(good);
    // what the 5 Nov test left behind
    const broken = fs.readdirSync(t.ctx.paths.eval).sort().at(-1)!;
    expect(broken).not.toBe(good.dir);
    t.ctx.settings.set("latest_eval", { run_id: run.id, dir: broken, at: new Date().toISOString() });
    expect(healLatestEval(t.ctx)).toBe(good.dir);
    expect(t.ctx.settings.get("latest_eval")).toMatchObject({ run_id: good.run_id, dir: good.dir });
    expect(healLatestEval(t.ctx)).toBeNull();
  });
});

describe("database snapshot", () => {
  it("is one complete file, refreshed only after a change; a failed copy keeps the last good one", async () => {
    t = await setup({ connect: false });
    const out = path.join(t.dir, "backup", "xcache.db");
    expect(await snapshot(t.ctx)).toBe(true);
    expect(fs.readdirSync(path.dirname(out))).toEqual(["xcache.db"]);
    const n = () => { const d = new Database(out, { readonly: true }); try { return (d.prepare("SELECT COUNT(*) n FROM items WHERE status='archived'").get() as { n: number }).n; } finally { d.close(); } };
    expect(n()).toBe(0);
    expect(await snapshot(t.ctx)).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    t.ctx.db.prepare("UPDATE items SET status='archived' WHERE id=(SELECT id FROM items LIMIT 1)").run();
    expect(await snapshot(t.ctx)).toBe(true); // the change is still only in the WAL
    expect(n()).toBe(1);
    await new Promise((r) => setTimeout(r, 20));
    t.ctx.settings.touch();
    const real = t.ctx.db.backup.bind(t.ctx.db);
    (t.ctx.db as any).backup = async (f: string) => { fs.writeFileSync(f, "not a database"); };
    await expect(snapshot(t.ctx)).rejects.toThrow();
    (t.ctx.db as any).backup = real;
    expect(n()).toBe(1);
  });
});
