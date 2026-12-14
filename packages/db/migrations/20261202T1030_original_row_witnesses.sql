-- compat: breaking
-- Installation does not instrument any user table. Tracking is explicitly
-- provisioned by the management path, never by a reader or row writer.
CREATE TABLE work_system_internal.original_row_witness (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL CONSTRAINT original_row_witness_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  relation_oid bigint NOT NULL,
  constraint_oid bigint NOT NULL,
  watch_oid bigint NOT NULL,
  truncate_oid bigint NOT NULL,
  fence_version text NOT NULL,
  current_key jsonb NOT NULL,
  nulls_equal boolean NOT NULL,
  deleted boolean NOT NULL DEFAULT false
);
CREATE INDEX original_row_witness_live ON work_system_internal.original_row_witness (relation_oid) WHERE NOT deleted;

CREATE FUNCTION work_system_internal.follow_original_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $follow$
DECLARE
  old_row jsonb;
  new_row jsonb;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    UPDATE work_system_internal.original_row_witness SET deleted = true
      WHERE relation_oid = TG_RELID AND NOT deleted;
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT FROM work_system_internal.original_row_witness
                  WHERE relation_oid = TG_RELID AND NOT deleted) THEN
    RETURN NULL;
  END IF;
  -- Never invoke a user type's output function under the ledger owner's role.
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = TG_RELID AND attnum > 0
              AND NOT attisdropped AND atttypid NOT IN
               ('int2'::regtype,'int4'::regtype,'int8'::regtype,'text'::regtype,'uuid'::regtype,'bool'::regtype)) THEN
    DELETE FROM work_system_internal.original_row_witness WHERE relation_oid = TG_RELID;
    RETURN NULL;
  END IF;
  old_row := row_to_json(OLD)::jsonb;
  IF TG_OP = 'DELETE' THEN
    UPDATE work_system_internal.original_row_witness SET deleted = true
      WHERE relation_oid = TG_RELID AND NOT deleted AND old_row @> current_key;
  ELSIF TG_OP = 'UPDATE' THEN
    new_row := row_to_json(NEW)::jsonb;
    -- Losing uniqueness also loses the witness. A subsequent update must not
    -- silently attach it to either of two ordinary UNIQUE NULL candidates.
    DELETE FROM work_system_internal.original_row_witness w
      WHERE relation_oid = TG_RELID AND NOT deleted AND old_row @> current_key AND NOT nulls_equal
        AND EXISTS (SELECT FROM jsonb_object_keys(w.current_key) k WHERE new_row -> k = 'null'::jsonb);
    UPDATE work_system_internal.original_row_witness w SET current_key =
      (SELECT jsonb_object_agg(k, new_row -> k) FROM jsonb_object_keys(w.current_key) k)
      WHERE relation_oid = TG_RELID AND NOT deleted AND old_row @> current_key;
  END IF;
  RETURN NULL;
END
$follow$;
REVOKE ALL ON FUNCTION work_system_internal.follow_original_row() FROM PUBLIC;

CREATE FUNCTION work_system_internal.invalidate_original_rows() RETURNS event_trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $invalidate$
BEGIN
  -- ALTER TABLE includes disabling/re-enabling a trigger, changing a key or
  -- converting values without firing row triggers. Invalidation is transactional.
  IF TG_TAG NOT LIKE 'DROP %' AND TG_TAG NOT IN
    ('ALTER TABLE', 'ALTER TRIGGER', 'CREATE TRIGGER', 'CREATE FUNCTION', 'ALTER FUNCTION') THEN
    RETURN;
  END IF;
  DELETE FROM work_system_internal.original_row_witness w WHERE EXISTS
    (SELECT FROM pg_event_trigger_ddl_commands() c WHERE
      (c.classid = 'pg_class'::regclass AND c.objid = w.relation_oid AND c.command_tag = 'ALTER TABLE')
      OR (c.classid = 'pg_trigger'::regclass AND EXISTS
          (SELECT FROM pg_trigger t WHERE t.oid = c.objid AND t.tgrelid = w.relation_oid))
      OR (c.classid = 'pg_proc'::regclass AND c.objid IN
        ('work_system_internal.follow_original_row()'::regprocedure,
         'work_system_internal.invalidate_original_rows()'::regprocedure)))
    OR NOT EXISTS (SELECT FROM pg_trigger WHERE oid = w.watch_oid AND tgrelid = w.relation_oid)
    OR NOT EXISTS (SELECT FROM pg_trigger WHERE oid = w.truncate_oid AND tgrelid = w.relation_oid);
END
$invalidate$;
REVOKE ALL ON FUNCTION work_system_internal.invalidate_original_rows() FROM PUBLIC;
