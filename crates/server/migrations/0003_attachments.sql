-- Priority 3: file and image attachments for text channels and Direct Messages.

CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('channel', 'dm')),
    scope_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

ALTER TABLE messages ADD COLUMN attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL;
ALTER TABLE dm_messages ADD COLUMN attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL;
