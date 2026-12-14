-- compat: breaking
-- Earlier servers cannot read a reviewed PR containing an Entity definition.
CREATE TABLE work_system_internal.entities (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL CONSTRAINT entities_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  rdb_id uuid NOT NULL,
  name text NOT NULL,
  snapshot jsonb NOT NULL,
  updated_by text CONSTRAINT entities_updated_by_ws_member_id_fk REFERENCES work_system_internal.ws_member(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT entities_workspace_id_rdb_id_name_unique UNIQUE (workspace_id, rdb_id, name)
);
