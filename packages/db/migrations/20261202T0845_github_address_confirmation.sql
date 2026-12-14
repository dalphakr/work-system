-- compat: additive

-- Existing redirects are configuration, not evidence of an observed authorization.
ALTER TABLE work_system_internal.project_github_apps ADD COLUMN verified_callback_key text;
ALTER TABLE work_system_internal.project_github_challenges ADD COLUMN address_key text;
ALTER TABLE work_system_internal.project_github_returns ADD COLUMN callback_key text;
ALTER TABLE work_system_internal.project_github_setups ADD COLUMN address_key text;
ALTER TABLE work_system_internal.project_github_registrations ADD COLUMN verified_callback_key text;
ALTER TABLE work_system_internal.project_github_webhook_state ADD COLUMN address_generation text;
