-- compat: additive
CREATE TABLE work_system_internal.metric_views (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL CONSTRAINT metric_views_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  rdb_id uuid NOT NULL,
  name text NOT NULL,
  yaml text NOT NULL,
  updated_by text CONSTRAINT metric_views_updated_by_ws_member_id_fk REFERENCES work_system_internal.ws_member(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT metric_views_workspace_id_rdb_id_name_unique UNIQUE (workspace_id, rdb_id, name),
  CONSTRAINT metric_views_workspace_id_id_unique UNIQUE (workspace_id, id)
);

CREATE TABLE work_system_internal.metric_view_names (
  workspace_id uuid NOT NULL,
  view_id uuid NOT NULL,
  name text NOT NULL,
  CONSTRAINT metric_view_names_workspace_id_name_pk PRIMARY KEY (workspace_id, name),
  CONSTRAINT metric_view_names_view_fk FOREIGN KEY (workspace_id, view_id)
    REFERENCES work_system_internal.metric_views(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX metric_view_names_view ON work_system_internal.metric_view_names(workspace_id, view_id);
