-- Encrypted runtime configuration overrides managed from the Superadmin panel.
-- Panel overrides take precedence over environment variables for hot-reloaded settings
-- and can be exported to deploy/.env for restart-required settings.
CREATE TABLE IF NOT EXISTS runtime_settings (
    key TEXT PRIMARY KEY NOT NULL,
    value_ct TEXT NOT NULL,
    nonce TEXT NOT NULL,
    is_secret INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
