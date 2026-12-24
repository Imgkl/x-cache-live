import path from "node:path";
import { fileURLToPath } from "node:url";
import { zoneOf } from "./time.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Repo root: server/src → ../.. ; server/dist → ../.. */
export const APP_ROOT = path.resolve(HERE, "..", "..");

export type Bases = {
  xApi: string; xAuth: string; openai: string; gemini: string; typesafe: string; pbs: string;
};

export type Config = {
  version: string;
  port: number;
  host: string;
  dataDir: string;
  /** a library to import on the first start (tests use one); null = start empty */
  seedDir: string | null;
  configDefaultsDir: string;
  webDist: string;
  bases: Bases;
  appPassword?: string;
  /** the app login (sessions); off only in tests or with DISABLE_LOGIN=1 */
  login: boolean;
  /** Exponential backoff base for provider retries (spec: 1 s → 1-2-4-8 s). Tests shrink it. */
  retryBaseMs: number;
  /** Upper bound for honouring retry-after / x-rate-limit-reset inside a run. */
  retryAfterMaxMs: number;
  timeoutMs: number;
  /** Provider calls in flight per provider inside one job (spec: 2). */
  concurrency: number;
  scheduler: boolean;
  /** TZ: every time the app shows or writes, and where the budget month starts. UTC when it is missing or not a zone */
  timeZone: string;
  logToFile: boolean;
};

export function loadConfig(over: Partial<Config> = {}): Config {
  const env = process.env;
  const dataDir = path.resolve(over.dataDir ?? env.DATA_DIR ?? path.join(APP_ROOT, "data"));
  const cfg: Config = {
    version: env.APP_VERSION || "dev",
    port: Number(env.PORT || 8080),
    host: env.HOST || "0.0.0.0",
    dataDir,
    seedDir: env.SEED_DIR ? path.resolve(env.SEED_DIR) : null,
    configDefaultsDir: path.resolve(env.CONFIG_DIR || path.join(APP_ROOT, "config")),
    webDist: path.resolve(env.WEB_DIST || path.join(APP_ROOT, "web", "dist")),
    bases: {
      xApi: (env.X_API_BASE || "https://api.x.com").replace(/\/$/, ""),
      xAuth: (env.X_AUTH_BASE || "https://x.com").replace(/\/$/, ""),
      openai: (env.OPENAI_BASE || "https://api.openai.com").replace(/\/$/, ""),
      gemini: (env.GEMINI_BASE || "https://generativelanguage.googleapis.com").replace(/\/$/, ""),
      typesafe: (env.TYPESAFE_BASE || "https://api.typesafe.ai").replace(/\/$/, ""),
      pbs: (env.PBS_BASE || "https://pbs.twimg.com").replace(/\/$/, ""),
    },
    appPassword: env.APP_PASSWORD || undefined,
    login: env.DISABLE_LOGIN !== "1",
    retryBaseMs: Number(env.RETRY_BASE_MS || 1000),
    retryAfterMaxMs: Number(env.RETRY_AFTER_MAX_MS || 60000),
    timeoutMs: Number(env.PROVIDER_TIMEOUT_MS || 30000),
    concurrency: 2,
    scheduler: env.DISABLE_SCHEDULER !== "1",
    timeZone: zoneOf(env.TZ) ?? "UTC",
    logToFile: true,
    ...over,
  };
  if (over.bases) cfg.bases = { ...cfg.bases, ...over.bases };
  return cfg;
}
