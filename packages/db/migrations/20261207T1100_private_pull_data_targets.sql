-- compat: additive
ALTER TABLE work_system_internal.project_private_pull_drafts
ADD COLUMN data_targets uuid[] NOT NULL DEFAULT '{}';
