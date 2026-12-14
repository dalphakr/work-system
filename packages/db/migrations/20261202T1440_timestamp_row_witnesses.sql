-- compat: additive
-- Keep v1 and its live witnesses intact on upgrade. Only the new timestamp
-- tracker uses v2, and its witnesses also bind the pg_proc generation.
CREATE FUNCTION work_system_internal.follow_original_row_v2() RETURNS trigger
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
               ('int2'::regtype,'int4'::regtype,'int8'::regtype,'text'::regtype,'uuid'::regtype,'bool'::regtype,'timestamptz'::regtype)) THEN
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
REVOKE ALL ON FUNCTION work_system_internal.follow_original_row_v2() FROM PUBLIC;
