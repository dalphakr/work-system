-- compat: additive
CREATE TABLE work_system_internal.ws_context_version_block (
  key text PRIMARY KEY,
  workspace_id uuid NOT NULL CONSTRAINT ws_context_version_block_workspace_id_ws_workspace_id_fk
    REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  versions jsonb NOT NULL,
  checked_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX ws_context_block_checked ON work_system_internal.ws_context_version_block (checked_at);
CREATE TABLE work_system_internal.ws_context_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL CONSTRAINT ws_context_access_workspace_id_ws_workspace_id_fk
    REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  member_id text NOT NULL,
  role text NOT NULL,
  agent_id text,
  channel_id text NOT NULL,
  thread_id text,
  versions jsonb NOT NULL,
  fingerprint text NOT NULL CONSTRAINT ws_context_access_fingerprint_unique UNIQUE,
  expires_at timestamp with time zone NOT NULL
);
CREATE INDEX ws_context_access_expiry ON work_system_internal.ws_context_access (expires_at);
CREATE TABLE work_system_internal.ws_context_binding (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  access_id uuid NOT NULL CONSTRAINT ws_context_binding_access_id_ws_context_access_id_fk
    REFERENCES work_system_internal.ws_context_access(id),
  tool_versions jsonb,
  run_id uuid CONSTRAINT ws_context_binding_run_id_unique UNIQUE
    CONSTRAINT ws_context_binding_run_id_ws_agent_run_id_fk
    REFERENCES work_system_internal.ws_agent_run(id) ON DELETE CASCADE,
  request_id uuid CONSTRAINT ws_context_binding_request_id_unique UNIQUE
    CONSTRAINT ws_context_binding_request_id_agent_mention_replies_request_id_fk
    REFERENCES work_system_internal.agent_mention_replies(request_id) ON DELETE SET NULL,
  answer_id text CONSTRAINT ws_context_binding_answer_id_threads_id_fk
    REFERENCES work_system_internal.threads(id) ON DELETE CASCADE
);
CREATE INDEX ws_context_binding_answer ON work_system_internal.ws_context_binding (answer_id);
CREATE INDEX ws_context_binding_access ON work_system_internal.ws_context_binding (access_id);
CREATE INDEX ws_context_access_blocks ON work_system_internal.ws_context_access USING gin (versions)
  WHERE jsonb_typeof(versions)='object';
CREATE INDEX ws_context_tool_blocks ON work_system_internal.ws_context_binding USING gin (tool_versions)
  WHERE jsonb_typeof(tool_versions)='object';
