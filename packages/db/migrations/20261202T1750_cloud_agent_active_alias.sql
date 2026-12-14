-- compat: additive
-- A disconnected Cloud Agent leaves the Agents list, so its alias must not block
-- a new Agent with the same name (P-249). Its posts stay tied to its id.
DROP INDEX work_system_internal.cloud_agents_alias;
CREATE UNIQUE INDEX cloud_agents_alias ON work_system_internal.cloud_agents (workspace_id, lower(alias)) WHERE status <> 'disconnected';
