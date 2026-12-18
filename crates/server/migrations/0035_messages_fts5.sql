-- S08: Full-text search index (FTS5 with unicode61 tokenizer for Persian & English).
-- Only non-encrypted messages in non-encrypted guilds are indexed.

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    content,
    channel_id UNINDEXED,
    tokenize = 'unicode61'
);

-- Backfill existing non-encrypted messages from non-encrypted guilds.
INSERT INTO messages_fts (rowid, content, channel_id)
SELECT m.rowid, m.content, m.channel_id
FROM messages m
JOIN channels c ON c.id = m.channel_id
JOIN guilds g ON g.id = c.guild_id
WHERE m.encryption_version = 0 AND g.is_encrypted = 0;

CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages
WHEN NEW.encryption_version = 0
  AND EXISTS (
      SELECT 1 FROM channels c
      JOIN guilds g ON g.id = c.guild_id
      WHERE c.id = NEW.channel_id AND g.is_encrypted = 0
  )
BEGIN
    INSERT INTO messages_fts (rowid, content, channel_id)
    VALUES (NEW.rowid, NEW.content, NEW.channel_id);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages
BEGIN
    DELETE FROM messages_fts WHERE rowid = OLD.rowid;
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF content, encryption_version ON messages
BEGIN
    DELETE FROM messages_fts WHERE rowid = OLD.rowid;
    INSERT INTO messages_fts (rowid, content, channel_id)
    SELECT NEW.rowid, NEW.content, NEW.channel_id
    WHERE NEW.encryption_version = 0
      AND EXISTS (
          SELECT 1 FROM channels c
          JOIN guilds g ON g.id = c.guild_id
          WHERE c.id = NEW.channel_id AND g.is_encrypted = 0
      );
END;
