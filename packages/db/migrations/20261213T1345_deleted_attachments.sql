-- compat: additive
CREATE TABLE work_system_internal.deleted_attachments (
  attachment_id text PRIMARY KEY,
  thread_id text CONSTRAINT deleted_attachments_thread_id_threads_id_fk REFERENCES work_system_internal.threads(id) ON DELETE SET NULL
);
CREATE INDEX deleted_attachments_thread
  ON work_system_internal.deleted_attachments(thread_id);

-- Record physical removal, never a change of primary Agent post. A cascade
-- can already have removed the post. Only reserve the ID in that case.
CREATE FUNCTION work_system_internal.retire_attachment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO work_system_internal.deleted_attachments(attachment_id, thread_id)
    VALUES (lower(OLD.id), (SELECT id FROM work_system_internal.threads
                     WHERE id = OLD.thread_id AND deleted_at IS NULL));
    RETURN OLD;
  END IF;
  IF EXISTS (SELECT FROM work_system_internal.deleted_attachments WHERE attachment_id = lower(NEW.id)) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE EXECUTE ON FUNCTION work_system_internal.retire_attachment() FROM PUBLIC;
CREATE TRIGGER retire_attachment AFTER DELETE ON work_system_internal.thread_attachments
  FOR EACH ROW WHEN (OLD.thread_id IS NOT NULL OR OLD.agent_thread_id IS NOT NULL)
  EXECUTE FUNCTION work_system_internal.retire_attachment();
CREATE TRIGGER reserve_attachment BEFORE INSERT ON work_system_internal.thread_attachments
  FOR EACH ROW EXECUTE FUNCTION work_system_internal.retire_attachment();
