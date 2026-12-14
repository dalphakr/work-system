-- compat: additive

CREATE SCHEMA work_system;
REVOKE ALL ON SCHEMA work_system FROM PUBLIC;
CREATE TABLE work_system_internal.sql_viewer_key (
  singleton boolean PRIMARY KEY CHECK (singleton),
  key_hex text NOT NULL,
  inner_pad text NOT NULL,
  outer_pad text NOT NULL
);
REVOKE ALL ON work_system_internal.sql_viewer_key FROM PUBLIC;

-- Installation-specific HMAC-SHA256 key. Precompute the two RFC 2104 blocks
-- once so directory reads only hash the signed message. No extension required.
WITH secret AS MATERIALIZED (
  SELECT uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()) AS bytes
), block AS (
  SELECT bytes, bytes || decode(repeat('00',32),'hex') AS padded FROM secret
)
INSERT INTO work_system_internal.sql_viewer_key
SELECT true, encode(bytes,'hex'),
       string_agg(lpad(to_hex(get_byte(padded,i) # 54),2,'0'),'' ORDER BY i),
       string_agg(lpad(to_hex(get_byte(padded,i) # 92),2,'0'),'' ORDER BY i)
FROM block CROSS JOIN generate_series(0,63) i GROUP BY bytes;

CREATE VIEW work_system_internal.verified_directory_viewer WITH (security_barrier=true) AS
SELECT viewer.workspace_id, viewer.id AS member_id
FROM work_system_internal.ws_session s
JOIN work_system_internal.ws_member viewer ON viewer.id = s.user_id
CROSS JOIN work_system_internal.sql_viewer_key k
WHERE s.id = current_setting('work_system.viewer_session', true)
  AND viewer.active AND s.expires_at > statement_timestamp()
  AND current_setting('work_system.viewer', true) COLLATE pg_catalog."C" = encode(sha256(
    decode(k.outer_pad, 'hex') || sha256(decode(k.inner_pad, 'hex') || convert_to(
      'members-v1/' || extract(epoch from pg_postmaster_start_time())::text || '/' ||
      pg_current_xact_id_if_assigned()::text || '/' ||
      viewer.workspace_id::text || '/' || encode(convert_to(viewer.id, 'UTF8'), 'hex') ||
      '/' || encode(convert_to(s.id, 'UTF8'), 'hex'), 'UTF8'))), 'hex');
REVOKE ALL ON work_system_internal.verified_directory_viewer FROM PUBLIC;

CREATE VIEW work_system.members WITH (security_barrier=true) AS
SELECT m.id, u.name, u.email, u.image AS avatar_url, m.role,
       CASE WHEN m.active THEN 'active' ELSE 'deactivated' END AS status, u.created_at
FROM work_system_internal.ws_member m
JOIN work_system_internal.ws_user u ON u.id = m.id
WHERE m.workspace_id = (
  SELECT workspace_id FROM work_system_internal.verified_directory_viewer
);
REVOKE ALL ON work_system.members FROM PUBLIC;

-- Upgrades may already have the restricted roles. On a first installation
-- the DBA / embedded provisioning script grants these after creating them.
DO $grant$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('ws_sql_reader','ws_sql_writer') LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA work_system TO %I', r);
    EXECUTE format('GRANT SELECT ON work_system.members TO %I', r);
  END LOOP;
END
$grant$;
