-- Update 4: forward "taxonomy restore" (Misc + Indie tools / apps back as folders) and the unbookmark queue.
-- Only adds a table and a column; the restore itself runs once at start-up (labels/restore.ts) and is recorded in settings.
CREATE TABLE restore_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  to_slug TEXT NOT NULL,
  prev_folder TEXT,
  prev_state TEXT NOT NULL,
  prev_label_source TEXT,
  prev_filed_at TEXT,
  prev_suggested TEXT,
  created_at TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX restore_moves_item ON restore_moves(item_id);
ALTER TABLE items ADD COLUMN unbookmark_queued_at TEXT;
