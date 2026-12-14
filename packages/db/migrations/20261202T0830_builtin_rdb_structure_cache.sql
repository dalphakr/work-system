-- compat: additive

CREATE TABLE work_system_internal.builtin_rdb_structure_cache (
  workspace_id uuid PRIMARY KEY CONSTRAINT builtin_rdb_structure_cache_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  schemas jsonb NOT NULL,
  fingerprint text NOT NULL,
  sql_setup_required boolean NOT NULL,
  fetched_at timestamptz NOT NULL
);
