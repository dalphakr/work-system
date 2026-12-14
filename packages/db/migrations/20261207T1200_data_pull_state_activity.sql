-- compat: additive
CREATE TABLE work_system_internal.data_pull_state_activity (
  id uuid PRIMARY KEY,
  pull_id text NOT NULL CONSTRAINT data_pull_state_activity_pull_id_data_only_pull_thread_id_fk REFERENCES work_system_internal.data_only_pull(thread_id) ON DELETE CASCADE,
  kind text NOT NULL,
  actor_id text NOT NULL,
  by_issue_status boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX data_pull_state_activity_pull ON work_system_internal.data_pull_state_activity (pull_id, created_at);
