-- Saved messages are self-DMs. Preserve the legacy first attachment if the
-- previous saved-message link was silently ignored by the kind constraint.
INSERT OR IGNORE INTO message_attachments (message_kind, message_id, attachment_id, position)
SELECT 'dm', id, attachment_id, 0 FROM dm_messages
WHERE sender_id = recipient_id AND attachment_id IS NOT NULL;

-- Only undo the legacy timestamp backfill for unlinked pre-CAS uploads.
UPDATE attachments SET attached_at = NULL
WHERE attached_at = created_at AND sha256 IS NULL AND subscope = ''
AND NOT EXISTS (SELECT 1 FROM message_attachments WHERE attachment_id = attachments.id)
AND NOT EXISTS (SELECT 1 FROM messages WHERE attachment_id = attachments.id)
AND NOT EXISTS (SELECT 1 FROM dm_messages WHERE attachment_id = attachments.id)
AND NOT EXISTS (SELECT 1 FROM dm_group_messages WHERE attachment_id = attachments.id);
