import type { QueryClient } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import {
  type CommandOutput,
  type Member,
  RequestError,
  type Session,
  type Workspace,
} from "./api";

type Directory = CommandOutput<typeof projectCommands.directory>;
export type DirectoryProject = Directory["projects"][number];

export function canBrowseProjects(member: Pick<Member, "active" | "role">) {
  return member.active && member.role === "owner";
}

export function directoryKey(me: Session, archived: boolean) {
  return [
    "files",
    projectCommands.directory.name,
    me.workspace.id,
    me.member.id,
    { archived },
  ] as const;
}

export function directoryRows(
  projects: DirectoryProject[],
  archived: boolean,
  filter: string,
) {
  const term = filter.trim().toLowerCase();
  return projects.filter(
    (row) =>
      row.archived === archived &&
      [row.name, row.identifier, row.repository].some((value) =>
        value.toLowerCase().includes(term),
      ),
  );
}

export function directoryChannel(project: DirectoryProject) {
  if (!project.role && (project.archived || project.visibility === "private"))
    return null;
  return project.defaultChannelId;
}

export async function joinDirectoryProject(
  api: Workspace,
  cache: QueryClient,
  me: Session,
  projectId: string,
) {
  if (!canBrowseProjects(me.member) || api.lifetime.signal.aborted) return;
  // A role change can arrive while Browse is open. Refresh the same identity
  // observed by Phone before dispatching a command with role-specific effects.
  await cache.refetchQueries(
    { queryKey: ["identity"], exact: true },
    { cancelRefetch: false, throwOnError: true },
  );
  const current = cache.getQueryData<Session>(["identity"]);
  if (
    api.lifetime.signal.aborted ||
    !current ||
    !canBrowseProjects(current.member) ||
    current.workspace.id !== me.workspace.id ||
    current.member.id !== me.member.id
  )
    return;
  // Only a successful active directory read can authorize the UI action.
  // Never fall back to legacy project lists on servers without the directory.
  const key = directoryKey(me, false);
  const directory = cache.getQueryState<Directory>(key);
  const project = directory?.data?.projects.find((row) => row.id === projectId);
  if (
    directory?.status !== "success" ||
    !project ||
    project.archived ||
    project.role
  )
    return;

  await api.call(managementCommands.join, { projectId });
  if (api.lifetime.signal.aborted) return;
  // Home is unmounted while browsing. Refresh its joined lists too, without
  // copying discovery-only metadata into a content or membership cache.
  for (const queryKey of [
    ["files", projectCommands.list.name],
    ["chat", conversationCommands.listChannels.name],
  ])
    void cache.invalidateQueries({ queryKey, refetchType: "all" });
  void cache.invalidateQueries({
    queryKey: ["chat", conversationCommands.getChannel.name],
  });
  await cache.invalidateQueries({ queryKey: key, exact: true });
}

export function projectJoinFailure(error: unknown) {
  switch (error instanceof RequestError ? error.code : "server_unreachable") {
    case "github_account_missing":
      return "Connect your GitHub account on desktop.";
    case "github_account_expired":
    case "github_authorization_failed":
      return "Reconnect your GitHub account on desktop.";
    case "repository_write_required":
      return "You need GitHub write access to join.";
    case "server_unreachable":
      return "Couldn’t join. Can’t reach the server.";
    case "github_unreachable":
      return "Couldn’t join. GitHub is unavailable.";
    case "github_identity_unverified":
      return "Couldn’t verify your GitHub account.";
    case "github_app_missing":
      return "The workspace GitHub App isn’t configured.";
    case "github_error":
    case "github_repo_not_accessible":
    case "invalid_repository":
    case "repository_changed":
      return "Couldn’t verify access to the GitHub repository.";
    case "not_found":
    case "forbidden":
      return "This project is no longer available to join.";
    case "conflict":
      return "Repository access changed. Try joining again.";
    default:
      return "Couldn’t join this project.";
  }
}
