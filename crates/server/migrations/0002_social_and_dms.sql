-- Priority 2: message edits, guild roles & bans, user blocks, and Direct Messages.

ALTER TABLE messages ADD COLUMN edited_at INTEGER;

ALTER TABLE guild_members ADD COLUMN role TEXT NOT NULL DEFAULT 'member'
    CHECK (role IN ('owner', 'admin', 'member'));

UPDATE guild_members
SET role = 'owner'
WHERE EXISTS (
    SELECT 1 FROM guilds g
    WHERE g.id = guild_members.guild_id AND g.owner_id = guild_members.user_id
);

CREATE TABLE guild_bans (
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
);

CREATE TABLE blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE dm_messages (
    id TEXT PRIMARY KEY,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    edited_at INTEGER
);
CREATE INDEX dm_pair_time ON dm_messages (sender_id, recipient_id, created_at);
CREATE INDEX dm_recip_time ON dm_messages (recipient_id, sender_id, created_at);
