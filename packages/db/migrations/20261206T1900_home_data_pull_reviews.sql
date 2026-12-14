-- compat: additive
ALTER TABLE work_system_internal.data_only_pull ADD COLUMN state_changed_at timestamp with time zone;

CREATE TABLE work_system_internal.data_pull_review_request (
  id uuid PRIMARY KEY,
  pull_id text NOT NULL CONSTRAINT data_pull_review_request_pull_id_data_only_pull_thread_id_fk
    REFERENCES work_system_internal.data_only_pull(thread_id) ON DELETE CASCADE,
  member_id text NOT NULL,
  requested_by text NOT NULL,
  requested_at timestamp with time zone NOT NULL DEFAULT now(),
  ended_at timestamp with time zone,
  removed_by text
);
CREATE INDEX data_pull_review_request_pull
  ON work_system_internal.data_pull_review_request (pull_id);
CREATE UNIQUE INDEX data_pull_review_request_outstanding
  ON work_system_internal.data_pull_review_request (pull_id, member_id) WHERE ended_at IS NULL;
