-- compat: additive
-- These comments are RDB-scoped. Their bodies never enter the searchable conversation.
ALTER TABLE work_system_internal.data_pull_review ADD COLUMN data_comments jsonb;
