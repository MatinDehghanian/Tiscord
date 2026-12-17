-- Live host telemetry snapshots reported by outbound host agents (no secrets or raw logs).
ALTER TABLE managed_hosts ADD COLUMN telemetry TEXT NOT NULL DEFAULT '{}';
ALTER TABLE managed_hosts ADD COLUMN telemetry_at INTEGER NOT NULL DEFAULT 0;

-- Restart-safe regional monthly traffic estimates and configurable alert/block thresholds.
CREATE TABLE regional_budgets (
    backend TEXT PRIMARY KEY NOT NULL,
    monthly_limit_gb REAL NOT NULL DEFAULT 0,
    warn_pct INTEGER NOT NULL DEFAULT 80,
    hard_pct INTEGER NOT NULL DEFAULT 100,
    auto_block INTEGER NOT NULL DEFAULT 0,
    period_month TEXT NOT NULL DEFAULT '',
    accumulated_bytes INTEGER NOT NULL DEFAULT 0,
    last_counter_bytes INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
);

-- Recorded backup and test-host restore verification drills.
CREATE TABLE recovery_checks (
    id TEXT PRIMARY KEY NOT NULL,
    host_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('backup', 'restore_test')),
    target_location TEXT NOT NULL,
    verified_files INTEGER NOT NULL DEFAULT 0,
    duration_secs INTEGER NOT NULL DEFAULT 0,
    ok INTEGER NOT NULL DEFAULT 1,
    notes TEXT NOT NULL DEFAULT '',
    recorded_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX recovery_checks_created ON recovery_checks(created_at DESC);
