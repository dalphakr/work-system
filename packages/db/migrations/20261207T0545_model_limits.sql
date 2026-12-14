-- compat: additive
ALTER TABLE work_system_internal.ws_model ADD COLUMN account_windows jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN subscription_generation integer NOT NULL DEFAULT 0;
ALTER TABLE work_system_internal.ws_model_usage ALTER COLUMN member_id DROP NOT NULL;
