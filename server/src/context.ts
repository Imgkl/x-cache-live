import { restoreTaxonomy } from "./labels/restore.js";
import { healLatestEval } from "./jobs/eval.js";
import { upgradeTags } from "./tags/folderTags.js";
import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config.js";
import { openDb, type DB } from "./db/index.js";
import { Settings } from "./settings.js";
import { Secrets } from "./secrets.js";
import { Logger } from "./log.js";
import { Bus } from "./events.js";
import { ensureDataConfig, firstStart } from "./db/first-start.js";
import { Runner } from "./jobs/runner.js";
import type { Answers } from "./providers/answers.js";

export type Ctx = {
  cfg: Config;
  db: DB;
  settings: Settings;
  secrets: Secrets;
  log: Logger;
  bus: Bus;
  runner: Runner;
  paths: { taxonomy: string; rules: string; guide: string; media: string; tmp: string; eval: string };
  /** in-memory OAuth state store (TTL 10 min, §8) */
  oauthStates: Map<string, { verifier: string; redirectUri: string; created: number; back: "setup" | "settings" }>;
  /** set only on the context an accuracy test hands to the models: answers it can reuse */
  answers?: Answers;
};

export function createContext(cfg: Config, opts: { quietLog?: boolean } = {}): Ctx {
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  ensureDataConfig(cfg);
  const db = openDb(path.join(cfg.dataDir, "xcache.db"));
  const log = new Logger(cfg.logToFile ? cfg.dataDir : undefined, opts.quietLog);
  const ctx = {
    cfg, db, log,
    settings: new Settings(db),
    secrets: new Secrets(cfg.dataDir),
    bus: new Bus(),
    paths: {
      taxonomy: path.join(cfg.dataDir, "config", "taxonomy.yaml"),
      rules: path.join(cfg.dataDir, "config", "rules.yaml"),
      guide: path.join(cfg.dataDir, "config", "guide.md"),
      media: path.join(cfg.dataDir, "media"),
      tmp: path.join(cfg.dataDir, "tmp"),
      eval: path.join(cfg.dataDir, "eval"),
    },
    oauthStates: new Map(),
  } as unknown as Ctx;
  ctx.runner = new Runner(ctx);
  firstStart(db, cfg, log);
  // update 4: Misc + Indie tools / apps back as folders after the topics-v2 change (one-time, idempotent, no API calls)
  const rs = restoreTaxonomy(ctx);
  if (rs) { const { pre, ...r } = rs; log.info?.("taxonomy restore", r); }
  // update 3: folder tag names for seed tags + tags for moves made before (one-time, idempotent)
  const up = upgradeTags(ctx);
  if (up) log.info?.("tags upgrade", up);
  const healed = healLatestEval(ctx);
  if (healed) log.info(`accuracy report: the latest test had failed, back to ${healed}`);
  // a crash mid-run leaves runs as 'running'; close them out on start
  db.prepare("UPDATE runs SET status='cancelled', finished_at=?, error='server restarted' WHERE status='running'").run(new Date().toISOString());
  return ctx;
}
