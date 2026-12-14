-- compat: breaking
-- Earlier servers treat unknown non-project channels as workspace-readable.
CREATE TABLE work_system_internal.table_channels (
  channel_id text PRIMARY KEY CONSTRAINT table_channels_channel_id_channels_id_fk REFERENCES work_system_internal.channels(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  CONSTRAINT table_channels_workspace_id_schema_name_table_name_unique UNIQUE(workspace_id,schema_name,table_name)
);
CREATE TABLE work_system_internal.table_row_anchors (
  thread_id text PRIMARY KEY CONSTRAINT table_row_anchors_thread_id_threads_id_fk REFERENCES work_system_internal.threads(id) ON DELETE CASCADE,
  anchor jsonb NOT NULL
);

-- Called by the product transaction after a successful original PK update.
-- External writes, deletes and previews do not move pinned comments.
CREATE FUNCTION work_system_internal.move_table_row_anchors(uuid,text,text,jsonb,jsonb)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
  UPDATE work_system_internal.table_row_anchors a SET anchor=$5
    FROM work_system_internal.threads t JOIN work_system_internal.table_channels c ON c.channel_id=t.channel_id
   WHERE t.id=a.thread_id AND c.workspace_id=$1 AND c.schema_name=$2 AND c.table_name=$3
     AND a.anchor=$4 AND $4 IS DISTINCT FROM $5;
$$;
REVOKE ALL ON FUNCTION work_system_internal.move_table_row_anchors(uuid,text,text,jsonb,jsonb) FROM PUBLIC;
