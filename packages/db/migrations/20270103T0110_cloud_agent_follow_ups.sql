-- compat: additive
-- Existing requests came from explicit mentions. Only an explicit mention
-- can start a subscription for its discussion.
ALTER TABLE work_system_internal.agent_mention_replies
  ADD COLUMN follow_up boolean NOT NULL DEFAULT false;
