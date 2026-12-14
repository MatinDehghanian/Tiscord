-- Only route identities belong in SQLite. Credentials live on the API host.
CREATE TABLE voice_room_backends (
    channel_id TEXT PRIMARY KEY NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    backend_id TEXT NOT NULL,
    room_name TEXT UNIQUE NOT NULL,
    last_token_at INTEGER NOT NULL
);
CREATE INDEX voice_room_backend_capacity ON voice_room_backends(backend_id);
