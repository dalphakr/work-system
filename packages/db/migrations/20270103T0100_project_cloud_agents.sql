-- compat: additive
-- Neither a connector's project role nor a previous mention is an invitation.
CREATE TABLE work_system_internal.project_cloud_agents (
  project_id text NOT NULL CONSTRAINT project_cloud_agents_project_id_projects_id_fk
    REFERENCES work_system_internal.projects(id) ON DELETE CASCADE,
  cloud_agent_id uuid NOT NULL CONSTRAINT project_cloud_agents_cloud_agent_id_cloud_agents_id_fk
    REFERENCES work_system_internal.cloud_agents(id) ON DELETE CASCADE,
  role text NOT NULL CONSTRAINT project_cloud_agents_role CHECK (role IN ('admin', 'member')),
  joined_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT project_cloud_agents_project_id_cloud_agent_id_pk PRIMARY KEY (project_id, cloud_agent_id)
);
CREATE INDEX project_cloud_agents_cloud_agent_id_index
  ON work_system_internal.project_cloud_agents (cloud_agent_id);
