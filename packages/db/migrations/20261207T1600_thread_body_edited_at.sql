-- compat: additive
ALTER TABLE work_system_internal.threads ADD COLUMN body_edited_at timestamp(3) with time zone;
