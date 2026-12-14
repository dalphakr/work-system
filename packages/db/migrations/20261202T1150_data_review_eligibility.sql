-- compat: breaking
-- Before this migration only RDB participants could submit a data PR review.
ALTER TABLE work_system_internal.data_pull_review
  ADD COLUMN rdb_member_at_submission boolean NOT NULL DEFAULT true;
ALTER TABLE work_system_internal.data_pull_review
  ALTER COLUMN rdb_member_at_submission SET DEFAULT false;
