-- Server-stored game catalog (with logos) and 1-on-1 friend voice/video calls.

CREATE TABLE games (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    exe_names TEXT NOT NULL, -- JSON array of lowercase executable names
    category TEXT NOT NULL,
    color TEXT NOT NULL,
    icon_svg TEXT NOT NULL
);

CREATE TABLE dm_calls (
    id TEXT PRIMARY KEY,
    caller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    callee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('ringing', 'active', 'ended', 'declined')),
    video INTEGER NOT NULL DEFAULT 0,
    room TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    ended_at INTEGER
);
CREATE INDEX dm_calls_users ON dm_calls (caller_id, callee_id, status);
