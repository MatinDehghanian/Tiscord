-- 0008: Server Pro Suite
-- Server Icon & Banner & Description, User Banner & Bio, Role Hoist & Icon,
-- Channel Slowmode, Ban Reasons, AutoMod, Custom Stickers, and Server Templates.

-- 1 & 2. Server Icon, Banner, Description
ALTER TABLE guilds ADD COLUMN icon_updated_at INTEGER;
ALTER TABLE guilds ADD COLUMN banner_updated_at INTEGER;
ALTER TABLE guilds ADD COLUMN description TEXT NOT NULL DEFAULT '';

-- 3. User Profile Banner & Bio
ALTER TABLE users ADD COLUMN banner_updated_at INTEGER;
ALTER TABLE users ADD COLUMN bio TEXT;

-- 6 & 8. Role Hoist (group separately in members list) & Role Icon
ALTER TABLE guild_roles ADD COLUMN hoist INTEGER NOT NULL DEFAULT 0;
ALTER TABLE guild_roles ADD COLUMN icon TEXT NOT NULL DEFAULT '';

-- 13. Ban Reasons & Moderator attribution
ALTER TABLE guild_bans ADD COLUMN reason TEXT NOT NULL DEFAULT '';
ALTER TABLE guild_bans ADD COLUMN banned_by TEXT;

-- 15. Text Channel Slowmode (seconds between messages, 0 = off)
ALTER TABLE channels ADD COLUMN slowmode_secs INTEGER NOT NULL DEFAULT 0;

-- 14. Server AutoMod configuration
CREATE TABLE IF NOT EXISTS guild_automod (
    guild_id TEXT PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 0,
    blocked_words TEXT NOT NULL DEFAULT '',
    block_links INTEGER NOT NULL DEFAULT 0,
    max_mentions INTEGER NOT NULL DEFAULT 0,
    action TEXT NOT NULL DEFAULT 'block',
    timeout_secs INTEGER NOT NULL DEFAULT 300,
    updated_at INTEGER NOT NULL DEFAULT 0
);

-- 17. Custom Server Stickers
CREATE TABLE IF NOT EXISTS guild_stickers (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guild_stickers_guild ON guild_stickers(guild_id, created_at ASC);

-- 19. Server Templates
CREATE TABLE IF NOT EXISTS guild_templates (
    code TEXT PRIMARY KEY,
    source_guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    snapshot_json TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    uses INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guild_templates_guild ON guild_templates(source_guild_id, created_at DESC);
