// MCP tool names that differ from the command name with dots as underscores.
const agentToolNames: Record<string, string> = {
  "projects.issue.createFromThread": "issue_create_from_thread",
  "projects.issue.update": "issue_update",
  "projects.issue.regenerateTitle": "issue_regenerate_title",
  "agentRun.previewAction": "agent_run_preview_action",
  "context.getChannel": "context_get_channel",
  "context.getThread": "context_get_thread",
  "member.list": "list_members",
  "member.get": "get_member",
  "projects.list": "list_projects",
  "projects.get": "get_project",
  "channel.list": "list_channels",
  "thread.list": "list_threads",
  "thread.get": "get_thread",
  "thread.search": "search_threads",
  "issue.list": "list_issues",
  "issue.get": "get_issue",
  "pr.get": "get_pull_request",
  "local.repo.getStatus": "local_repo_get_status",
  "local.repo.getFileDiff": "local_repo_get_file_diff",
  "local.repo.clearCurrentIssue": "local_repo_clear_current_issue",
  "local.repo.setCurrentIssue": "local_repo_set_current_issue",
  "local.repo.unlink": "local_repo_unlink",
  "local.repo.commitAndPush": "local_repo_commit_and_push",
  "local.repo.getDiff": "local_repo_get_diff",
  "local.repo.link": "local_repo_link",
  "local.repo.startBaseMerge": "local_repo_start_base_merge",
  "local.repo.writeResolution": "local_repo_write_resolution",
  "local.repo.completeBaseMerge": "local_repo_complete_base_merge",
  "local.repo.abortBaseMerge": "local_repo_abort_base_merge",
  "local.repo.cleanupMerged": "local_repo_cleanup_merged",
};
// The name of a command's tool in the run's tools/list.
export function agentToolName(command: string) {
  return agentToolNames[command] ?? command.replaceAll(".", "_");
}
