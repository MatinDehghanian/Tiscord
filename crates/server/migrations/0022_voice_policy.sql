-- Operator eligibility is checked separately against the live registry.
CREATE TABLE voice_channel_backends (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    backend_id TEXT NOT NULL,
    PRIMARY KEY (channel_id, backend_id)
);
