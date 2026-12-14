-- compat: additive
-- P-269. Data applied by a member who allowed a cloud Agent's merge request
-- records the Agent as the actor. Older servers leave both columns empty.
ALTER TABLE work_system_internal.data_pull_history
  ADD COLUMN cloud_agent_id uuid CONSTRAINT data_pull_history_cloud_agent_id_cloud_agents_id_fk REFERENCES work_system_internal.cloud_agents(id) ON DELETE SET NULL,
  ADD COLUMN agent_alias text;
