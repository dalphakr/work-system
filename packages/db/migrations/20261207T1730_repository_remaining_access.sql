-- compat: additive
ALTER TABLE work_system_internal.project_repository_grants ADD COLUMN remaining_access text;

-- Only organization access was recorded for revoked grants before 03 PJ-10.2.
UPDATE work_system_internal.project_repository_grants
SET remaining_access = 'organization'
WHERE state = 'retained' AND inherited IS TRUE;
