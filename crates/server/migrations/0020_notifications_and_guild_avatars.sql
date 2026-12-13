CREATE TABLE notification_preferences (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL CHECK (scope IN ('guild', 'channel', 'dm', 'group')),
    target_id TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('all', 'mentions', 'mute')),
    PRIMARY KEY (user_id, scope, target_id)
);

CREATE TABLE push_subscriptions (
    endpoint TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_version INTEGER NOT NULL,
    subscription TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);

CREATE TABLE push_credentials (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    private_key TEXT NOT NULL
);

ALTER TABLE guild_members ADD COLUMN avatar_key TEXT;
ALTER TABLE guild_members ADD COLUMN avatar_data BLOB;
ALTER TABLE guild_members ADD COLUMN avatar_mime TEXT;
CREATE UNIQUE INDEX guild_member_avatar_key ON guild_members(avatar_key) WHERE avatar_key IS NOT NULL;
