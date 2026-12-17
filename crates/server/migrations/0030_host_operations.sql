-- A physical installation is distinct from the replicated logical node_id.
CREATE TABLE managed_hosts (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    backend TEXT UNIQUE,
    role TEXT NOT NULL,
    credential TEXT UNIQUE NOT NULL,
    expires INTEGER NOT NULL,
    seen INTEGER NOT NULL DEFAULT 0,
    revision TEXT NOT NULL DEFAULT '',
    approved TEXT NOT NULL DEFAULT ''
);

CREATE TABLE host_jobs (
    id TEXT PRIMARY KEY NOT NULL,
    host TEXT NOT NULL,
    actor TEXT NOT NULL,
    source_role TEXT NOT NULL,
    target_role TEXT NOT NULL,
    source_rev TEXT NOT NULL,
    target_rev TEXT NOT NULL,
    component TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    created INTEGER NOT NULL,
    changed INTEGER NOT NULL,
    closed INTEGER
);
-- One canary at a time, including failed jobs pending recovery or operator review.
CREATE UNIQUE INDEX host_job_lock ON host_jobs ((1)) WHERE closed IS NULL;
