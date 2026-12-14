-- compat: additive
CREATE TABLE work_system_internal.data_pull_upload (
  request_id uuid PRIMARY KEY,
  pull_id text NOT NULL CONSTRAINT data_pull_upload_pull_id_data_only_pull_thread_id_fk REFERENCES work_system_internal.data_only_pull(thread_id) ON DELETE CASCADE,
  member_id text NOT NULL,
  hash text NOT NULL,
  version integer NOT NULL,
  accepted jsonb NOT NULL,
  targets jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
