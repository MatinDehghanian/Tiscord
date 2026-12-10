-- Rich chat (message replies, emoji reactions) and user profiles (custom status & avatars).

ALTER TABLE users ADD COLUMN status_text TEXT;
ALTER TABLE users ADD COLUMN avatar_mime TEXT;
ALTER TABLE users ADD COLUMN avatar_updated_at INTEGER;

ALTER TABLE messages ADD COLUMN reply_to_id TEXT REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE dm_messages ADD COLUMN reply_to_id TEXT REFERENCES dm_messages(id) ON DELETE SET NULL;

CREATE TABLE message_reactions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
);
CREATE INDEX msg_reactions_by_msg ON message_reactions (message_id);

CREATE TABLE dm_reactions (
    message_id TEXT NOT NULL REFERENCES dm_messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
);
CREATE INDEX dm_reactions_by_msg ON dm_reactions (message_id);
