-- compat: additive
ALTER TABLE work_system_internal.data_pull_history
  ADD COLUMN insert_witnesses jsonb;
