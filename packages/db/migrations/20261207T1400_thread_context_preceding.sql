-- compat: additive
ALTER TABLE work_system_internal.ws_thread_context ADD COLUMN preceding text;
ALTER TABLE work_system_internal.ws_thread_context ADD COLUMN preceding_sources jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE work_system_internal.ws_thread_context ADD COLUMN preceding_built_at timestamp with time zone;
ALTER TABLE work_system_internal.ws_thread_context ADD COLUMN preceding_edited_by text;
ALTER TABLE work_system_internal.ws_thread_context ADD COLUMN preceding_updated_at timestamp with time zone;
