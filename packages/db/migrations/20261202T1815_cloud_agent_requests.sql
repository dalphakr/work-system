-- compat: additive
-- Merge, delete, archive and manage actions a cloud Agent asks a member to
-- allow in the thread (P-134, 04 9-17). The Agent's post carries the card.
-- Older servers ignore this table and never show the card.
CREATE TABLE work_system_internal.cloud_agent_requests (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL CONSTRAINT cloud_agent_requests_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  cloud_agent_id uuid NOT NULL CONSTRAINT cloud_agent_requests_cloud_agent_id_cloud_agents_id_fk REFERENCES work_system_internal.cloud_agents(id) ON DELETE CASCADE,
  mention_request_id uuid NOT NULL CONSTRAINT cloud_agent_requests_mention_request_id_agent_mention_replies_request_id_fk REFERENCES work_system_internal.agent_mention_replies(request_id) ON DELETE CASCADE,
  thread_id text NOT NULL CONSTRAINT cloud_agent_requests_thread_id_threads_id_fk REFERENCES work_system_internal.threads(id) ON DELETE CASCADE,
  requested_by text CONSTRAINT cloud_agent_requests_requested_by_ws_member_id_fk REFERENCES work_system_internal.ws_member(id) ON DELETE SET NULL,
  kind text NOT NULL CONSTRAINT cloud_agent_requests_kind CHECK (kind IN ('pull.merge')),
  input jsonb NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CONSTRAINT cloud_agent_requests_status CHECK (status IN ('pending', 'allowed', 'denied', 'canceled')),
  responded_by text CONSTRAINT cloud_agent_requests_responded_by_ws_member_id_fk REFERENCES work_system_internal.ws_member(id) ON DELETE SET NULL,
  responded_at timestamptz,
  failure text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cloud_agent_requests_thread_id_unique UNIQUE (thread_id)
);
CREATE INDEX cloud_agent_requests_agent ON work_system_internal.cloud_agent_requests (cloud_agent_id) WHERE status = 'pending';

