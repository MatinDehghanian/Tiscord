ALTER TABLE guilds ADD COLUMN hide_members INTEGER NOT NULL DEFAULT 0 CHECK (hide_members IN (0, 1));
