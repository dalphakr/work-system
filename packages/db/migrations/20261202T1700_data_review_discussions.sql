-- compat: breaking
-- Older servers would read these discussions as ordinary project replies.
ALTER TABLE work_system_internal.threads ADD COLUMN data_review_rdb_id uuid;

CREATE VIEW work_system_internal.data_review_readers WITH (security_barrier=true) AS
SELECT m.workspace_id, m.id AS member_id
FROM work_system_internal.ws_member m
LEFT JOIN work_system_internal.builtin_rdb_settings s ON s.workspace_id=m.workspace_id
LEFT JOIN work_system_internal.builtin_rdb_members rm ON rm.member_id=m.id
WHERE m.active
  AND (s.workspace_id IS NULL OR NOT s.private OR m.role='owner' OR rm.member_id IS NOT NULL);
REVOKE ALL ON work_system_internal.data_review_readers FROM PUBLIC;

-- Any producer of a reply, including sync and Agents, keeps the parent's scope.
CREATE FUNCTION work_system_internal.inherit_data_review_rdb() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE parent_rdb uuid;
BEGIN
  SELECT data_review_rdb_id INTO parent_rdb
  FROM work_system_internal.threads WHERE id=NEW.parent_thread_id;
  IF parent_rdb IS NOT NULL THEN
    NEW.data_review_rdb_id := parent_rdb;
  END IF;
  IF NEW.data_review_rdb_id IS NOT NULL AND NEW.send_to_channel THEN
    RAISE EXCEPTION 'Data review replies stay in the discussion.';
  END IF;
  RETURN NEW;
END
$body$;
CREATE TRIGGER ws_inherit_data_review_rdb BEFORE INSERT ON work_system_internal.threads
FOR EACH ROW WHEN (NEW.parent_thread_id IS NOT NULL)
EXECUTE FUNCTION work_system_internal.inherit_data_review_rdb();

-- Allocate one address for each existing array entry without changing its order or snapshot.
WITH legacy AS MATERIALIZED (
  SELECT r.thread_id AS review_id, note, ordinal, gen_random_uuid()::text AS id,
         p.channel_id, p.root_id, p.path, p.author_id, p.github_author, p.is_private,
         p.created_at, p.published_at, p.deleted_at, c.workspace_id::uuid AS rdb_id
  FROM work_system_internal.data_pull_review r
  JOIN work_system_internal.threads p ON p.id=r.thread_id
  JOIN work_system_internal.channels c ON c.id=p.channel_id
  CROSS JOIN LATERAL jsonb_array_elements(r.data_comments) WITH ORDINALITY AS notes(note, ordinal)
), created AS (
  INSERT INTO work_system_internal.threads
    (id, channel_id, parent_thread_id, root_id, path, author_id, github_author, body,
     is_private, data_review_rdb_id, created_at, published_at, deleted_at)
  SELECT id, channel_id, review_id, root_id, array_append(path,review_id), author_id, github_author,
         CASE WHEN deleted_at IS NULL THEN note->>'body' ELSE '' END,
         is_private, rdb_id, created_at, published_at, deleted_at
  FROM legacy
  RETURNING id
), bound AS (
  SELECT review_id, jsonb_agg(note || jsonb_build_object('threadId', legacy.id) ORDER BY ordinal) AS notes
  FROM legacy JOIN created USING (id)
  GROUP BY review_id
)
UPDATE work_system_internal.data_pull_review r
SET data_comments=bound.notes
FROM bound WHERE r.thread_id=bound.review_id;

CREATE OR REPLACE VIEW work_system_internal.readable_threads WITH (security_barrier=true) AS
SELECT t.id, t.channel_id, CASE WHEN v.plugin_kind IS NULL OR EXISTS (SELECT FROM work_system_internal.plugin_sql_posts parent WHERE parent.id=t.parent_thread_id) THEN t.parent_thread_id END AS parent_id, t.author_id AS author_member_id,
       t.author_agent, t.body, CASE WHEN t.is_private THEN 'private' ELSE 'public' END AS visibility,
       coalesce(t.published_at,t.created_at)::timestamptz AS posted_at,
       CASE WHEN t.edited_at > t.published_at THEN t.edited_at::timestamptz END AS updated_at,
       t.deleted_at IS NOT NULL AS deleted
FROM work_system_internal.threads t
JOIN work_system.channels c ON c.id=t.channel_id
CROSS JOIN work_system_internal.verified_thread_viewer v
WHERE (v.plugin_kind IS NULL OR EXISTS (SELECT FROM work_system_internal.plugin_sql_posts allowed WHERE allowed.id=t.id))
  AND (NOT t.is_private OR t.author_id=v.member_id)
  AND (t.data_review_rdb_id IS NULL OR EXISTS (SELECT FROM work_system_internal.data_review_readers r
    WHERE r.workspace_id=t.data_review_rdb_id AND r.member_id=v.member_id))
  AND NOT EXISTS (SELECT FROM work_system_internal.threads a
    WHERE a.id=ANY(t.path) AND a.is_private AND a.author_id<>v.member_id)
  AND (t.deleted_at IS NULL OR EXISTS (
    SELECT FROM work_system_internal.threads d WHERE t.id=ANY(d.path) AND d.deleted_at IS NULL
      AND (v.plugin_kind IS NULL OR EXISTS (SELECT FROM work_system_internal.plugin_sql_posts allowed WHERE allowed.id=d.id))
      AND (NOT d.is_private OR d.author_id=v.member_id)
      AND (d.data_review_rdb_id IS NULL OR EXISTS (SELECT FROM work_system_internal.data_review_readers r
        WHERE r.workspace_id=d.data_review_rdb_id AND r.member_id=v.member_id))
      AND NOT EXISTS (SELECT FROM work_system_internal.threads a
        WHERE a.id=ANY(d.path) AND a.is_private AND a.author_id<>v.member_id)));
