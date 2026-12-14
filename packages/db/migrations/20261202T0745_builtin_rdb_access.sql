-- compat: additive

CREATE TABLE work_system_internal.builtin_rdb_settings (
  workspace_id uuid PRIMARY KEY CONSTRAINT builtin_rdb_settings_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  display_name text NOT NULL DEFAULT 'Workspace',
  private boolean NOT NULL DEFAULT false,
  require_review boolean NOT NULL DEFAULT true
);

CREATE TABLE work_system_internal.builtin_rdb_members (
  member_id text PRIMARY KEY CONSTRAINT builtin_rdb_members_member_id_ws_member_id_fk REFERENCES work_system_internal.ws_member(id) ON DELETE CASCADE,
  admin boolean NOT NULL DEFAULT false
);
