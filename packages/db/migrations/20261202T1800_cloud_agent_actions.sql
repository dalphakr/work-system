-- compat: additive
-- A cloud Agent reacts and shares with its own credential (P-249 phase 2).
-- Older servers ignore this column: the notice keeps actor_agent.
ALTER TABLE work_system_internal.conversation_notifications
  ADD COLUMN actor_cloud_agent_id uuid
  CONSTRAINT conversation_notifications_actor_cloud_agent_id_cloud_agents_id_fk
  REFERENCES work_system_internal.cloud_agents(id) ON DELETE SET NULL;
