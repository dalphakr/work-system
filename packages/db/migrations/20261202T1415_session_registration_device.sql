-- compat: additive
-- Existing sessions have no registration proof. Enrolment occurs only at authentication.
CREATE TABLE work_system_internal.ws_session_registration (
  session_id text PRIMARY KEY CONSTRAINT ws_session_registration_session_id_ws_session_id_fk REFERENCES work_system_internal.ws_session(id) ON DELETE CASCADE,
  device_id text NOT NULL CHECK (device_id ~ '^[0-9a-f]{64}$')
);
