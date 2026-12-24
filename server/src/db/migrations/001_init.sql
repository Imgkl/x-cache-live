-- 001_init.sql (spec §4)
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);

CREATE TABLE folders (
  slug         TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  description  TEXT NOT NULL,
  typical      TEXT NOT NULL DEFAULT '',
  position     INTEGER NOT NULL,
  design       INTEGER NOT NULL DEFAULT 0,
  hue          INTEGER NOT NULL DEFAULT 0,
  covers_json  TEXT NOT NULL DEFAULT '[]',
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  origin       TEXT NOT NULL DEFAULT 'seed'
);

CREATE TABLE items (
  id              TEXT PRIMARY KEY,
  source          TEXT NOT NULL CHECK (source IN ('seed','sync')),
  status          TEXT NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active','removed_on_x','archived','unavailable')),
  state           TEXT NOT NULL CHECK (state IN ('filed','to_sort','confirmed')),
  folder_slug     TEXT REFERENCES folders(slug),
  suggested_slug  TEXT,
  save_seq        INTEGER NOT NULL UNIQUE,
  tweet_created_at TEXT,
  fetched_at      TEXT,
  ingested_at     TEXT NOT NULL,
  filed_at        TEXT,
  is_new          INTEGER NOT NULL DEFAULT 0,
  x_seen_at       TEXT,
  removed_detected_at TEXT,
  archived_at     TEXT,
  data_json       TEXT NOT NULL,
  text_block      TEXT NOT NULL,
  model_images_json TEXT NOT NULL DEFAULT '[]',
  caption         TEXT,
  caption_model   TEXT,
  tags_json       TEXT NOT NULL DEFAULT '[]',
  current_decision_id INTEGER REFERENCES decisions(id)
);
CREATE INDEX items_state ON items(state, status);
CREATE INDEX items_folder ON items(folder_slug, status);
CREATE INDEX items_saveseq ON items(save_seq DESC);

CREATE TABLE embeddings (
  item_id     TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  model       TEXT NOT NULL,
  dim         INTEGER NOT NULL,
  vector      BLOB NOT NULL,
  input_hash  TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL CHECK (kind IN ('refresh','fetch_all','dry_run','reclassify','unbookmark','seed_setup','eval','test','suggest')),
  trigger     TEXT NOT NULL CHECK (trigger IN ('manual','schedule')),
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL CHECK (status IN ('running','ok','partial','failed','cancelled')),
  params_json TEXT NOT NULL DEFAULT '{}',
  stats_json  TEXT NOT NULL DEFAULT '{}',
  cost_x REAL NOT NULL DEFAULT 0, cost_openai REAL NOT NULL DEFAULT 0,
  cost_gemini REAL NOT NULL DEFAULT 0, cost_typesafe REAL NOT NULL DEFAULT 0,
  error       TEXT,
  result_json TEXT
);

CREATE TABLE api_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER REFERENCES runs(id),
  provider TEXT NOT NULL CHECK (provider IN ('x','openai','gemini','typesafe','syndication')),
  endpoint TEXT NOT NULL, http_status INTEGER, ms INTEGER, attempt INTEGER NOT NULL DEFAULT 1,
  units_json TEXT NOT NULL DEFAULT '{}',
  cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  run_id INTEGER REFERENCES runs(id),
  created_at TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  taxonomy_version INTEGER NOT NULL,
  rules_json TEXT,
  knn_json   TEXT,
  luna_json  TEXT,
  jev_json   TEXT,
  outcome    TEXT NOT NULL CHECK (outcome IN ('rule','auto_filed','to_sort','error')),
  final_slug TEXT,
  confidence REAL,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  cost_usd REAL NOT NULL DEFAULT 0,
  models_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX decisions_item ON decisions(item_id, created_at DESC);

CREATE TABLE corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL REFERENCES items(id),
  from_slug TEXT, to_slug TEXT NOT NULL,
  decision_id INTEGER REFERENCES decisions(id),
  made_rule_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE folder_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER REFERENCES runs(id),
  created_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','dismissed')),
  name TEXT NOT NULL, slug TEXT NOT NULL, description TEXT NOT NULL, typical TEXT NOT NULL DEFAULT '',
  item_ids_json TEXT NOT NULL
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
