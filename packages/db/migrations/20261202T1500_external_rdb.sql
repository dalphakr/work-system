-- compat: additive
CREATE TABLE work_system_internal.external_rdb (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL CONSTRAINT external_rdb_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  owner_id text NOT NULL CONSTRAINT external_rdb_owner_id_ws_member_id_fk REFERENCES work_system_internal.ws_member(id),
  name text NOT NULL,
  display_name text NOT NULL,
  private boolean NOT NULL,
  require_review boolean NOT NULL DEFAULT true,
  connection text NOT NULL,
  included_schemas jsonb NOT NULL,
  server_version text NOT NULL,
  can_write boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT external_rdb_workspace_id_name_unique UNIQUE(workspace_id,name)
);
