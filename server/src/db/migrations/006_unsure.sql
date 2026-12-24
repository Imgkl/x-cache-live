-- Unsure is a column, not a state and not a tag. state stays filed/to_sort/confirmed.
ALTER TABLE items ADD COLUMN unsure INTEGER NOT NULL DEFAULT 0;
