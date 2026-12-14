-- compat: additive

CREATE SCHEMA work_system_ref;
REVOKE ALL ON SCHEMA work_system_ref FROM PUBLIC;

CREATE TABLE work_system_internal.reference_anchor_removals (
  kind text NOT NULL, id text NOT NULL, retry_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reference_anchor_removals_kind_id_pk PRIMARY KEY (kind, id)
);
CREATE INDEX anchor_removals_due ON work_system_internal.reference_anchor_removals (retry_at);

-- Trigger installation and backfill share a transaction. No source write may
-- commit in between the snapshot of existing IDs and the installed triggers.
LOCK TABLE work_system_internal.ws_member, work_system_internal.projects,
  work_system_internal.channels, work_system_internal.threads,
  work_system_internal.project_issues IN SHARE ROW EXCLUSIVE MODE;

DO $migration$
DECLARE
  anchor text;
  source_table text;
  key_column text;
BEGIN
  FOR anchor, source_table, key_column IN VALUES
    ('members', 'ws_member', 'id'), ('projects', 'projects', 'id'),
    ('channels', 'channels', 'id'), ('threads', 'threads', 'id'),
    ('issues', 'project_issues', 'thread_id')
  LOOP
    EXECUTE format('CREATE TABLE work_system_ref.%I (id text PRIMARY KEY)', anchor);
    EXECUTE format('REVOKE ALL ON work_system_ref.%I FROM PUBLIC', anchor);
    EXECUTE format('INSERT INTO work_system_ref.%I SELECT %I FROM work_system_internal.%I',
      anchor, key_column, source_table);

    -- Generate static statements so a threads insert never converts a body
    -- or attachments to JSON just to obtain the primary key.
    EXECUTE format($sql$
      CREATE FUNCTION work_system_internal.%1$I() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
      BEGIN
        IF TG_OP = 'UPDATE' AND OLD.%2$I = NEW.%2$I THEN RETURN NULL; END IF;
        IF TG_OP <> 'INSERT' THEN
          INSERT INTO work_system_internal.reference_anchor_removals (kind,id)
            VALUES (%3$L, OLD.%2$I) ON CONFLICT DO NOTHING;
        END IF;
        IF TG_OP <> 'DELETE' THEN
          DELETE FROM work_system_internal.reference_anchor_removals
            WHERE kind = %3$L AND id = NEW.%2$I;
          INSERT INTO work_system_ref.%4$I (id) VALUES (NEW.%2$I) ON CONFLICT DO NOTHING;
        END IF;
        RETURN NULL;
      END $fn$
    $sql$, 'sync_ref_' || anchor, key_column, anchor, anchor);
    EXECUTE format('REVOKE ALL ON FUNCTION work_system_internal.%I() FROM PUBLIC', 'sync_ref_' || anchor);
    EXECUTE format('CREATE TRIGGER sync_reference_anchor AFTER INSERT OR UPDATE OF %I OR DELETE ON work_system_internal.%I FOR EACH ROW EXECUTE FUNCTION work_system_internal.%I()', key_column, source_table, 'sync_ref_' || anchor);
  END LOOP;
END $migration$;

-- Only the maintenance connection may call this, in its own transaction.
-- INVOKER keeps cascades on user tables at the caller's restricted privileges.
CREATE FUNCTION work_system_internal.cleanup_next_reference_anchor() RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $cleanup$
DECLARE
  job work_system_internal.reference_anchor_removals%ROWTYPE;
BEGIN
  SELECT * INTO job FROM work_system_internal.reference_anchor_removals
    WHERE retry_at <= statement_timestamp()
    ORDER BY retry_at, kind, id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'empty'; END IF;
  IF job.kind NOT IN ('members','projects','channels','threads','issues') THEN
    RAISE EXCEPTION 'Unknown reference anchor kind';
  END IF;
  BEGIN
    EXECUTE format('DELETE FROM work_system_ref.%I WHERE id = $1', job.kind) USING job.id;
    SET CONSTRAINTS ALL IMMEDIATE;
  EXCEPTION WHEN integrity_constraint_violation THEN
    UPDATE work_system_internal.reference_anchor_removals
      SET retry_at = clock_timestamp() + interval '30 seconds'
      WHERE kind = job.kind AND id = job.id;
    RETURN 'retry';
  END;
  DELETE FROM work_system_internal.reference_anchor_removals WHERE kind = job.kind AND id = job.id;
  RETURN 'done';
END $cleanup$;
REVOKE ALL ON FUNCTION work_system_internal.cleanup_next_reference_anchor() FROM PUBLIC;
