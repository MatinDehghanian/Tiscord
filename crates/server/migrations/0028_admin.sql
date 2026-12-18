-- Host-issued one-time access for owners without a password.
CREATE TABLE admin_codes (
    owner_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    digest TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    expires INTEGER NOT NULL
);

-- This history survives a change of hub. Never record request bodies or tokens.
CREATE TABLE admin_events (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    details TEXT NOT NULL
);
