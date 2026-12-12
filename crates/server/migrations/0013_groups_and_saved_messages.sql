-- Phase 5: Group Direct Messages (up to 25 friends, optional Post-Quantum E2EE) & Group Reactions.
CREATE TABLE IF NOT EXISTS dm_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_encrypted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dm_group_members (
    group_id TEXT NOT NULL REFERENCES dm_groups(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_dm_group_members_user ON dm_group_members(user_id);

CREATE TABLE IF NOT EXISTS dm_group_messages (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES dm_groups(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL,
    reply_to_id TEXT,
    system_event TEXT,
    encryption_version INTEGER NOT NULL DEFAULT 0,
    e2ee_epoch INTEGER,
    sender_device_id TEXT,
    created_at INTEGER NOT NULL,
    edited_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_dm_group_messages_group_created
    ON dm_group_messages(group_id, created_at DESC);

CREATE TABLE IF NOT EXISTS dm_group_reactions (
    message_id TEXT NOT NULL REFERENCES dm_group_messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
);
