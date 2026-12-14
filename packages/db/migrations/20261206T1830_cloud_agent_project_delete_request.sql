-- compat: additive
-- Archived project permanent deletion requests from a cloud Agent (P-277,
-- 04 9-17). An older server keeps working but can't show these cards.
ALTER TABLE work_system_internal.cloud_agent_requests
  DROP CONSTRAINT cloud_agent_requests_kind,
  ADD CONSTRAINT cloud_agent_requests_kind CHECK (kind IN ('pull.merge', 'thread.delete', 'channel.archive', 'project.archive', 'member.setRole', 'invitation.create', 'project.delete'));
