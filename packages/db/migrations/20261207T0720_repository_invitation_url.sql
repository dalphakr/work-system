-- compat: additive
ALTER TABLE work_system_internal.project_repository_grants ADD COLUMN invitation_url text;

UPDATE work_system_internal.project_repository_grants AS grant_row
SET invitation_url = 'https://github.com/' || project.repository || '/invitations'
FROM work_system_internal.projects AS project
WHERE grant_row.project_id = project.id
  AND grant_row.state = 'pending' AND grant_row.invitation IS NOT NULL;
