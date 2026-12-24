import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import crypto from "node:crypto";
import { loadConfig, type Config } from "../server/src/config.js";
import { createContext, type Ctx } from "../server/src/context.js";
import { createApp } from "../server/src/app.js";
import { startMock, type Mock } from "../mocks/server.js";
import { SAMPLE_CONFIG, SAMPLE_DIR } from "../mocks/sample.js";
import { runSeedSetup } from "../server/src/jobs/seedSetup.js";

export const KEYS = {
  x_client_id: "mock-client-id-QX7c",
  openai_api_key: "sk-proj-TESTSECRETopenai000000000001a2b",
  gemini_api_key: "AIzaSyTESTSECRETgemini00000000000003c4d",
  typesafe_api_key: "ts-TESTSECRETtypesafe0000000000005e6f",
};
export const HOST = "127.0.0.1:8080";
export const ORIGIN = `http://${HOST}`;

export type T = { ctx: Ctx; app: ReturnType<typeof createApp>; mock: Mock; dir: string; cfg: Config; close: () => Promise<void> };

export function cfgFor(dir: string, mockUrl: string, over: Partial<Config> = {}): Config {
  return loadConfig({
    dataDir: dir, logToFile: true, retryBaseMs: 5, retryAfterMaxMs: 40, timeoutMs: 3000, scheduler: false, login: false, seedDir: SAMPLE_DIR, configDefaultsDir: SAMPLE_CONFIG,
    bases: { xApi: mockUrl, xAuth: mockUrl, openai: mockUrl, gemini: mockUrl, typesafe: mockUrl, pbs: mockUrl },
    ...over,
  });
}

/** The newest migration: what every database should be at after a start. */
export const LATEST = Math.max(...fs.readdirSync(new URL("../server/src/db/migrations", import.meta.url)).map((f) => parseInt(f)));

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const TPL_KEY = (() => {
  const h = crypto.createHash("sha1");
  const migs = fs.readdirSync(path.join(ROOT, "server/src/db/migrations")).filter((f) => f.endsWith(".sql")).sort().map((f) => "server/src/db/migrations/" + f);
  for (const f of [...migs, "server/src/db/first-start.ts", "server/src/tags/folderTags.ts", "server/src/jobs/seedSetup.ts", "server/src/labels/restore.ts", "server/src/labels/plan.ts", "mocks/server.ts", "mocks/xShape.ts", "mocks/sample.ts", "mocks/sampleText.ts", "mocks/config/taxonomy.yaml", "mocks/config/rules.yaml", "config/guide.md", "tests/helpers.ts"]) h.update(fs.readFileSync(path.join(ROOT, f)));
  return h.digest("hex").slice(0, 10);
})();
const TEMPLATE = path.join(os.tmpdir(), `xcache-test-template-${TPL_KEY}`);

/** A data dir with the sample library imported, keys saved, X connected and seed setup done (built once, copied per test). */
export async function template(): Promise<string> {
  if (fs.existsSync(path.join(TEMPLATE, ".ready"))) return TEMPLATE;
  // built aside and renamed into place, so test processes running side by side never see (or delete) a half-built one
  const build = fs.mkdtempSync(TEMPLATE + "-build-");
  const mock = await startMock();
  const ctx = createContext(cfgFor(build, mock.url), { quietLog: true });
  for (const [k, v] of Object.entries(KEYS)) ctx.secrets.set(k as keyof typeof KEYS, v);
  const id = ctx.runner.start("seed_setup", "manual", {}, (run) => runSeedSetup(ctx, run));
  await ctx.runner.wait(id);
  const run = ctx.db.prepare("SELECT status, error FROM runs WHERE id=?").get(id) as { status: string; error: string };
  if (run.status !== "ok") throw new Error("template seed setup failed: " + run.error);
  ctx.db.prepare("DELETE FROM api_calls").run();
  ctx.db.prepare("DELETE FROM runs").run();
  ctx.db.pragma("wal_checkpoint(TRUNCATE)");
  ctx.db.close();
  await mock.close();
  fs.writeFileSync(path.join(build, ".ready"), "1");
  try { fs.renameSync(build, TEMPLATE); }
  catch (e) { if (!fs.existsSync(path.join(TEMPLATE, ".ready"))) throw e; fs.rmSync(build, { recursive: true, force: true }); }
  return TEMPLATE;
}

export async function setup(opts: { connect?: boolean; seedSetup?: boolean; over?: Partial<Config> } = {}): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xcache-t-"));
  if (opts.seedSetup !== false) {
    const tpl = await template();
    execSync(`cp -a ${tpl}/. ${dir}/`);
    fs.rmSync(path.join(dir, ".ready"));
  }
  const mock = await startMock();
  const cfg = cfgFor(dir, mock.url, opts.over);
  const ctx = createContext(cfg, { quietLog: true });
  if (opts.seedSetup === false) for (const [k, v] of Object.entries(KEYS)) ctx.secrets.set(k as keyof typeof KEYS, v);
  const app = createApp(ctx);
  const t: T = { ctx, app, mock, dir, cfg, close: async () => { try { ctx.db.close(); } catch { /* */ } await mock.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
  if (opts.connect !== false) await connectX(t);
  return t;
}

export function req(t: T, method: string, p: string, body?: unknown, headers: Record<string, string> = {}, from?: string) {
  const h: Record<string, string> = { Host: HOST, ...headers };
  if (method !== "GET") { h["X-XCache"] ??= "1"; h.Origin ??= ORIGIN; }
  if (body !== undefined) h["Content-Type"] = "application/json";
  return t.app.request(`http://${HOST}${p}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }, from ? { incoming: { socket: { remoteAddress: from } } } : undefined);
}
export async function json(t: T, method: string, p: string, body?: unknown) {
  const r = await req(t, method, p, body);
  const txt = await r.text();
  return { status: r.status, body: txt ? JSON.parse(txt) : null };
}

export async function connectX(t: T) {
  const start = await req(t, "GET", "/auth/x/start");
  if (start.status !== 302) throw new Error("start failed " + start.status);
  const auth = await fetch(start.headers.get("location")!, { redirect: "manual" });
  const cb = new URL(auth.headers.get("location")!);
  const r = await req(t, "GET", cb.pathname + cb.search);
  const loc = r.headers.get("location") || "";
  if (!loc.includes("x=connected")) throw new Error("connect failed: " + decodeURIComponent(loc));
}

/** Start a job over HTTP and wait for it to finish; returns the run row. */
export async function runJob(t: T, method: string, p: string, body?: unknown) {
  const r = await json(t, method, p, body);
  if (r.status !== 202) throw new Error(`${p} → ${r.status} ${JSON.stringify(r.body)}`);
  await t.ctx.runner.wait(r.body.run_id);
  const run = await json(t, "GET", `/api/runs/${r.body.run_id}`);
  return run.body;
}

export function snapshot(t: T, skip = ["runs", "api_calls"]) {
  const tables = (t.ctx.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name).filter((n) => !skip.includes(n));
  const out: Record<string, unknown[]> = {};
  for (const n of tables) out[n] = t.ctx.db.prepare(`SELECT * FROM ${n} ORDER BY rowid`).all().map((r: any) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Buffer.isBuffer(v) ? v.toString("base64") : v])));
  return JSON.stringify(out);
}
