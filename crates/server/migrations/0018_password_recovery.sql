ALTER TABLE users ADD COLUMN recovery_digest TEXT;
ALTER TABLE users ADD COLUMN recovery_expires_at INTEGER;
ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0;
