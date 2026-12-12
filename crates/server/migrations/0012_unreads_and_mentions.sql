-- 0012: Cross-device unread & mention read_states (Write-Coalescing Acker) and parsed mention metadata.

CREATE TABLE IF NOT EXISTS read_states (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL CHECK (scope IN ('channel', 'dm', 'group')),
    target_id TEXT NOT NULL,
    last_read_message_id TEXT,
    last_read_at INTEGER NOT NULL DEFAULT 0,
    mention_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, scope, target_id)
);

CREATE INDEX IF NOT EXISTS idx_read_states_user ON read_states(user_id, scope);

ALTER TABLE messages ADD COLUMN mentions_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE messages ADD COLUMN mentions_everyone INTEGER NOT NULL DEFAULT 0;
