-- Performance indexes for hot lookup paths and admin/hybrid queries.
CREATE INDEX IF NOT EXISTS idx_guilds_owner_id ON guilds(owner_id);
CREATE INDEX IF NOT EXISTS idx_guild_members_user_id ON guild_members(user_id);
CREATE INDEX IF NOT EXISTS idx_channels_guild_id ON channels(guild_id);
CREATE INDEX IF NOT EXISTS idx_admin_events_action_id ON admin_events(action, id DESC);
CREATE INDEX IF NOT EXISTS idx_hybrid_devices_user_id ON hybrid_devices(user_id);
CREATE INDEX IF NOT EXISTS idx_hybrid_parts_expires ON hybrid_parts(expires);
