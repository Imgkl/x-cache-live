-- 004: folder-matching tags (update 3). Forward-only, additive; safe on any update-2 database.
-- Every topic folder has a matching tag (label derived from the folder name unless overridden; can be switched off).
ALTER TABLE folders ADD COLUMN tag_label TEXT;                         -- NULL = derived from the folder name
ALTER TABLE folders ADD COLUMN tag_enabled INTEGER NOT NULL DEFAULT 1;
-- Review labels: the old folder's tag added when a post moved away (removed again on Undo)
ALTER TABLE label_reviews ADD COLUMN added_tag TEXT;
-- Re-tag library: Jev's tag answers per post, keyed by the question set (so a stopped run resumes and a dry run can be applied for free)
CREATE TABLE retag_answers (
  item_id      TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  sig          TEXT NOT NULL,
  answers_json TEXT NOT NULL,
  run_id       INTEGER,
  at           TEXT NOT NULL
);
