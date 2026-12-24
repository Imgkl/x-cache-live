-- 002: full text of long posts (X note_tweet, or the longer seed snapshot text), shown in the detail view (§10.1)
ALTER TABLE items ADD COLUMN full_text TEXT;
-- api_calls.run_id lookups for the Activity log
CREATE INDEX api_calls_run ON api_calls(run_id);
