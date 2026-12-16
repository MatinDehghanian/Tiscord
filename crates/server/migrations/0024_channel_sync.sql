-- An explicit operator grant is required even for an enrolled media peer.
-- Changing the channel gives it a new stream identity and sequence space.
CREATE TABLE sync_streams (
    backend TEXT PRIMARY KEY NOT NULL REFERENCES media_peers(backend) ON DELETE CASCADE,
    node TEXT NOT NULL,
    channel TEXT NOT NULL,
    stream TEXT UNIQUE NOT NULL,
    seq INTEGER NOT NULL DEFAULT 0,
    closed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sync_by_channel ON sync_streams(channel);
CREATE INDEX sync_message_page ON messages(channel_id, id);

CREATE TABLE sync_outbox (
    stream TEXT NOT NULL REFERENCES sync_streams(stream) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    message_id TEXT NOT NULL,
    document TEXT,
    PRIMARY KEY(stream, seq)
) WITHOUT ROWID;

-- Only the message projection and its channel-scoped attachment manifest cross
-- the trust boundary. Encrypted bodies are never parsed.
CREATE VIEW sync_documents AS
SELECT m.channel_id, m.id, json_object(
    'id',m.id,'author_id',m.author_id,'content',m.content,'created_at',m.created_at,
    'edited_at',m.edited_at,'reply_to_id',m.reply_to_id,'pinned_at',m.pinned_at,
    'encryption_version',m.encryption_version,'epoch',m.e2ee_epoch,'device',m.sender_device_id,
    'attachments',json((SELECT json_group_array(json_object(
        'id',a.id,'name',a.filename,'mime',a.mime,'size',a.size,'sha256',a.sha256,
        'position',ma.position,'spoiler',a.spoiler))
        FROM message_attachments ma JOIN attachments a ON a.id=ma.attachment_id
        WHERE ma.message_kind='channel' AND ma.message_id=m.id
          AND a.scope='channel' AND a.scope_id=m.channel_id AND a.subscope=''))
) AS document FROM messages m;

-- All message writers (including webhooks and cascades) use the same transaction.
CREATE VIEW sync_dirty AS SELECT channel_id,id FROM messages WHERE 0;
CREATE TRIGGER sync_enqueue INSTEAD OF INSERT ON sync_dirty BEGIN
    UPDATE sync_streams SET seq=seq+1 WHERE channel=NEW.channel_id AND closed=0;
    INSERT INTO sync_outbox(stream,seq,message_id,document)
      SELECT s.stream,s.seq,NEW.id,d.document FROM sync_streams s
      LEFT JOIN sync_documents d ON d.id=NEW.id AND d.channel_id=s.channel
      WHERE s.channel=NEW.channel_id AND s.closed=0;
    DELETE FROM sync_outbox WHERE (stream,seq) IN
      (SELECT stream,seq-2048 FROM sync_streams WHERE channel=NEW.channel_id AND closed=0);
END;

CREATE TRIGGER sync_create AFTER INSERT ON messages
WHEN EXISTS(SELECT 1 FROM sync_streams WHERE channel=NEW.channel_id AND closed=0)
BEGIN INSERT INTO sync_dirty VALUES(NEW.channel_id,NEW.id); END;
CREATE TRIGGER sync_edit AFTER UPDATE ON messages
WHEN EXISTS(SELECT 1 FROM sync_streams WHERE channel=NEW.channel_id AND closed=0)
BEGIN INSERT INTO sync_dirty VALUES(NEW.channel_id,NEW.id); END;
CREATE TRIGGER sync_delete AFTER DELETE ON messages
WHEN EXISTS(SELECT 1 FROM sync_streams WHERE channel=OLD.channel_id AND closed=0)
BEGIN INSERT INTO sync_dirty VALUES(OLD.channel_id,OLD.id); END;
CREATE TRIGGER sync_link AFTER INSERT ON message_attachments WHEN NEW.message_kind='channel'
BEGIN
    INSERT INTO sync_dirty SELECT channel_id,id FROM messages WHERE id=NEW.message_id
        AND channel_id IN (SELECT channel FROM sync_streams WHERE closed=0);
END;
CREATE TRIGGER sync_unlink AFTER DELETE ON message_attachments WHEN OLD.message_kind='channel'
BEGIN
    INSERT INTO sync_dirty SELECT channel_id,id FROM messages WHERE id=OLD.message_id
        AND channel_id IN (SELECT channel FROM sync_streams WHERE closed=0);
END;
CREATE TRIGGER sync_close BEFORE DELETE ON channels BEGIN
    DELETE FROM sync_outbox WHERE stream IN (SELECT stream FROM sync_streams WHERE channel=OLD.id);
    UPDATE sync_streams SET closed=1,seq=seq+1 WHERE channel=OLD.id;
END;
CREATE TRIGGER sync_revoke AFTER UPDATE OF revoked ON media_peers WHEN NEW.revoked IS NOT NULL
BEGIN DELETE FROM sync_streams WHERE backend=NEW.backend; END;
