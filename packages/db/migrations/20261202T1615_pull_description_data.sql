-- compat: additive
-- The previous worker may still read prompt and description, which never contain scoped data.
ALTER TABLE work_system_internal.project_pull_description_jobs
  ADD COLUMN data_source jsonb;
