-- compat: additive
CREATE TABLE work_system_internal.agent_mention_replies (
  request_id uuid PRIMARY KEY,
  delivery_id uuid NOT NULL DEFAULT gen_random_uuid() CONSTRAINT agent_mention_replies_delivery_id_unique UNIQUE,
  workspace_id uuid NOT NULL CONSTRAINT agent_mention_replies_workspace_id_ws_workspace_id_fk REFERENCES work_system_internal.ws_workspace(id) ON DELETE CASCADE,
  thread_id text NOT NULL CONSTRAINT agent_mention_replies_thread_id_threads_id_fk REFERENCES work_system_internal.threads(id) ON DELETE CASCADE,
  member_id text NOT NULL CONSTRAINT agent_mention_replies_member_id_ws_member_id_fk REFERENCES work_system_internal.ws_member(id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  completed boolean NOT NULL DEFAULT false,
  reply_id text CONSTRAINT agent_mention_replies_reply_id_threads_id_fk REFERENCES work_system_internal.threads(id) ON DELETE SET NULL
);
CREATE INDEX agent_mention_replies_thread ON work_system_internal.agent_mention_replies(thread_id);
