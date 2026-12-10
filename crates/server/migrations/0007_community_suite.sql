-- 0007: Community & TeamSpeak/Discord Pro Suite
-- Presence modes, AFK voice settings, channel categories & overrides,
-- voice channel limits/bitrate/password, member timeouts, managed invites,
-- audit logs, pinned messages, threads, custom server emojis, and soundboard.

-- 1. User presence status ('online' | 'idle' | 'dnd' | 'invisible')
ALTER TABLE users ADD COLUMN presence_status TEXT NOT NULL DEFAULT 'online';

-- 2. Guild AFK channel settings
ALTER TABLE guilds ADD COLUMN afk_channel_id TEXT;
ALTER TABLE guilds ADD COLUMN afk_timeout_secs INTEGER NOT NULL DEFAULT 300;

-- 3. Channel categories
CREATE TABLE IF NOT EXISTS channel_categories (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_categories_guild ON channel_categories(guild_id, position, created_at);

-- 4. Channel settings (category, position, voice user_limit, bitrate, password)
ALTER TABLE channels ADD COLUMN category_id TEXT;
ALTER TABLE channels ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channels ADD COLUMN user_limit INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channels ADD COLUMN bitrate INTEGER NOT NULL DEFAULT 64000;
ALTER TABLE channels ADD COLUMN password_hash TEXT;

-- 5. Per-channel role permission overrides
CREATE TABLE IF NOT EXISTS channel_overrides (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    role_id TEXT NOT NULL REFERENCES guild_roles(id) ON DELETE CASCADE,
    allow_perms INTEGER NOT NULL DEFAULT 0,
    deny_perms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (channel_id, role_id)
);

-- 6. Member temporary timeout
ALTER TABLE guild_members ADD COLUMN timed_out_until INTEGER;

-- 7. Managed server invite links with expiry & max uses
CREATE TABLE IF NOT EXISTS guild_invites (
    code TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    max_uses INTEGER NOT NULL DEFAULT 0,
    uses INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guild_invites_guild ON guild_invites(guild_id, created_at DESC);

-- 8. Server audit logs
CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    actor_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target_id TEXT,
    details TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_guild ON audit_logs(guild_id, created_at DESC);

-- 9. Pinned messages
ALTER TABLE messages ADD COLUMN pinned_at INTEGER;
ALTER TABLE messages ADD COLUMN pinned_by TEXT;
CREATE INDEX IF NOT EXISTS idx_messages_pinned ON messages(channel_id, pinned_at DESC);

-- 10. Message threads
CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    parent_message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_threads_channel ON threads(channel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS thread_messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thread_messages_thread ON thread_messages(thread_id, created_at ASC);

-- 11. Custom server emojis
CREATE TABLE IF NOT EXISTS guild_emojis (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    UNIQUE(guild_id, name)
);
CREATE INDEX IF NOT EXISTS idx_guild_emojis_guild ON guild_emojis(guild_id, created_at ASC);

-- 12. Server soundboard clips
CREATE TABLE IF NOT EXISTS guild_sounds (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '🔊',
    mime TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guild_sounds_guild ON guild_sounds(guild_id, created_at ASC);

-- Grant VIEW_CHANNEL (1<<14=16384), USE_SOUNDBOARD (1<<15=32768), POKE_MEMBERS (1<<16=65536)
-- to existing @everyone default roles so existing servers keep seamless access.
UPDATE guild_roles
SET permissions = permissions | 114688
WHERE is_default = 1;
