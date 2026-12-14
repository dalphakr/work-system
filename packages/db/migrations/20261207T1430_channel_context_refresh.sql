-- compat: additive
-- 04 8-2: a scheduled channel Context refresh in progress. Older servers
-- ignore this table and show the channel as before.
CREATE TABLE work_system_internal.ws_channel_context_refresh (
  channel_id text PRIMARY KEY CONSTRAINT ws_channel_context_refresh_channel_id_channels_id_fk REFERENCES work_system_internal.channels(id) ON DELETE CASCADE,
  started_at timestamp with time zone DEFAULT now() NOT NULL
);
