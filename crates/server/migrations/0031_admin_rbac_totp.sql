-- Delegated panel roles (independent of Hub roles; installation owner is always app_settings.instance_owner_id).
CREATE TABLE admin_members (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('policy_admin', 'operator', 'auditor')),
    allowed_hosts TEXT NOT NULL DEFAULT '[]',
    granted_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

-- Optional TOTP 2FA for panel accounts (secret encrypted at rest via AES-256-GCM).
CREATE TABLE admin_totp (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    secret_ct TEXT NOT NULL,
    secret_nonce TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    last_step INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);
