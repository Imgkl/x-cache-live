/** Reuse of paid answers in accuracy tests: the same request to the same model isn't sent twice. */
import type { DB } from "../db/index.js";
import { nowIso, sha256 } from "../util.js";

/** About three full tests' worth. */
const KEEP = 4000;

export class Answers {
  reused = 0; asked = 0;
  private seen = new Set<string>();
  /** fresh: ask everything again (still remembering the new answers). */
  constructor(private db: DB, private fresh = false) {}

  key(provider: string, url: string, body: string) { return sha256(`${provider}\n${url}\n${body}`); }

  /** The stored answer; none the second time a test asks, because that is a retry of an answer it couldn't use. */
  get(key: string): any | null {
    const again = this.seen.has(key);
    this.seen.add(key);
    const row = this.fresh || again ? undefined : this.db.prepare("SELECT json FROM answers WHERE key=?").get(key) as { json: string } | undefined;
    if (!row) { this.asked++; return null; }
    this.db.prepare("UPDATE answers SET used_at=? WHERE key=?").run(nowIso(), key);
    this.reused++;
    return JSON.parse(row.json);
  }
  put(key: string, json: unknown) {
    this.db.prepare("INSERT INTO answers (key, json, used_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json, used_at=excluded.used_at").run(key, JSON.stringify(json), nowIso());
  }
  prune() { this.db.prepare("DELETE FROM answers WHERE key NOT IN (SELECT key FROM answers ORDER BY used_at DESC LIMIT ?)").run(KEEP); }
}
