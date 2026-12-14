-- compat: additive
-- 05 UR-01, UR-04: extend channel_members read position with (created_at, thread_id, exclusive)
-- cursor columns so same-millisecond posts and Mark as unread boundaries are exact.
-- Existing rows retain last_read_at with NULL created_at/id and exclusive=false.
ALTER TABLE work_system_internal.channel_members
  ADD COLUMN last_read_created_at timestamp(3) with time zone,
  ADD COLUMN last_read_id text,
  ADD COLUMN last_read_exclusive boolean DEFAULT false NOT NULL;
