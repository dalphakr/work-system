-- compat: additive
-- Cleans up pre-upgrade notifications whose target project or RDB access is
-- verifiably revoked under 05 NT-08, 05 NT-05, 05 UR-12, 03 PJ-13, 03 PJ-15,
-- and 08 DR-21.
-- Preserves readable targets, thread_follows (05 FW-07), archived projects
-- (03 PJ-16), disconnected/unavailable external RDBs (08 DX-08), deactivated
-- members who still retain project/RDB membership, and already-regranted rows
-- where no historical revocation log exists.

-- 1. Private project notifications for recipients not in project_members.
DELETE FROM work_system_internal.conversation_notifications n
USING work_system_internal.threads t
JOIN work_system_internal.channels c
  ON c.id = t.channel_id
JOIN work_system_internal.projects p
  ON p.id = c.project_id
 AND p.workspace_id = c.workspace_id
WHERE n.thread_id = t.id
  AND p.visibility = 'private'
  AND NOT EXISTS (
    SELECT 1
    FROM work_system_internal.project_members pm
    WHERE pm.project_id = p.id
      AND pm.user_id = n.user_id
  );

-- 2. Direct RDB notifications (built-in data channels and data-review inline
-- comment threads) for recipients without membership in that private RDB.
DELETE FROM work_system_internal.conversation_notifications n
USING work_system_internal.threads t
JOIN work_system_internal.channels c
  ON c.id = t.channel_id
WHERE n.thread_id = t.id
  AND (
    (
      (
        c.type IN ('rdb', 'schema', 'table', 'metric_view')
        OR t.data_review_rdb_id::text = c.workspace_id
      )
      AND EXISTS (
        SELECT 1
        FROM work_system_internal.builtin_rdb_settings s
        WHERE s.workspace_id::text = c.workspace_id
          AND s.private = true
      )
      AND NOT EXISTS (
        SELECT 1
        FROM work_system_internal.ws_member m
        LEFT JOIN work_system_internal.builtin_rdb_members rm
          ON rm.member_id = m.id
        WHERE m.workspace_id::text = c.workspace_id
          AND m.id = n.user_id
          AND (m.role = 'owner' OR rm.member_id IS NOT NULL)
      )
    )
    OR (
      t.data_review_rdb_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM work_system_internal.external_rdb er
        WHERE er.id = t.data_review_rdb_id
          AND er.workspace_id::text = c.workspace_id
          AND er.private = true
          AND er.owner_id <> n.user_id
          AND NOT EXISTS (
            SELECT 1
            FROM work_system_internal.external_rdb_member em
            WHERE em.rdb_id = er.id
              AND em.member_id = n.user_id
          )
      )
    )
  );

-- 3. Multi-RDB / single-RDB data_updated notifications: prune revoked RDB or
-- excluded-schema entries from event_data->'dataTargets' and delete rows with
-- no remaining targets. Disconnected external RDB targets (archived_at IS NOT
-- NULL) are preserved whenever the recipient still has RDB & schema access.
WITH target_eval AS (
  SELECT
    n.id,
    entry.elem,
    entry.ord,
    (
      jsonb_typeof(entry.elem) = 'object'
      AND (
        (
          entry.elem->>'rdbId' = c.workspace_id
          AND EXISTS (
            SELECT 1
            FROM work_system_internal.builtin_rdb_settings s
            WHERE s.workspace_id::text = c.workspace_id
              AND s.private = true
          )
          AND NOT EXISTS (
            SELECT 1
            FROM work_system_internal.ws_member m
            LEFT JOIN work_system_internal.builtin_rdb_members rm
              ON rm.member_id = m.id
            WHERE m.workspace_id::text = c.workspace_id
              AND m.id = n.user_id
              AND (m.role = 'owner' OR rm.member_id IS NOT NULL)
          )
        )
        OR EXISTS (
          SELECT 1
          FROM work_system_internal.external_rdb er
          WHERE er.id::text = entry.elem->>'rdbId'
            AND er.workspace_id::text = c.workspace_id
            AND (
              (
                er.private = true
                AND er.owner_id <> n.user_id
                AND NOT EXISTS (
                  SELECT 1
                  FROM work_system_internal.external_rdb_member em
                  WHERE em.rdb_id = er.id
                    AND em.member_id = n.user_id
                )
              )
              OR (
                entry.elem->>'schemaName' IS NOT NULL
                AND NOT (
                  er.included_schemas @> jsonb_build_array(entry.elem->>'schemaName')
                )
              )
            )
        )
      )
    ) AS revoked
  FROM work_system_internal.conversation_notifications n
  JOIN work_system_internal.threads t
    ON t.id = n.thread_id
  JOIN work_system_internal.channels c
    ON c.id = t.channel_id
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(n.event_data->'dataTargets') = 'array'
      THEN n.event_data->'dataTargets'
      ELSE '[]'::jsonb
    END
  ) WITH ORDINALITY AS entry(elem, ord)
  WHERE jsonb_typeof(n.event_data->'dataTargets') = 'array'
),
changes AS (
  SELECT
    id,
    COALESCE(
      jsonb_agg(elem ORDER BY ord) FILTER (WHERE NOT revoked),
      '[]'::jsonb
    ) AS remaining
  FROM target_eval
  GROUP BY id
  HAVING bool_or(revoked)
),
deleted AS (
  DELETE FROM work_system_internal.conversation_notifications n
  USING changes ch
  WHERE n.id = ch.id
    AND jsonb_array_length(ch.remaining) = 0
  RETURNING n.id
)
UPDATE work_system_internal.conversation_notifications n
SET event_data = jsonb_set(n.event_data, '{dataTargets}', ch.remaining, false)
FROM changes ch
WHERE n.id = ch.id
  AND jsonb_array_length(ch.remaining) > 0;
