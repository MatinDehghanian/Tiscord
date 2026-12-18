ALTER TABLE app_settings ADD COLUMN community_id TEXT;
ALTER TABLE app_settings ADD COLUMN peer_authority TEXT;
UPDATE app_settings SET community_id = lower(hex(randomblob(16))) WHERE id=1;

CREATE TABLE peer_invites (
    backend TEXT PRIMARY KEY NOT NULL,
    node TEXT NOT NULL UNIQUE,
    public_key TEXT NOT NULL UNIQUE,
    endpoint TEXT NOT NULL,
    digest TEXT NOT NULL UNIQUE,
    expires INTEGER NOT NULL
);
CREATE TABLE media_peers (
    backend TEXT PRIMARY KEY NOT NULL,
    node TEXT NOT NULL UNIQUE,
    endpoint TEXT NOT NULL,
    public_key TEXT NOT NULL UNIQUE,
    protocol INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    revoked INTEGER
);
-- Never accept a retired credential again, even after re-enrollment.
CREATE TABLE peer_keys (public_key TEXT PRIMARY KEY NOT NULL);
CREATE TABLE peer_requests (
    digest TEXT PRIMARY KEY NOT NULL,
    expires INTEGER NOT NULL
);
CREATE INDEX peer_expiry ON peer_requests(expires);
