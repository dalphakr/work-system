-- compat: additive
ALTER TABLE work_system_internal.external_rdb
  ADD COLUMN unavailable boolean NOT NULL DEFAULT false,
  ADD COLUMN checked_at timestamptz,
  ADD COLUMN check_id uuid;
