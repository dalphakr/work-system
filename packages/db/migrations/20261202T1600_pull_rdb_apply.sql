-- compat: breaking
-- Older releases assume one History row per pull and could finalize a partially applied pull.
ALTER TABLE work_system_internal.data_pull_history DROP CONSTRAINT data_pull_history_pull_id_unique;
CREATE UNIQUE INDEX data_history_pull_rdb ON work_system_internal.data_pull_history(pull_id,rdb_id);
ALTER TABLE work_system_internal.data_pull_review ADD COLUMN external_memberships jsonb;
CREATE TABLE work_system_internal.data_pull_rdb_apply (
  apply_id uuid PRIMARY KEY,
  pull_id text NOT NULL CONSTRAINT data_pull_rdb_apply_pull_id_data_only_pull_thread_id_fk REFERENCES work_system_internal.data_only_pull(thread_id) ON DELETE CASCADE,
  rdb_id uuid NOT NULL,
  version integer NOT NULL,
  hash text NOT NULL,
  state text NOT NULL CHECK (state IN ('applying','applied','failed')),
  witness jsonb
);
CREATE UNIQUE INDEX pull_rdb_apply_target ON work_system_internal.data_pull_rdb_apply(pull_id,rdb_id);
