-- compat: breaking
-- Older code can complete a mixed pull after GitHub merges without applying its data.
-- File reviews carry their commit even if a later data revision is reviewed after the file merge.
ALTER TABLE work_system_internal.data_pull_review ADD COLUMN head_sha text;
