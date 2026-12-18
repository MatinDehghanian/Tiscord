-- A05: User TOTP two-factor authentication (independent of admin login).
CREATE TABLE IF NOT EXISTS user_totp (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret_b32 TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    last_used_step INTEGER,
    recovery_hashes_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    enabled_at INTEGER
);
