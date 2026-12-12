-- 0011: Autumn-style media pipeline (SHA-256 deduplication, ThumbHash, WebP previews, dimensions,
-- spoilers, orphan reaper timestamps) and multi-attachment support per message.

CREATE TABLE IF NOT EXISTS file_hashes (
    sha256 TEXT PRIMARY KEY,
    disk_path TEXT NOT NULL,
    preview_path TEXT,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    thumbhash_b64 TEXT,
    animated INTEGER NOT NULL DEFAULT 0,
    has_preview INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

ALTER TABLE attachments ADD COLUMN sha256 TEXT REFERENCES file_hashes(sha256) ON DELETE SET NULL;
ALTER TABLE attachments ADD COLUMN width INTEGER;
ALTER TABLE attachments ADD COLUMN height INTEGER;
ALTER TABLE attachments ADD COLUMN thumbhash_b64 TEXT;
ALTER TABLE attachments ADD COLUMN spoiler INTEGER NOT NULL DEFAULT 0;
ALTER TABLE attachments ADD COLUMN attached_at INTEGER;
ALTER TABLE attachments ADD COLUMN subscope TEXT NOT NULL DEFAULT '';

-- Backfill existing attachments as attached so background orphan cleanup never deletes legacy files.
UPDATE attachments SET attached_at = created_at WHERE attached_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_attachments_orphan ON attachments(attached_at, created_at);
CREATE INDEX IF NOT EXISTS idx_attachments_sha256 ON attachments(sha256);

CREATE TABLE IF NOT EXISTS message_attachments (
    message_kind TEXT NOT NULL CHECK (message_kind IN ('channel', 'thread', 'dm', 'group')),
    message_id TEXT NOT NULL,
    attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (message_kind, message_id, attachment_id)
);

CREATE INDEX IF NOT EXISTS idx_message_attachments_lookup
    ON message_attachments(message_kind, message_id, position ASC);

INSERT OR IGNORE INTO message_attachments (message_kind, message_id, attachment_id, position)
SELECT 'channel', id, attachment_id, 0 FROM messages WHERE attachment_id IS NOT NULL;

INSERT OR IGNORE INTO message_attachments (message_kind, message_id, attachment_id, position)
SELECT 'dm', id, attachment_id, 0 FROM dm_messages WHERE attachment_id IS NOT NULL;
