-- compat: breaking
-- Older servers do not apply RDB visibility to metric_view channels.
-- Keep the last resolved Metric View identity across deletion of its definition.
ALTER TABLE work_system_internal.channels ADD COLUMN metric_view_id uuid;
