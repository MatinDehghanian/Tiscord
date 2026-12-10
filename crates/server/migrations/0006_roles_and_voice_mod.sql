-- Custom server roles, granular bitmask permissions, and server-side voice moderation flags.

CREATE TABLE guild_roles (
    id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#99aab5',
    permissions INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX guild_roles_guild ON guild_roles (guild_id, position DESC);

CREATE TABLE member_roles (
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id TEXT NOT NULL REFERENCES guild_roles(id) ON DELETE CASCADE,
    PRIMARY KEY (guild_id, user_id, role_id)
);
CREATE INDEX member_roles_user ON member_roles (guild_id, user_id);

ALTER TABLE guild_members ADD COLUMN server_muted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE guild_members ADD COLUMN server_deafened INTEGER NOT NULL DEFAULT 0;
