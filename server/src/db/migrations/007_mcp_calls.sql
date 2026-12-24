-- One row per MCP tool call (read-only retrieval), for the usage graph and log in Settings › MCP.
CREATE TABLE mcp_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  tool TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '{}',
  results INTEGER,
  ms INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  client TEXT
);
CREATE INDEX mcp_calls_at ON mcp_calls(at);
