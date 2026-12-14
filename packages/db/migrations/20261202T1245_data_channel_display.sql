-- compat: breaking
-- Older servers read unknown non-project channel kinds as workspace-visible.
CREATE TABLE work_system_internal.data_channel_display (
  channel_id text NOT NULL CONSTRAINT data_channel_display_channel_id_channels_id_fk REFERENCES work_system_internal.channels(id) ON DELETE CASCADE,
  member_id text NOT NULL CONSTRAINT data_channel_display_member_id_ws_member_id_fk REFERENCES work_system_internal.ws_member(id) ON DELETE CASCADE,
  mode text NOT NULL,
  CONSTRAINT data_channel_display_channel_id_member_id_pk PRIMARY KEY(channel_id, member_id)
);

-- Existing public roots already have an original publication time and UUID.
-- Do not materialize ancestors for a merely ensured table or a private draft.
CREATE TEMP TABLE data_parent_posts ON COMMIT DROP AS
SELECT t.id, t.channel_id, t.author_id, t.author_agent, t.published_at,
       c.workspace_id, c.schema_name, room.creator_id,
       'ds-' || encode(sha256(convert_to(array_to_json(ARRAY[c.workspace_id::text,c.schema_name])::text,'UTF8')),'hex') AS schema_id,
       'dr-' || c.workspace_id AS rdb_id
FROM work_system_internal.table_channels c
JOIN work_system_internal.channels room ON room.id=c.channel_id
JOIN work_system_internal.threads t ON t.channel_id=c.channel_id
WHERE t.parent_thread_id IS NULL AND NOT t.is_private AND t.deleted_at IS NULL AND t.type<>'activity' AND t.published_at IS NOT NULL;

INSERT INTO work_system_internal.channels(id,workspace_id,type,name,creator_id)
SELECT DISTINCT ON (schema_id) schema_id,workspace_id,'schema',schema_name,creator_id
FROM data_parent_posts ORDER BY schema_id,published_at,id;
INSERT INTO work_system_internal.channels(id,workspace_id,type,name,creator_id)
SELECT DISTINCT ON (p.rdb_id) p.rdb_id,p.workspace_id,'rdb',coalesce(s.display_name,'Workspace'),p.creator_id
FROM data_parent_posts p LEFT JOIN work_system_internal.builtin_rdb_settings s USING(workspace_id)
ORDER BY p.rdb_id,p.published_at,p.id;
INSERT INTO work_system_internal.channel_events(id,channel_id,source_channel_id,thread_id,type,actor_member_id,actor_agent,created_at)
SELECT gen_random_uuid(), parent.id, p.channel_id,p.id,'thread_posted',p.author_id,p.author_agent,p.published_at
FROM data_parent_posts p CROSS JOIN LATERAL (VALUES(p.schema_id),(p.rdb_id)) AS parent(id);

-- Carry only unfinished C-23 batches forward. Publishing a subtree can close
-- a batch with more than ten replies. A later deletion removes a pending ID
-- but must not reopen a batch that was already complete.
DO $$
DECLARE
  action record;
  last_root text;
  pending text[] := '{}';
BEGIN
  FOR action IN
    WITH replies AS (
      SELECT t.id, t.root_id, t.published_at, t.deleted_at, p.published_at AS root_published_at,
             p.workspace_id
        FROM data_parent_posts p JOIN work_system_internal.threads t
          ON t.root_id=p.id AND t.channel_id=p.channel_id
       WHERE t.parent_thread_id IS NOT NULL AND NOT t.is_private
         AND t.type<>'activity' AND t.published_at IS NOT NULL
    ), history AS (
      SELECT r.id, r.root_id, r.published_at, r.deleted_at, r.root_published_at,
             min(e.sequence) FILTER (WHERE e.type='thread.created' AND e.audience->>'type'='thread') AS created_seq,
             min(e.sequence) FILTER (WHERE e.type='thread.published') AS published_seq,
             min(e.sequence) FILTER (WHERE e.type='thread.deleted') AS deleted_seq
        FROM replies r LEFT JOIN work_system_internal.ws_event e
          ON e.workspace_id=r.workspace_id AND e.payload->>'threadId'=r.id
         AND e.type IN ('thread.created','thread.published','thread.deleted')
       GROUP BY r.id,r.root_id,r.published_at,r.deleted_at,r.root_published_at
    ), changes AS (
      SELECT id, root_id, published_at AS at, coalesce(created_seq,published_seq) AS seq,
             false AS removing, created_seq AS individual_post
        FROM history
       WHERE published_at<>root_published_at OR created_seq IS NOT NULL
      UNION ALL
      SELECT id, root_id, deleted_at, deleted_seq, true, deleted_seq
        FROM history WHERE deleted_at IS NOT NULL
    ), batches AS (
      SELECT root_id, at, removing, min(seq) AS seq, array_agg(id) AS ids
        FROM changes GROUP BY root_id,at,removing,individual_post
    )
    SELECT * FROM batches
    ORDER BY root_id,
      CASE WHEN bool_and(seq IS NOT NULL) OVER (PARTITION BY root_id) THEN seq END,
      at,removing,seq
  LOOP
    IF last_root IS DISTINCT FROM action.root_id THEN
      INSERT INTO work_system_internal.channel_event_replies(reply_id,thread_id,counted)
        SELECT id,last_root,false FROM unnest(pending) AS id;
      last_root := action.root_id;
      pending := '{}';
    END IF;
    IF action.removing THEN
      pending := ARRAY(SELECT id FROM unnest(pending) AS id WHERE NOT (id=ANY(action.ids)));
    ELSIF cardinality(pending) + cardinality(action.ids) >= 10 THEN
      pending := '{}';
    ELSE
      pending := pending || action.ids;
    END IF;
  END LOOP;
  INSERT INTO work_system_internal.channel_event_replies(reply_id,thread_id,counted)
    SELECT id,last_root,false FROM unnest(pending) AS id;
END
$$;
