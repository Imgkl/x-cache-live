/** Entry point: node server/dist/index.js */
import { serve } from "@hono/node-server";
import { loadConfig } from "./config.js";
import { createContext } from "./context.js";
import { createApp } from "./app.js";
import { Scheduler } from "./jobs/scheduler.js";
import { startSnapshots } from "./jobs/snapshot.js";
import { zoneOf } from "./time.js";

const tz = process.env.TZ;
const cfg = loadConfig();
process.env.TZ = cfg.timeZone; // the budget month follows the process clock, which knows fewer spellings
const ctx = createContext(cfg);
const scheduler = new Scheduler(ctx);
if (cfg.scheduler) scheduler.start();
const stopSnapshots = startSnapshots(ctx);
const app = createApp(ctx, { scheduler });
const server = serve({ fetch: app.fetch, port: cfg.port, hostname: cfg.host }, (info) => {
  ctx.log.info(`X-Cache ${cfg.version} listening on http://${info.address}:${info.port} (data: ${cfg.dataDir})`);
  if (!zoneOf(tz)) ctx.log.warn(`${tz ? `TZ "${tz}" is not a time zone` : "TZ is not set"}, so times are in UTC. Set it in compose.yaml to a name like Europe/Berlin`);
});
const shutdown = () => { scheduler.stop(); stopSnapshots(); server.close(); try { ctx.db.close(); } catch { /* ignore */ } process.exit(0); };
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
