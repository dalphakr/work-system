-- compat: additive
CREATE TABLE work_system_internal.external_rdb_member (
  rdb_id uuid NOT NULL CONSTRAINT external_rdb_member_rdb_id_external_rdb_id_fk REFERENCES work_system_internal.external_rdb(id) ON DELETE CASCADE,
  member_id text NOT NULL CONSTRAINT external_rdb_member_member_id_ws_member_id_fk REFERENCES work_system_internal.ws_member(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  admin boolean NOT NULL DEFAULT false,
  CONSTRAINT external_rdb_member_rdb_id_member_id_pk PRIMARY KEY (rdb_id,member_id)
);
