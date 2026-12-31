-- compat: breaking
-- Older servers can publish a private branch without its transcript audience
-- and delete the root without withdrawing the generated replies.
-- Preserve the current audience of pre-migration usage. New calls capture
-- their personal owner at charge time, independent of registration changes.
ALTER TABLE work_system_internal.ws_model_usage ADD COLUMN personal_owner_id text;
UPDATE work_system_internal.ws_model_usage u
SET personal_owner_id = m.creator_id
FROM work_system_internal.ws_model m
WHERE u.ai_model_id = m.id AND m.scope = 'personal';

CREATE TABLE work_system_internal.transcript_posts (
  root_id text PRIMARY KEY CONSTRAINT transcript_posts_root_id_threads_id_fk
    REFERENCES work_system_internal.threads(id) ON DELETE CASCADE,
  is_private boolean NOT NULL,
  source text NOT NULL,
  status text NOT NULL,
  duration_ms integer NOT NULL,
  recorded_at timestamp(3) with time zone,
  completion_hash text,
  model_scope text NOT NULL,
  -- Keep the selected ID even if the registration is removed. Never
  -- cascade provider deletion into posts or substitute another model.
  ai_model_id uuid NOT NULL,
  model_id text NOT NULL,
  allow_private boolean NOT NULL DEFAULT false,
  personal_pending text,
  personal_calls integer NOT NULL DEFAULT 0,
  attempt integer NOT NULL DEFAULT 0,
  speaker_count integer NOT NULL DEFAULT 0,
  revision integer NOT NULL DEFAULT 0,
  incomplete boolean NOT NULL DEFAULT false,
  error text,
  model_failed boolean NOT NULL DEFAULT false,
  progress_at timestamp(3) with time zone NOT NULL DEFAULT now()
);

-- A discarded attempt must not authorize a delayed personal response.
CREATE TABLE work_system_internal.transcript_personal_grants (
  call_id uuid PRIMARY KEY,
  root_id text NOT NULL CONSTRAINT transcript_personal_grants_root_id_transcript_posts_root_id_fk
    REFERENCES work_system_internal.transcript_posts(root_id) ON DELETE CASCADE,
  attempt integer NOT NULL,
  binding text NOT NULL
);
CREATE INDEX transcript_personal_grants_root ON work_system_internal.transcript_personal_grants (root_id);

-- A later validated offset confirms earlier sealed replies. A retry
-- retains only that prefix, and cannot extend the original expiry.
CREATE TABLE work_system_internal.transcript_batches (
  root_id text NOT NULL CONSTRAINT transcript_batches_root_id_transcript_posts_root_id_fk
    REFERENCES work_system_internal.transcript_posts(root_id) ON DELETE CASCADE,
  prompt_hash text NOT NULL,
  start_turn integer NOT NULL,
  confirmed boolean NOT NULL DEFAULT false,
  expires_at timestamp(3) with time zone NOT NULL,
  sealed_reply text NOT NULL,
  CONSTRAINT transcript_batches_pk PRIMARY KEY (root_id, prompt_hash)
);

CREATE INDEX transcript_batches_expiry ON work_system_internal.transcript_batches (expires_at);
CREATE INDEX transcript_batches_position ON work_system_internal.transcript_batches (root_id, start_turn);

-- A topic is a native reply, separate from even its first spoken line.
CREATE TABLE work_system_internal.transcript_topics (
  thread_id text PRIMARY KEY CONSTRAINT transcript_topics_thread_id_threads_id_fk
    REFERENCES work_system_internal.threads(id) ON DELETE CASCADE,
  root_id text NOT NULL CONSTRAINT transcript_topics_root_id_transcript_posts_root_id_fk
    REFERENCES work_system_internal.transcript_posts(root_id) ON DELETE CASCADE,
  topic integer NOT NULL,
  CONSTRAINT transcript_topic_number UNIQUE (root_id, topic)
);

CREATE TABLE work_system_internal.transcript_turns (
  thread_id text PRIMARY KEY CONSTRAINT transcript_turns_thread_id_threads_id_fk
    REFERENCES work_system_internal.threads(id) ON DELETE CASCADE,
  root_id text NOT NULL,
  ordinal integer NOT NULL,
  start_ms integer NOT NULL,
  end_ms integer NOT NULL,
  topic integer NOT NULL,
  topic_title text,
  original text NOT NULL,
  original_speaker text NOT NULL,
  model_speaker text NOT NULL,
  uncertain boolean NOT NULL,
  speaker_id text NOT NULL,
  speaker_number integer NOT NULL,
  speaker_name text NOT NULL,
  member_id text,
  CONSTRAINT transcript_turn_topic_fk FOREIGN KEY (root_id, topic)
    REFERENCES work_system_internal.transcript_topics(root_id, topic) ON DELETE CASCADE
);
CREATE UNIQUE INDEX transcript_turn_order ON work_system_internal.transcript_turns (root_id, ordinal);

CREATE TABLE work_system_internal.transcript_corrections (
  root_id text NOT NULL CONSTRAINT transcript_corrections_root_id_transcript_posts_root_id_fk
    REFERENCES work_system_internal.transcript_posts(root_id) ON DELETE CASCADE,
  revision integer NOT NULL,
  actor_id text NOT NULL,
  thread_id text NOT NULL,
  scope text NOT NULL,
  previous jsonb NOT NULL,
  replacement jsonb NOT NULL,
  created_at timestamp(3) with time zone NOT NULL DEFAULT now(),
  CONSTRAINT transcript_corrections_pk PRIMARY KEY (root_id, revision)
);
