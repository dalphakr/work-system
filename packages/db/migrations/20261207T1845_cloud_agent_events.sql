-- compat: additive
-- MCP Events a cloud Agent's service subscribes to (P-271). The server signs
-- each delivery with the subscription's secret, stored sealed. Older servers
-- ignore these tables and send nothing; the Agent still reads its mentions by
-- polling with its CLI.
CREATE TABLE work_system_internal.cloud_agent_event_subscriptions (
  id text PRIMARY KEY,
  workspace_id uuid NOT NULL CONSTRAINT cloud_agent_event_subscriptions_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  cloud_agent_id uuid NOT NULL CONSTRAINT cloud_agent_event_subscriptions_cloud_agent_id_cloud_agents_id_fk REFERENCES work_system_internal.cloud_agents(id) ON DELETE CASCADE,
  event text NOT NULL,
  url text NOT NULL,
  secret text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT cloud_agent_event_subscriptions_event CHECK (event IN ('mention.requested'))
);
CREATE INDEX cloud_agent_event_subscriptions_agent ON work_system_internal.cloud_agent_event_subscriptions (cloud_agent_id);
CREATE TABLE work_system_internal.cloud_agent_event_deliveries (
  subscription_id text NOT NULL CONSTRAINT cloud_agent_event_deliveries_subscription_id_cloud_agent_event_subscriptions_id_fk REFERENCES work_system_internal.cloud_agent_event_subscriptions(id) ON DELETE CASCADE,
  request_id uuid NOT NULL CONSTRAINT cloud_agent_event_deliveries_request_id_agent_mention_replies_request_id_fk REFERENCES work_system_internal.agent_mention_replies(request_id) ON DELETE CASCADE,
  attempts integer DEFAULT 0 NOT NULL,
  next_attempt_at timestamptz DEFAULT now() NOT NULL,
  last_status integer,
  outcome text,
  finished_at timestamptz,
  CONSTRAINT cloud_agent_event_deliveries_pk PRIMARY KEY (subscription_id, request_id),
  CONSTRAINT cloud_agent_event_deliveries_outcome CHECK (outcome IN ('delivered', 'dropped', 'failed'))
);
CREATE INDEX cloud_agent_event_deliveries_due ON work_system_internal.cloud_agent_event_deliveries (next_attempt_at) WHERE outcome IS NULL;
