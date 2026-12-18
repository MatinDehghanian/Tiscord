-- C09 (Private threads & auto-lock), B01 (Bot slash commands & ephemeral interactions), B02 (Rich Presence).

ALTER TABLE threads ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0;
ALTER TABLE threads ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE threads ADD COLUMN auto_archive_mins INTEGER NOT NULL DEFAULT 1440;
ALTER TABLE threads ADD COLUMN last_activity_at INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS thread_members (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, user_id)
);

CREATE TABLE IF NOT EXISTS bot_slash_commands (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    guild_id TEXT REFERENCES guilds(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    UNIQUE(bot_id, guild_id, name)
);

CREATE TABLE IF NOT EXISTS bot_interactions (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('slash', 'button', 'select', 'modal')),
    payload_json TEXT NOT NULL,
    response_content TEXT,
    ephemeral INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_interactions_channel ON bot_interactions(channel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_rich_presence (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    app_name TEXT NOT NULL,
    details TEXT,
    state TEXT,
    join_secret TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
);
