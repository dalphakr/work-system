-- compat: additive
ALTER TABLE work_system_internal.channels ADD COLUMN rdb_id uuid;

UPDATE work_system_internal.channels
SET rdb_id = workspace_id::uuid
WHERE type IN ('rdb', 'schema', 'table', 'metric_view')
  AND rdb_id IS NULL;

CREATE INDEX channels_workspace_rdb_type
  ON work_system_internal.channels (workspace_id, rdb_id, type);

CREATE TABLE work_system_internal.external_table_channels (
  channel_id text PRIMARY KEY CONSTRAINT external_table_channels_channel_id_channels_id_fk REFERENCES work_system_internal.channels(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  rdb_id uuid NOT NULL CONSTRAINT external_table_channels_rdb_id_external_rdb_id_fk REFERENCES work_system_internal.external_rdb(id) ON DELETE CASCADE,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  last_known_oid bigint,
  CONSTRAINT external_table_channels_rdb_id_schema_name_table_name_unique UNIQUE(rdb_id, schema_name, table_name)
);
