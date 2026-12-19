-- Add a default hoisted DJ role to existing Primary Hub servers if none exists yet,
-- and wire it into music_settings.dj_role_id when unset.
INSERT INTO guild_roles (id, guild_id, name, color, permissions, position, is_default, hoist, icon, max_owned_servers, created_at)
SELECT
    lower(hex(randomblob(16))),
    a.primary_guild_id,
    'DJ',
    '#9b59b6',
    ((1 << 6) | (1 << 8) | (1 << 9) | (1 << 14) | (1 << 15) | (1 << 16) | (1 << 18) | (1 << 19) | (1 << 20) | (1 << 27)),
    25,
    0,
    1,
    '🎧',
    0,
    CAST(strftime('%s', 'now') AS INTEGER)
FROM app_settings a
JOIN guilds g ON g.id = a.primary_guild_id
WHERE a.id = 1
  AND a.primary_guild_id IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM guild_roles r
      WHERE r.guild_id = a.primary_guild_id AND LOWER(r.name) = 'dj'
  );

INSERT OR IGNORE INTO music_settings (guild_id, dj_role_id, updated_at)
SELECT
    a.primary_guild_id,
    r.id,
    CAST(strftime('%s', 'now') AS INTEGER)
FROM app_settings a
JOIN guild_roles r ON r.guild_id = a.primary_guild_id AND LOWER(r.name) = 'dj'
WHERE a.id = 1 AND a.primary_guild_id IS NOT NULL;

UPDATE music_settings
SET dj_role_id = (
        SELECT r.id
        FROM guild_roles r
        WHERE r.guild_id = music_settings.guild_id AND LOWER(r.name) = 'dj'
        LIMIT 1
    ),
    updated_at = CAST(strftime('%s', 'now') AS INTEGER)
WHERE guild_id = (SELECT primary_guild_id FROM app_settings WHERE id = 1)
  AND dj_role_id IS NULL
  AND EXISTS (
      SELECT 1 FROM guild_roles r
      WHERE r.guild_id = music_settings.guild_id AND LOWER(r.name) = 'dj'
  );
