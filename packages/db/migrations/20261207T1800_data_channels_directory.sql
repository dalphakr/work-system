-- compat: breaking
-- Older servers fingerprint the previous work_system.channels definition and
-- would refuse SQL reads of channels and threads.

-- 08 DB-05 (P-310): data channels (DC-01) are listed to people who can read
-- their RDB, as channel.get and the data channel commands decide (DC-03).
-- A built-in RDB follows its visibility, membership and the workspace Owner.
-- An external RDB also needs the schema to be shown (DX-03); disconnected
-- ones (DX-08) and plugin views, which read only the built-in RDB, see none.
-- threads follows through readable_threads, which joins this view.
CREATE OR REPLACE VIEW work_system.channels WITH (security_barrier=true) AS
SELECT c.id, c.type,
       CASE c.type
         WHEN 'self' THEN coalesce(people.first_name,'Me') || ' (you)'
         WHEN 'group_dm' THEN coalesce(nullif(c.name,''),nullif(people.others,''),'Only you')
         WHEN 'dm' THEN coalesce(people.others,'')
         ELSE c.name
       END AS name,
       c.project_id, c.folder_path, c.created_at::timestamptz AS created_at, a.archived_at
FROM work_system_internal.channels c
JOIN work_system_internal.verified_channel_viewer v ON c.workspace_id = v.workspace_id::text
LEFT JOIN work_system_internal.channel_archive_times a ON a.channel_id=c.id
LEFT JOIN LATERAL (
  SELECT (array_agg(u.name ORDER BY u.name,m.id))[1] AS first_name,
         string_agg(u.name || CASE WHEN m.active THEN '' ELSE ' (deactivated)' END,
                    ', ' ORDER BY u.name,m.id) FILTER (WHERE m.id<>v.member_id) AS others
  FROM work_system_internal.channel_members cm
  JOIN work_system_internal.ws_member m ON m.id=cm.user_id AND m.workspace_id=v.workspace_id
  JOIN work_system_internal.ws_user u ON u.id=m.id
  WHERE cm.channel_id=c.id AND c.type IN ('dm','group_dm','self')
) people ON true
WHERE c.type IN ('workspace','project','dm','group_dm','self','file','rdb','schema','table','metric_view')
  AND (c.project_id IS NULL OR EXISTS (
    SELECT FROM work_system_internal.projects p
    WHERE p.id=c.project_id AND p.workspace_id=v.workspace_id::text
      AND ((p.visibility='public' AND NOT p.archived) OR EXISTS (
        SELECT FROM work_system_internal.project_members pm
        WHERE pm.project_id=p.id AND pm.user_id=v.member_id))))
  AND (c.type NOT IN ('dm','group_dm','self') OR EXISTS (
    SELECT FROM work_system_internal.channel_members cm
    WHERE cm.channel_id=c.id AND cm.user_id=v.member_id))
  AND (v.plugin_kind IS NULL OR c.type NOT IN ('dm','group_dm','self') OR c.id=v.channel_id)
  AND (c.type<>'file' OR EXISTS (
    SELECT FROM work_system_internal.threads t
    WHERE t.channel_id=c.id AND t.deleted_at IS NULL
      AND (v.plugin_kind IS NULL OR EXISTS (SELECT FROM work_system_internal.plugin_sql_posts allowed WHERE allowed.id=t.id))
      AND (NOT t.is_private OR t.author_id=v.member_id)
      AND NOT EXISTS (SELECT FROM work_system_internal.threads anc
        WHERE anc.id=ANY(t.path) AND anc.is_private AND anc.author_id<>v.member_id)))
  AND (c.type NOT IN ('rdb','schema','table','metric_view') OR CASE
    WHEN coalesce(c.rdb_id::text,c.workspace_id)=c.workspace_id THEN
      EXISTS (SELECT FROM work_system_internal.ws_member viewer
        WHERE viewer.id=v.member_id AND viewer.role='owner')
      OR NOT EXISTS (SELECT FROM work_system_internal.builtin_rdb_settings s
        WHERE s.workspace_id=v.workspace_id AND s.private)
      OR EXISTS (SELECT FROM work_system_internal.builtin_rdb_members bm
        WHERE bm.member_id=v.member_id)
    ELSE v.plugin_kind IS NULL AND EXISTS (
      SELECT FROM work_system_internal.external_rdb r
      WHERE r.id=c.rdb_id AND r.workspace_id=v.workspace_id AND r.archived_at IS NULL
        AND (NOT r.private OR r.owner_id=v.member_id OR EXISTS (
          SELECT FROM work_system_internal.external_rdb_member em
          WHERE em.rdb_id=r.id AND em.member_id=v.member_id))
        AND (c.type<>'schema' OR r.included_schemas ? c.name)
        AND (c.type<>'table' OR EXISTS (
          SELECT FROM work_system_internal.external_table_channels x
          WHERE x.channel_id=c.id AND x.rdb_id=r.id AND r.included_schemas ? x.schema_name)))
  END);
