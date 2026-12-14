-- compat: additive
-- 05 NS-02: DM and group DM default notification_level is 'all'.
-- Migrate existing non-muted DM memberships saved with the table default 'mentions' to 'all'.
UPDATE work_system_internal.channel_members cm
SET notification_level = 'all'
FROM work_system_internal.channels c
WHERE cm.channel_id = c.id
  AND c.type IN ('dm', 'group_dm')
  AND cm.notification_level = 'mentions';
