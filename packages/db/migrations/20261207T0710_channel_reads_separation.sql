-- compat: additive
-- 05 UR-11, 8.14: separate read positions for membership-free comment channels
-- (file and data channels) from channel_members, migrating any existing rows.
CREATE TABLE work_system_internal.channel_reads (
  channel_id text NOT NULL,
  user_id text NOT NULL,
  last_read_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  last_read_created_at timestamp(3) with time zone,
  last_read_id text,
  last_read_exclusive boolean DEFAULT false NOT NULL,
  CONSTRAINT channel_reads_channel_id_user_id_pk PRIMARY KEY (channel_id, user_id),
  CONSTRAINT channel_reads_channel_id_channels_id_fk
    FOREIGN KEY (channel_id) REFERENCES work_system_internal.channels(id) ON DELETE CASCADE
);

INSERT INTO work_system_internal.channel_reads (
  channel_id,
  user_id,
  last_read_at,
  last_read_created_at,
  last_read_id,
  last_read_exclusive
)
SELECT
  cm.channel_id,
  cm.user_id,
  cm.last_read_at,
  cm.last_read_created_at,
  cm.last_read_id,
  cm.last_read_exclusive
FROM work_system_internal.channel_members cm
JOIN work_system_internal.channels c
  ON c.id = cm.channel_id
WHERE c.type IN ('file', 'rdb', 'schema', 'table', 'metric_view')
ON CONFLICT (channel_id, user_id) DO NOTHING;

DELETE FROM work_system_internal.channel_members cm
USING work_system_internal.channels c
WHERE cm.channel_id = c.id
  AND c.type IN ('file', 'rdb', 'schema', 'table', 'metric_view');
