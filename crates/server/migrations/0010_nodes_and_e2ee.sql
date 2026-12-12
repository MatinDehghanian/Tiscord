-- 0010: Sovereign Multi-Node metadata, Unified Cryptographic Identity Auth, and Post-Quantum E2EE (X-Wing ML-KEM-768 + X25519).

-- 1. Node identity & regional metadata on singleton app_settings.
ALTER TABLE app_settings ADD COLUMN node_id TEXT NOT NULL DEFAULT '';
ALTER TABLE app_settings ADD COLUMN node_name TEXT NOT NULL DEFAULT 'Tiscord Node';
ALTER TABLE app_settings ADD COLUMN node_region TEXT NOT NULL DEFAULT '';
ALTER TABLE app_settings ADD COLUMN node_country TEXT NOT NULL DEFAULT '';

-- 2. Unified Cryptographic Identity (Ed25519 Master Key) + Per-Device Signing & PQ Key Material.
CREATE TABLE IF NOT EXISTS user_identities (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    identity_pubkey TEXT NOT NULL UNIQUE,      -- Base64url raw 32-byte Ed25519 public key
    fingerprint TEXT NOT NULL UNIQUE,          -- SHA-256 hex prefix (32 chars) for cross-node identity matching
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL DEFAULT 'Device',
    sign_pubkey TEXT NOT NULL,                 -- Base64url 32-byte Ed25519 device signing key
    xwing_pubkey TEXT NOT NULL,                -- Base64url 1216-byte X-Wing (ML-KEM-768 + X25519) public key
    identity_sig TEXT NOT NULL,                -- Ed25519 signature by user's master identity key over (user_id || device_id || sign_pubkey || xwing_pubkey)
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_user_devices_user ON user_devices(user_id, revoked_at);

-- 3. Post-Quantum One-Time KeyPackages (optional prekeys / signed rotating X-Wing keys).
CREATE TABLE IF NOT EXISTS pq_key_packages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES user_devices(id) ON DELETE CASCADE,
    ciphersuite TEXT NOT NULL DEFAULT 'TISCORD_PQ_XWING_AES256GCM_SHA256_ED25519',
    xwing_pubkey TEXT NOT NULL,                -- Base64url 1216-byte X-Wing public key
    signature TEXT NOT NULL,                   -- Device Ed25519 signature over (id || device_id || ciphersuite || xwing_pubkey)
    created_at INTEGER NOT NULL,
    consumed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pq_key_packages_device ON pq_key_packages(device_id, consumed_at);

-- 4. Immutable Per-Server Post-Quantum E2EE Configuration.
ALTER TABLE guilds ADD COLUMN is_encrypted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE guilds ADD COLUMN e2ee_suite TEXT;
ALTER TABLE guilds ADD COLUMN e2ee_admission_mode TEXT NOT NULL DEFAULT 'admin_approve';

-- 5. E2EE Group State (per text channel, voice channel, or DM pair), atomic epoch commits & per-device X-Wing wraps.
CREATE TABLE IF NOT EXISTS e2ee_groups (
    group_id TEXT PRIMARY KEY,                 -- channel_id, "voice:<channel_id>", or "dm:<min_uid>:<max_uid>"
    guild_id TEXT REFERENCES guilds(id) ON DELETE CASCADE,
    scope TEXT NOT NULL CHECK (scope IN ('text', 'voice', 'dm')),
    ciphersuite TEXT NOT NULL DEFAULT 'TISCORD_PQ_XWING_AES256GCM_SHA256_ED25519',
    epoch INTEGER NOT NULL DEFAULT 0,
    roster_hash TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_e2ee_groups_guild ON e2ee_groups(guild_id);

CREATE TABLE IF NOT EXISTS e2ee_commits (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES e2ee_groups(group_id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL,
    committer_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    committer_device_id TEXT NOT NULL,
    prev_epoch_hash TEXT NOT NULL DEFAULT '',
    roster_json TEXT NOT NULL,                 -- Canonical JSON array of admitted {user_id, device_id, sign_pubkey, identity_pubkey}
    roster_hash TEXT NOT NULL,
    wraps_hash TEXT NOT NULL,
    signature TEXT NOT NULL,                   -- Ed25519 signature by committer_device over canonical commit header
    created_at INTEGER NOT NULL,
    UNIQUE(group_id, epoch)
);
CREATE INDEX IF NOT EXISTS idx_e2ee_commits_group ON e2ee_commits(group_id, epoch ASC);

CREATE TABLE IF NOT EXISTS e2ee_wraps (
    commit_id TEXT NOT NULL REFERENCES e2ee_commits(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES e2ee_groups(group_id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL,
    target_device_id TEXT NOT NULL REFERENCES user_devices(id) ON DELETE CASCADE,
    xwing_ct TEXT NOT NULL,                    -- Base64url 1120-byte X-Wing ciphertext (ML-KEM-768 ct + X25519 eph pk)
    wrapped_secret TEXT NOT NULL,              -- Base64url AES-256-GCM(nonce || ct+tag) wrapping 32-byte epoch_secret
    PRIMARY KEY (commit_id, target_device_id)
);
CREATE INDEX IF NOT EXISTS idx_e2ee_wraps_device ON e2ee_wraps(target_device_id, group_id, epoch);

-- 6. Zero-Trust Member Admission Queue (defends against active SSH SQLite member injection).
CREATE TABLE IF NOT EXISTS e2ee_admission_requests (
    guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES user_devices(id) ON DELETE CASCADE,
    ticket_id TEXT,
    ticket_proof TEXT,                         -- Optional out-of-band signed invite ticket proof
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'admitted', 'rejected')),
    decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_e2ee_admission_guild ON e2ee_admission_requests(guild_id, status);

-- 7. Encrypted Message Envelope Metadata on Channel Messages, Threads & DMs (0 = plaintext, 1 = PQ-E2EE v1).
ALTER TABLE messages ADD COLUMN encryption_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN e2ee_epoch INTEGER;
ALTER TABLE messages ADD COLUMN sender_device_id TEXT;

ALTER TABLE thread_messages ADD COLUMN encryption_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE thread_messages ADD COLUMN e2ee_epoch INTEGER;
ALTER TABLE thread_messages ADD COLUMN sender_device_id TEXT;

ALTER TABLE dm_messages ADD COLUMN encryption_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dm_messages ADD COLUMN e2ee_epoch INTEGER;
ALTER TABLE dm_messages ADD COLUMN sender_device_id TEXT;

-- 8. Zero-Knowledge Encrypted Key Backup Vault (server stores only opaque Argon2id+AES-256-GCM ciphertext).
CREATE TABLE IF NOT EXISTS user_key_backups (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    kdf_params TEXT NOT NULL,
    encrypted_vault TEXT NOT NULL,             -- Base64url opaque ciphertext
    updated_at INTEGER NOT NULL
);
