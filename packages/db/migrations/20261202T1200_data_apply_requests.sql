-- compat: breaking
CREATE TABLE work_system_internal.data_apply_request (
  request_id uuid PRIMARY KEY,
  rdb_id uuid NOT NULL,
  member_id text NOT NULL,
  request_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE work_system_internal.data_pull_history
  ALTER COLUMN pull_id DROP NOT NULL,
  ADD COLUMN apply_request_id uuid CONSTRAINT data_pull_history_apply_request_id_unique UNIQUE
    CONSTRAINT data_history_apply_request_fk REFERENCES work_system_internal.data_apply_request(request_id),
  ADD CONSTRAINT data_history_one_source CHECK (num_nonnulls(pull_id, apply_request_id) = 1);
