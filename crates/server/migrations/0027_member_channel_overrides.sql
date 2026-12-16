CREATE TABLE channel_member_overrides (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    allow_perms INTEGER NOT NULL,
    deny_perms INTEGER NOT NULL,
    PRIMARY KEY (channel_id, user_id),
    FOREIGN KEY (guild_id, user_id) REFERENCES guild_members(guild_id, user_id) ON DELETE CASCADE
);
CREATE INDEX member_channel_by_guild ON channel_member_overrides(guild_id, user_id);

-- Membership of an encrypted channel can change without a role change.
CREATE TRIGGER policy_channel_member_insert AFTER INSERT ON channel_member_overrides
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_channel_member_update AFTER UPDATE ON channel_member_overrides
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_channel_member_delete AFTER DELETE ON channel_member_overrides
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
