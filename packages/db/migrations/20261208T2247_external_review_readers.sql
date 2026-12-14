-- compat: breaking
-- The SQL reader verifies the definition of this view.
CREATE OR REPLACE VIEW work_system_internal.data_review_readers WITH (security_barrier=true) AS
SELECT m.workspace_id, m.id AS member_id
FROM work_system_internal.ws_member m
LEFT JOIN work_system_internal.builtin_rdb_settings s ON s.workspace_id=m.workspace_id
LEFT JOIN work_system_internal.builtin_rdb_members rm ON rm.member_id=m.id
WHERE m.active
  AND (s.workspace_id IS NULL OR NOT s.private OR m.role='owner' OR rm.member_id IS NOT NULL)
UNION ALL
SELECT r.id AS workspace_id, m.id AS member_id
FROM work_system_internal.external_rdb r
JOIN work_system_internal.ws_member m ON m.workspace_id=r.workspace_id AND m.active
WHERE r.archived_at IS NULL AND
  (NOT r.private OR r.owner_id=m.id OR EXISTS (
    SELECT FROM work_system_internal.external_rdb_member em
    WHERE em.rdb_id=r.id AND em.member_id=m.id));
