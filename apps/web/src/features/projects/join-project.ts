import {
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { CommandError } from "../../api.ts";
import type { Connection } from "./data";

/** Older servers can grant repository access on a public Join. Outside
 * Browse projects, check support on demand without caching directory rows. */
export async function joinActiveProject(
  { session, command }: Connection,
  projectId: string,
) {
  if (session.member.role === "owner") {
    const { projects } = await command(projectCommands.directory, {
      archived: false,
    });
    if (!projects.some((row) => row.id === projectId && !row.archived))
      throw new CommandError(
        "not_found",
        "This project is no longer available to join.",
        404,
      );
  }
  return command(managementCommands.join, { projectId });
}

/** Do not display upstream GitHub responses or unexpected exception text. */
export function projectJoinFailureReason(error: unknown): string | undefined {
  if (!(error instanceof CommandError)) return;
  switch (error.code) {
    case "repository_write_required":
      return "You need write access to the GitHub repository.";
    case "github_unreachable":
      return "GitHub is unavailable.";
    case "github_error":
    case "github_repo_not_accessible":
    case "invalid_repository":
    case "repository_changed":
      return "Couldn't verify access to the GitHub repository.";
    case "github_identity_unverified":
    case "github_account_expired":
    case "github_authorization_failed":
    case "github_account_missing":
      return "Couldn't verify your GitHub account.";
    case "github_app_missing":
      return "The workspace GitHub App isn't configured.";
    case "not_found":
    case "forbidden":
      return "This project is no longer available to join.";
    case "server_unreachable":
      return "Can't reach the server.";
    case "invalid_response":
      return "Couldn't read the server's response.";
  }
}
