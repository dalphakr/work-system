-- compat: additive

-- T-22 keeps the conversation tombstone itself. Its public FK identity
-- expires only after the last live descendant (at any depth) is gone.
LOCK TABLE work_system_internal.threads IN SHARE ROW EXCLUSIVE MODE;

CREATE FUNCTION work_system_internal.sync_thread_reference_lifetime() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  ancestors text[];
  root text;
  candidate record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- The ordinary physical-delete trigger already queued OLD.id.
    ancestors := OLD.path;
    root := OLD.root_id;
  ELSE
    ancestors := NEW.path;
    root := NEW.root_id;
    IF TG_OP = 'UPDATE' OR NEW.deleted_at IS NOT NULL THEN
      ancestors := array_append(ancestors, NEW.id);
    END IF;
  END IF;
  IF cardinality(ancestors) = 0 THEN RETURN NULL; END IF;

  -- Deferred until after the conversation transaction's row locks and emit.
  -- Sibling deletions must see the preceding commit before deciding whether
  -- their common ancestor still has a live descendant.
  PERFORM pg_advisory_xact_lock(1645001, hashtext(root));
  FOR candidate IN
    SELECT t.id, t.deleted_at IS NULL OR EXISTS (
      SELECT FROM work_system_internal.threads d
      WHERE d.root_id=t.root_id AND t.id=ANY(d.path) AND d.deleted_at IS NULL
    ) AS retained
    FROM work_system_internal.threads t WHERE t.id=ANY(ancestors)
      AND (t.deleted_at IS NOT NULL OR (TG_OP='UPDATE' AND t.id=NEW.id))
    ORDER BY t.id
  LOOP
    IF candidate.retained THEN
      DELETE FROM work_system_internal.reference_anchor_removals
        WHERE kind='threads' AND id=candidate.id;
      INSERT INTO work_system_ref.threads(id) VALUES(candidate.id) ON CONFLICT DO NOTHING;
    ELSE
      INSERT INTO work_system_internal.reference_anchor_removals(kind,id)
        VALUES('threads',candidate.id) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION work_system_internal.sync_thread_reference_lifetime() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER thread_reference_lifetime
AFTER INSERT OR DELETE OR UPDATE OF deleted_at ON work_system_internal.threads
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION work_system_internal.sync_thread_reference_lifetime();

INSERT INTO work_system_internal.reference_anchor_removals(kind,id)
SELECT 'threads',t.id FROM work_system_internal.threads t
JOIN work_system_ref.threads a ON a.id=t.id
WHERE t.deleted_at IS NOT NULL AND NOT EXISTS (
  SELECT FROM work_system_internal.threads d
  WHERE d.root_id=t.root_id AND t.id=ANY(d.path) AND d.deleted_at IS NULL
) ON CONFLICT DO NOTHING;
