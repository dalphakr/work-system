-- compat: additive
-- Older releases still see the text projections. Keep the explicit edit and
-- the exact source revisions for each generated projection separately.
ALTER TABLE work_system_internal.ws_channel_context
  ADD COLUMN memory jsonb,
  ADD COLUMN manual jsonb;
ALTER TABLE work_system_internal.ws_thread_context
  ADD COLUMN body_memory jsonb,
  ADD COLUMN body_manual jsonb,
  ADD COLUMN following_memory jsonb,
  ADD COLUMN following_manual jsonb;
CREATE TABLE work_system_internal.ws_context_segment (
  key text PRIMARY KEY,
  root_id text NOT NULL CONSTRAINT ws_context_segment_root_id_threads_id_fk
    REFERENCES work_system_internal.threads(id) ON DELETE CASCADE,
  ids jsonb NOT NULL,
  memory jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX ws_context_segment_root_time ON work_system_internal.ws_context_segment (root_id, created_at);
CREATE INDEX ws_context_segment_expiry ON work_system_internal.ws_context_segment (created_at);
