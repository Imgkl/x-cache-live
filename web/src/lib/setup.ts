/** First-time setup: the sums and address checks behind the page. Pure (unit-tested). */

/** X never gives out more than its latest 800 bookmarks. */
export const X_MOST = 800;

/** What bringing in `n` posts takes, from real imports: about 1.6 s (three at a time) and $0.006 each, X and sorting together. */
export const estimate = (n: number) => ({ minutes: Math.max(1, Math.round((15 + n * 1.6) / 60)), usd: n * 0.006 });

/** "about 3 minutes left", from how fast this run has been going since `since` (ms), or the usual speed until that says something. */
export function timeLeft(done: number, total: number, since: { at: number; done: number } | null, now: number): string {
  const got = since ? done - since.done : 0;
  const each = got >= 3 ? (now - since!.at) / got : 1600;
  const min = ((total - done) * each) / 60_000;
  if (min < 0.75) return "less than a minute left";
  const m = Math.round(min);
  return `about ${m} minute${m === 1 ? "" : "s"} left`;
}

/** Where the app is open now, and what to do when X may not send people back there. X documents https addresses and http://127.0.0.1. */
export function addressHelp(origin: string): null | { kind: "localhost"; open: string } | { kind: "plain"; origin: string; port: string; tunnel: string; open: string; serve: string } {
  const u = new URL(origin);
  if (u.protocol === "https:" || u.hostname === "127.0.0.1") return null;
  const port = u.port || "80";
  const open = `http://127.0.0.1:${port}`;
  if (u.hostname === "localhost") return { kind: "localhost", open };
  return { kind: "plain", origin: u.origin, port, tunnel: `ssh -N -L ${port}:${u.hostname}:${port} you@${u.hostname}`, open, serve: `sudo tailscale serve --bg ${port}` };
}

export const count = (n: number, one: string, many = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
