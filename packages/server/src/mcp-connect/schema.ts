// ---------- 外部 AI 连接的表结构（拼进 db.ts 的 DDL） ----------
// mcp_connections 一行 = 某人允许某个 AI 进他的一个空间；mcp_tokens 是发给它的令牌，只存 sha256。
// 外键指着 space_members：人不在那个空间了（被移出、自己退出、删号、删空间），授权和令牌跟着没，不用另外判。
// 续期令牌换新后旧的那行留着（replaced_at）：过了宽限还有人拿它来续，说明令牌被别人拿走过（store.ts）。

export const MCP_CONNECT_DDL = `
CREATE TABLE IF NOT EXISTS mcp_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  FOREIGN KEY (space_id, user_id) REFERENCES space_members(space_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_mcp_connections_user ON mcp_connections(user_id);
CREATE TABLE IF NOT EXISTS mcp_tokens (
  hash TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at TIMESTAMPTZ NOT NULL,
  replaced_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_connection ON mcp_tokens(connection_id);
`
