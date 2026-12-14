-- compat: additive
-- Older servers ignore these columns: a cloud Agent's post keeps author_agent.
ALTER TABLE work_system_internal.threads ADD COLUMN author_cloud_agent_id uuid
  CONSTRAINT threads_author_cloud_agent_id_cloud_agents_id_fk
  REFERENCES work_system_internal.cloud_agents(id) ON DELETE SET NULL;

CREATE TABLE work_system_internal.channel_agents (
  channel_id text NOT NULL CONSTRAINT channel_agents_channel_id_channels_id_fk REFERENCES work_system_internal.channels(id) ON DELETE CASCADE,
  cloud_agent_id uuid NOT NULL CONSTRAINT channel_agents_cloud_agent_id_cloud_agents_id_fk REFERENCES work_system_internal.cloud_agents(id) ON DELETE CASCADE,
  joined_at timestamp(3) with time zone NOT NULL DEFAULT now(),
  CONSTRAINT channel_agents_channel_id_cloud_agent_id_pk PRIMARY KEY (channel_id, cloud_agent_id)
);

ALTER TABLE work_system_internal.agent_mention_replies
  ADD COLUMN cancelled_at timestamp(3) with time zone,
  ADD COLUMN created_at timestamp(3) with time zone NOT NULL DEFAULT now(),
  ADD CONSTRAINT agent_mention_replies_thread_agent UNIQUE (thread_id, agent_id);
