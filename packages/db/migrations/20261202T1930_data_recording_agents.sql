-- compat: additive
-- The name a member's Agent used in the run that last attested its data
-- recording (08 DA-06, P-274). PR Diffs and History show it instead of the
-- Agent's connection ID. Older servers ignore this table.
CREATE TABLE work_system_internal.data_recording_agent (
  workspace_id uuid NOT NULL CONSTRAINT data_recording_agent_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  member_id text NOT NULL CONSTRAINT data_recording_agent_member_id_ws_member_id_fk REFERENCES work_system_internal.ws_member(id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  agent_name text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT data_recording_agent_workspace_id_member_id_agent_id_pk PRIMARY KEY (workspace_id, member_id, agent_id)
);
