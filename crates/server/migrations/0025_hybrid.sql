-- A voice peer and even a read-only sync grant are insufficient for local writes.
CREATE TABLE hybrid_rooms (
    backend TEXT PRIMARY KEY REFERENCES media_peers(backend) ON DELETE CASCADE,
    stream TEXT UNIQUE NOT NULL,
    channel TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    voice TEXT REFERENCES channels(id) ON DELETE SET NULL,
    head INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX hybrid_channel ON hybrid_rooms(channel);
CREATE TABLE hybrid_devices (
    id TEXT PRIMARY KEY,
    backend TEXT NOT NULL REFERENCES hybrid_rooms(backend) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    public_key TEXT NOT NULL UNIQUE
);
CREATE TABLE hybrid_receipts (
    op TEXT PRIMARY KEY,
    digest TEXT NOT NULL
);
CREATE TABLE hybrid_parts (
    device TEXT NOT NULL REFERENCES hybrid_devices(id) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    pos INTEGER NOT NULL,
    data BLOB NOT NULL,
    expires INTEGER NOT NULL,
    PRIMARY KEY(device,digest,pos)
);
CREATE TABLE hybrid_marks (
    message TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL
);
CREATE TRIGGER hybrid_insert AFTER INSERT ON messages BEGIN
    UPDATE hybrid_rooms SET head=head+1 WHERE channel=NEW.channel_id;
END;
CREATE TRIGGER hybrid_edit AFTER UPDATE ON messages
WHEN EXISTS(SELECT 1 FROM hybrid_rooms WHERE channel=NEW.channel_id) BEGIN
    UPDATE hybrid_rooms SET head=head+1 WHERE channel=NEW.channel_id;
    INSERT INTO hybrid_marks VALUES(NEW.id,1)
        ON CONFLICT(message) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER hybrid_delete AFTER DELETE ON messages BEGIN
    UPDATE hybrid_rooms SET head=head+1 WHERE channel=OLD.channel_id;
END;
CREATE TRIGGER hybrid_revoke AFTER UPDATE OF revoked ON media_peers WHEN NEW.revoked IS NOT NULL
BEGIN DELETE FROM hybrid_rooms WHERE backend=NEW.backend; END;
CREATE TRIGGER hybrid_leave AFTER DELETE ON guild_members BEGIN
    DELETE FROM hybrid_devices WHERE user_id=OLD.user_id AND backend IN
        (SELECT r.backend FROM hybrid_rooms r JOIN channels c ON c.id=r.channel WHERE c.guild_id=OLD.guild_id);
END;
CREATE TRIGGER hybrid_session AFTER UPDATE OF session_version ON users
WHEN NEW.session_version<>OLD.session_version
BEGIN DELETE FROM hybrid_devices WHERE user_id=NEW.id; END;
