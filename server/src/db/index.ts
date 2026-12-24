import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nowIso } from "../util.js";

export type DB = Database.Database;
const MIG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

export function openDb(file: string): DB {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db);
  countLibraryWrites(db);
  return db;
}

const writes = new WeakMap<DB, number>();
/** Goes up with every write to a table the library is built from. SQLite does the counting, so no write can be forgotten. */
export const libraryWrites = (db: DB) => writes.get(db) ?? 0;

function countLibraryWrites(db: DB) {
  db.function("library_written", () => { writes.set(db, libraryWrites(db) + 1); return null; });
  // TEMP: they belong to this connection and never reach the file
  for (const t of ["items", "folders", "decisions", "embeddings"]) for (const op of ["INSERT", "UPDATE", "DELETE"])
    db.exec(`CREATE TEMP TRIGGER written_${t}_${op} AFTER ${op} ON ${t} BEGIN SELECT library_written(); END`);
}

/** Forward-only numbered migrations, each applied in its own transaction and recorded. */
export function migrate(db: DB) {
  const files = fs.readdirSync(MIG_DIR).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
  const applied = new Set<number>(
    hasTable ? (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version) : [],
  );
  for (const f of files) {
    const v = Number(f.slice(0, 3));
    if (applied.has(v)) continue;
    const sql = fs.readFileSync(path.join(MIG_DIR, f), "utf8");
    db.transaction(() => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(v, nowIso());
    })();
  }
}
