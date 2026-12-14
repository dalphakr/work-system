-- compat: additive
CREATE TABLE work_system_internal.project_github_installations (
  workspace_id text NOT NULL,
  installation_id text NOT NULL,
  account_login text NOT NULL,
  account_type text,
  repository_selection text,
  suspended boolean NOT NULL DEFAULT false,
  installed_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT project_github_installations_workspace_id_installation_id_pk
    PRIMARY KEY (workspace_id, installation_id),
  CONSTRAINT project_github_installations_workspace_id_account_login_unique
    UNIQUE (workspace_id, account_login)
);

-- The single installation saved before 03 GH-04 was on the App's account.
INSERT INTO work_system_internal.project_github_installations
  (workspace_id, installation_id, account_login)
SELECT workspace_id, installation_id, organization
FROM work_system_internal.project_github_apps
ON CONFLICT DO NOTHING;
