-- compat: additive
CREATE TABLE work_system_internal.data_pull_resolution (
  pull_id text NOT NULL CONSTRAINT data_pull_resolution_pull_id_data_only_pull_thread_id_fk REFERENCES work_system_internal.data_only_pull(thread_id) ON DELETE CASCADE,
  version integer NOT NULL,
  actor_id text NOT NULL,
  rdb_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  schema_name text NOT NULL,
  table_name text NOT NULL
);
CREATE UNIQUE INDEX data_pull_resolution_version ON work_system_internal.data_pull_resolution(pull_id, version);
