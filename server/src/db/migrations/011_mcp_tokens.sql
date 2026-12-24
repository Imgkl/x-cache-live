-- which agent's token made each read (its name; there was only one token until now)
ALTER TABLE mcp_calls ADD COLUMN token TEXT;
UPDATE mcp_calls SET token = 'First token';
