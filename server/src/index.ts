/** Entry point: node server/dist/index.js */
import { serve } from "@hono/node-server";
import { loadConfig } from "./config.js";
import { createContext } from "./context.js";
import { createApp } from "./app.js";
import { Scheduler } from "./jobs/scheduler.js";
import { startSnapshots } from "./jobs/snapshot.js";

const cfg = loadConfig();
const ctx = createContext(cfg);
const scheduler = new Scheduler(ctx);
if (cfg.scheduler) scheduler.start();
const stopSnapshots = startSnapshots(ctx);
const app = createApp(ctx, { scheduler });
const server = serve({ fetch: app.fetch, port: cfg.port, hostname: cfg.host }, (info) => {
  ctx.log.info(`X-Cache ${cfg.version} listening on http://${info.address}:${info.port} (data: ${cfg.dataDir})`);
});
const shutdown = () => { scheduler.stop(); stopSnapshots(); server.close(); try { ctx.db.close(); } catch { /* ignore */ } process.exit(0); };
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
