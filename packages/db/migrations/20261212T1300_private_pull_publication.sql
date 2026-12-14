-- compat: additive
ALTER TABLE work_system_internal.project_private_pull_drafts
  ADD COLUMN publication_device_id text;
