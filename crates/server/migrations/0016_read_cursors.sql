ALTER TABLE read_states ADD COLUMN last_read_row INTEGER NOT NULL DEFAULT 0;
UPDATE read_states SET last_read_row = COALESCE(CASE scope
    WHEN 'channel' THEN (SELECT rowid FROM messages WHERE id = last_read_message_id)
    WHEN 'dm' THEN (SELECT rowid FROM dm_messages WHERE id = last_read_message_id)
    WHEN 'group' THEN (SELECT rowid FROM dm_group_messages WHERE id = last_read_message_id)
END, 0), last_read_at = COALESCE(CASE scope
    WHEN 'channel' THEN (SELECT created_at FROM messages WHERE id = last_read_message_id)
    WHEN 'dm' THEN (SELECT created_at FROM dm_messages WHERE id = last_read_message_id)
    WHEN 'group' THEN (SELECT created_at FROM dm_group_messages WHERE id = last_read_message_id)
END, last_read_at);
