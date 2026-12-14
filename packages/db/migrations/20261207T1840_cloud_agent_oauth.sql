-- compat: additive
-- OAuth 2.1 for the read-only MCP a cloud Agent's service connects to (P-271).
-- Codes and tokens are stored only as hashes. Older servers ignore these
-- tables, so their MCP keeps refusing the tokens.
CREATE TABLE work_system_internal.cloud_agent_oauth_requests (
  id text PRIMARY KEY,
  client_id text NOT NULL,
  client_name text NOT NULL,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  state text,
  scope text NOT NULL,
  resource text NOT NULL,
  expires_at timestamptz NOT NULL,
  cloud_agent_id uuid CONSTRAINT cloud_agent_oauth_requests_cloud_agent_id_cloud_agents_id_fk REFERENCES work_system_internal.cloud_agents(id) ON DELETE CASCADE,
  code_hash text CONSTRAINT cloud_agent_oauth_requests_code_hash_unique UNIQUE,
  created_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT cloud_agent_oauth_requests_code_agent CHECK ((code_hash IS NULL) = (cloud_agent_id IS NULL))
);
CREATE INDEX cloud_agent_oauth_requests_expires ON work_system_internal.cloud_agent_oauth_requests (expires_at);
CREATE TABLE work_system_internal.cloud_agent_oauth_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cloud_agent_id uuid NOT NULL CONSTRAINT cloud_agent_oauth_grants_cloud_agent_id_cloud_agents_id_fk REFERENCES work_system_internal.cloud_agents(id) ON DELETE CASCADE,
  client_id text NOT NULL,
  scope text NOT NULL,
  resource text NOT NULL,
  access_token_hash text NOT NULL CONSTRAINT cloud_agent_oauth_grants_access_token_hash_unique UNIQUE,
  access_expires_at timestamptz NOT NULL,
  refresh_token_hash text NOT NULL CONSTRAINT cloud_agent_oauth_grants_refresh_token_hash_unique UNIQUE,
  refresh_expires_at timestamptz NOT NULL,
  previous_refresh_hash text CONSTRAINT cloud_agent_oauth_grants_previous_refresh_hash_unique UNIQUE,
  refreshed_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX cloud_agent_oauth_grants_agent ON work_system_internal.cloud_agent_oauth_grants (cloud_agent_id);
