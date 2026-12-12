-- Phase 6: 52-bit permissions, Channel Webhooks, Bot Accounts, and Message Masquerade.
ALTER TABLE users ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN bot_owner_id TEXT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE users ADD COLUMN bot_token_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_users_bot_owner ON users(bot_owner_id);
CREATE INDEX IF NOT EXISTS idx_users_bot_token_hash ON users(bot_token_hash);

CREATE TABLE IF NOT EXISTS channel_webhooks (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bot_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    avatar_url TEXT,
    token_hash TEXT NOT NULL,
    token_secret TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_channel_webhooks_channel ON channel_webhooks(channel_id);

ALTER TABLE messages ADD COLUMN webhook_id TEXT;
ALTER TABLE messages ADD COLUMN masquerade_name TEXT;
ALTER TABLE messages ADD COLUMN masquerade_avatar TEXT;
ALTER TABLE messages ADD COLUMN masquerade_color TEXT;
