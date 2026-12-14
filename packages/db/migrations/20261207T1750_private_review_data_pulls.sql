-- compat: additive
-- A private review may belong to a data-only pull request, which has no Git pull request row.
ALTER TABLE work_system_internal.project_private_review_drafts
  DROP CONSTRAINT project_private_review_drafts_pull_id_project_pull_requests_thread_id_fk,
  ADD CONSTRAINT project_private_review_drafts_pull_id_threads_id_fk
    FOREIGN KEY (pull_id) REFERENCES work_system_internal.threads(id) ON DELETE CASCADE;
