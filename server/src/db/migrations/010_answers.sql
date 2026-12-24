-- Answers an accuracy test already paid for, by the exact request (post, folders, guide, examples, model).
-- A later test asks again only where something in the request changed.
CREATE TABLE answers (
  key      TEXT PRIMARY KEY,
  json     TEXT NOT NULL,
  used_at  TEXT NOT NULL
);
CREATE INDEX answers_used ON answers(used_at);
