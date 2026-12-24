-- 003: label review (user-confirmed labels) + reviewable taxonomy changes (folders → tags). Forward-only, additive.
-- label_source: NULL = label came from the Oct 7 keyword sorter (seed) or the classifier; 'user' = confirmed by you.
ALTER TABLE items ADD COLUMN label_source TEXT;
-- the seed folder an item had before any review or taxonomy change (used to add the converted tag later)
ALTER TABLE items ADD COLUMN orig_folder_slug TEXT;
UPDATE items SET orig_folder_slug = folder_slug WHERE source = 'seed' AND orig_folder_slug IS NULL;
-- posts you already filed yourself (To sort, Move to) count as your labels
UPDATE items SET label_source = 'user' WHERE state = 'confirmed' AND label_source IS NULL;
-- "not for" half of a folder description (what does NOT belong here), fed to every layer
ALTER TABLE folders ADD COLUMN not_for TEXT NOT NULL DEFAULT '';

CREATE TABLE label_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch TEXT NOT NULL,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  eval_dir TEXT,
  action TEXT NOT NULL CHECK (action IN ('accept','keep','other')),
  from_slug TEXT,
  to_slug TEXT NOT NULL,
  prev_state TEXT NOT NULL,
  prev_label_source TEXT,
  prev_filed_at TEXT,
  correction_id INTEGER,
  created_at TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX label_reviews_item ON label_reviews(item_id);
CREATE INDEX label_reviews_batch ON label_reviews(batch);

CREATE TABLE taxonomy_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('preview','applied','rolled_back','discarded')),
  from_version INTEGER NOT NULL,
  to_version INTEGER,
  plan_json TEXT NOT NULL,
  proposals_json TEXT NOT NULL DEFAULT '[]',
  overrides_json TEXT NOT NULL DEFAULT '{}',
  snapshot_json TEXT,
  backup_file TEXT,
  applied_at TEXT,
  rolled_back_at TEXT,
  result_json TEXT
);
