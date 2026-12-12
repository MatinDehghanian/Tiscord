ALTER TABLE e2ee_commits ADD COLUMN wrap_proofs TEXT NOT NULL DEFAULT '';
ALTER TABLE e2ee_wraps ADD COLUMN package_id TEXT;
CREATE UNIQUE INDEX one_wrap_per_package ON e2ee_wraps(package_id) WHERE package_id IS NOT NULL;
-- Keep pre-upgrade transcripts for archival purposes. Their signatures omitted
-- authenticated sender and recipient metadata, so new clients start a fresh chain.
CREATE TEMP TABLE legacy_groups AS
    SELECT group_id, 'archive:' || lower(hex(randomblob(16))) AS archive_id FROM e2ee_groups;
INSERT INTO e2ee_groups (group_id, guild_id, scope, ciphersuite, epoch, roster_hash, created_at, updated_at)
    SELECT l.archive_id, g.guild_id, g.scope, g.ciphersuite, g.epoch, g.roster_hash, g.created_at, g.updated_at
    FROM e2ee_groups g JOIN legacy_groups l ON l.group_id = g.group_id;
UPDATE e2ee_wraps SET group_id = (SELECT archive_id FROM legacy_groups WHERE group_id = e2ee_wraps.group_id);
UPDATE e2ee_commits SET group_id = (SELECT archive_id FROM legacy_groups WHERE group_id = e2ee_commits.group_id);
UPDATE e2ee_groups SET epoch = 0, roster_hash = '' WHERE group_id IN (SELECT group_id FROM legacy_groups);
DROP TABLE legacy_groups;

-- Older clients discarded package secrets. Never deliver to those packages.
DELETE FROM pq_key_packages WHERE consumed_at IS NULL;
UPDATE e2ee_admission_requests SET status = 'pending', ticket_id = lower(hex(randomblob(16))), ticket_proof = NULL
WHERE user_id != (SELECT owner_id FROM guilds WHERE id = guild_id);
CREATE TRIGGER membership_clears_admission AFTER DELETE ON guild_members BEGIN
    DELETE FROM e2ee_admission_requests WHERE guild_id = OLD.guild_id AND user_id = OLD.user_id;
END;

-- Detect authorization changes between reading permissions and committing a write.
CREATE TABLE e2ee_policy (revision INTEGER NOT NULL);
INSERT INTO e2ee_policy VALUES (1);
ALTER TABLE e2ee_groups ADD COLUMN checked_revision INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER policy_user_devices_INSERT AFTER INSERT ON user_devices
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_user_devices_DELETE AFTER DELETE ON user_devices
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_user_devices_UPDATE AFTER UPDATE OF revoked_at ON user_devices
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_e2ee_admission_requests_INSERT AFTER INSERT ON e2ee_admission_requests
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_e2ee_admission_requests_DELETE AFTER DELETE ON e2ee_admission_requests
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_e2ee_admission_requests_UPDATE AFTER UPDATE OF status ON e2ee_admission_requests
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_guild_members_INSERT AFTER INSERT ON guild_members
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_guild_members_DELETE AFTER DELETE ON guild_members
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_guild_members_UPDATE AFTER UPDATE OF role ON guild_members
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_guild_roles_INSERT AFTER INSERT ON guild_roles
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_guild_roles_DELETE AFTER DELETE ON guild_roles
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_guild_roles_UPDATE AFTER UPDATE OF permissions ON guild_roles
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_member_roles_INSERT AFTER INSERT ON member_roles
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_member_roles_DELETE AFTER DELETE ON member_roles
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_member_roles_UPDATE AFTER UPDATE ON member_roles
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_channel_overrides_INSERT AFTER INSERT ON channel_overrides
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_channel_overrides_DELETE AFTER DELETE ON channel_overrides
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_channel_overrides_UPDATE AFTER UPDATE ON channel_overrides
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_dm_group_members_INSERT AFTER INSERT ON dm_group_members
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_dm_group_members_DELETE AFTER DELETE ON dm_group_members
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_dm_group_members_UPDATE AFTER UPDATE ON dm_group_members
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_channels_INSERT AFTER INSERT ON channels
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_channels_DELETE AFTER DELETE ON channels
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_channels_UPDATE AFTER UPDATE OF guild_id, kind ON channels
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_guilds_INSERT AFTER INSERT ON guilds
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_guilds_DELETE AFTER DELETE ON guilds
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
CREATE TRIGGER policy_guilds_UPDATE AFTER UPDATE OF owner_id, is_encrypted ON guilds
BEGIN UPDATE e2ee_policy SET revision = revision + 1; END;
