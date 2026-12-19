-- Encrypted, allowlisted remote host actions dispatched to outbound node_agent.py.
-- Never stores arbitrary commands, shell strings, or plaintext secret payloads.
CREATE TABLE IF NOT EXISTS host_actions (
    id TEXT PRIMARY KEY NOT NULL,
    host TEXT NOT NULL REFERENCES managed_hosts(id) ON DELETE CASCADE,
    actor TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('sync_env', 'restart_service', 'compose_status')),
    payload_ct TEXT NOT NULL,
    payload_nonce TEXT NOT NULL,
    summary TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
    result_note TEXT NOT NULL DEFAULT '',
    created INTEGER NOT NULL,
    changed INTEGER NOT NULL,
    finished INTEGER
);
CREATE INDEX IF NOT EXISTS idx_host_actions_host_status ON host_actions(host, status, created);
