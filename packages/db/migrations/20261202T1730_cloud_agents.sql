-- compat: additive
-- Cloud Agents (04 9-17, P-249). Only hashes of the one-time connection code and
-- the long-lived Agent credential are stored. A disconnected Agent keeps its alias
-- so earlier posts never share a name with a later Agent.
CREATE TABLE work_system_internal.cloud_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL CONSTRAINT cloud_agents_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  member_id text NOT NULL CONSTRAINT cloud_agents_member_id_ws_member_id_fk REFERENCES work_system_internal.ws_member(id) ON DELETE CASCADE,
  service text NOT NULL CONSTRAINT cloud_agents_service CHECK (service IN ('chatgpt_dot')),
  alias text NOT NULL,
  permission text NOT NULL DEFAULT 'user' CONSTRAINT cloud_agents_permission CHECK (permission IN ('user', 'admin')),
  status text NOT NULL DEFAULT 'pending' CONSTRAINT cloud_agents_status CHECK (status IN ('pending', 'connected', 'disconnected')),
  connect_code_hash text CONSTRAINT cloud_agents_connect_code_hash_unique UNIQUE,
  connect_code_expires_at timestamptz,
  credential_hash text CONSTRAINT cloud_agents_credential_hash_unique UNIQUE,
  last_active_at timestamptz,
  connected_at timestamptz,
  disconnected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cloud_agents_code_pair CHECK ((connect_code_hash IS NULL) = (connect_code_expires_at IS NULL)),
  CONSTRAINT cloud_agents_disconnected_secrets CHECK (status <> 'disconnected' OR (connect_code_hash IS NULL AND credential_hash IS NULL))
);
CREATE UNIQUE INDEX cloud_agents_alias ON work_system_internal.cloud_agents (workspace_id, lower(alias));
CREATE INDEX cloud_agents_member ON work_system_internal.cloud_agents (member_id);
