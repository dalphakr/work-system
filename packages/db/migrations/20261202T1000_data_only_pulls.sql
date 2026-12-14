-- compat: additive

CREATE TABLE work_system_internal.data_only_pull (
  thread_id text PRIMARY KEY CONSTRAINT data_only_pull_thread_id_threads_id_fk REFERENCES work_system_internal.threads(id) ON DELETE CASCADE,
  issue_id text NOT NULL CONSTRAINT data_only_pull_issue_id_project_issues_thread_id_fk REFERENCES work_system_internal.project_issues(thread_id),
  title text NOT NULL,
  state text NOT NULL CHECK (state IN ('draft', 'open', 'merged', 'closed')),
  resume_draft boolean NOT NULL DEFAULT false,
  version integer NOT NULL CHECK (version > 0),
  changes jsonb NOT NULL,
  request_hash text NOT NULL
);
CREATE UNIQUE INDEX data_only_pull_open_issue ON work_system_internal.data_only_pull(issue_id)
  WHERE state IN ('draft', 'open');

CREATE TABLE work_system_internal.data_pull_review (
  thread_id text PRIMARY KEY CONSTRAINT data_pull_review_thread_id_threads_id_fk REFERENCES work_system_internal.threads(id) ON DELETE CASCADE,
  pull_id text NOT NULL CONSTRAINT data_pull_review_pull_id_data_only_pull_thread_id_fk REFERENCES work_system_internal.data_only_pull(thread_id) ON DELETE CASCADE,
  version integer NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('approve','comment','request_changes'))
);
CREATE INDEX data_pull_review_pull ON work_system_internal.data_pull_review(pull_id);

CREATE TABLE work_system_internal.data_pull_history (
  id uuid PRIMARY KEY,
  pull_id text NOT NULL CONSTRAINT data_pull_history_pull_id_unique UNIQUE CONSTRAINT data_pull_history_pull_id_data_only_pull_thread_id_fk REFERENCES work_system_internal.data_only_pull(thread_id),
  rdb_id uuid NOT NULL,
  member_id text NOT NULL,
  version integer NOT NULL,
  changes jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
