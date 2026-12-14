-- compat: breaking
-- Older writers derive IDs from names and cannot resolve a channel after a rename.
ALTER TABLE work_system_internal.table_channels ADD COLUMN last_known_oid bigint;

-- Preserve the last observed catalog, including a rename that happened while
-- the server was offline. For a channel without a snapshot use its live name.
UPDATE work_system_internal.table_channels tc
SET last_known_oid=coalesce((
  SELECT (rel->>'oid')::bigint FROM work_system_internal.builtin_rdb_structure_cache s,
    jsonb_array_elements(s.schemas) ns, jsonb_array_elements(ns->'tables') rel
  WHERE s.workspace_id=tc.workspace_id AND ns->>'name'=tc.schema_name AND rel->>'name'=tc.table_name
),(
  SELECT c.oid::bigint FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname::text=tc.schema_name AND c.relname::text=tc.table_name AND c.relkind IN ('r','p','v','m')
));

-- A pre-1300 server could create another discussion at the destination of
-- an unobserved rename. Only the channel at the live name can claim that OID.
UPDATE work_system_internal.table_channels tc SET last_known_oid=NULL
WHERE EXISTS (
  SELECT FROM work_system_internal.table_channels other
  WHERE other.workspace_id=tc.workspace_id AND other.last_known_oid=tc.last_known_oid
    AND other.channel_id<>tc.channel_id
) AND NOT EXISTS (
  SELECT FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE c.oid::bigint=tc.last_known_oid AND n.nspname::text=tc.schema_name AND c.relname::text=tc.table_name
);
