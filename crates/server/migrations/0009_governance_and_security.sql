-- 0009: Instance Governance, Role-Based Server Creation Quotas, and Server Security Controls.

-- Role-based server creation quota (effective on roles inside the Primary Hub Server).
-- 0 = cannot create servers, >0 = max servers owned, -1 = unlimited.
ALTER TABLE guild_roles ADD COLUMN max_owned_servers INTEGER NOT NULL DEFAULT 0;

-- Backfill new default member permissions on existing @everyone roles:
-- PERM_ATTACH_FILES (1<<18) | PERM_ADD_REACTIONS (1<<19) | PERM_CREATE_THREADS (1<<20) = 1835008.
UPDATE guild_roles SET permissions = permissions | 1835008 WHERE is_default = 1;

-- Per-server security settings: anti-raid verification level & pause invites lockdown.
ALTER TABLE guilds ADD COLUMN verification_level INTEGER NOT NULL DEFAULT 0;
ALTER TABLE guilds ADD COLUMN invites_paused INTEGER NOT NULL DEFAULT 0;

-- Singleton instance governance & security policy table.
CREATE TABLE IF NOT EXISTS app_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    primary_guild_id TEXT REFERENCES guilds(id) ON DELETE SET NULL,
    instance_owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    registration_mode TEXT NOT NULL DEFAULT 'open',
    auto_join_primary INTEGER NOT NULL DEFAULT 0,
    max_channels_per_guild INTEGER NOT NULL DEFAULT 50,
    max_categories_per_guild INTEGER NOT NULL DEFAULT 20,
    max_roles_per_guild INTEGER NOT NULL DEFAULT 30,
    max_members_per_guild INTEGER NOT NULL DEFAULT 500,
    max_upload_mb INTEGER NOT NULL DEFAULT 10,
    updated_at INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO app_settings (id) VALUES (1);
