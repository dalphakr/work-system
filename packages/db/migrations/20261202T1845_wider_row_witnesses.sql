-- compat: additive
-- P-272. v1 and v2 stay installed with their witnesses. New trackers use v3,
-- which keeps witnesses for every column type the row preview can copy.
-- An older server does not recognise v3 and refuses rows on those tables.
CREATE FUNCTION work_system_internal.follow_original_row_v3() RETURNS trigger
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
  -- Enum labels use the built-in enum_out; domains and other user types do not.
  IF EXISTS (SELECT FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
              WHERE a.attrelid = TG_RELID AND a.attnum > 0 AND NOT a.attisdropped
              AND t.typtype <> 'e' AND a.atttypid NOT IN
               ('bool'::regtype,'int2'::regtype,'int4'::regtype,'int8'::regtype,'float4'::regtype,'float8'::regtype,
                'numeric'::regtype,'text'::regtype,'bpchar'::regtype,'varchar'::regtype,'date'::regtype,'time'::regtype,
                'timestamp'::regtype,'timestamptz'::regtype,'interval'::regtype,'uuid'::regtype,'json'::regtype,'jsonb'::regtype)) THEN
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
REVOKE ALL ON FUNCTION work_system_internal.follow_original_row_v3() FROM PUBLIC;
