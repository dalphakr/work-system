import { type CommandContext, CommandError } from "../../registry.ts";
import { requireProject } from "../projects/access.ts";
import { readDefaultHead } from "../projects/default-files.ts";
import { readProjectFileAtCommit } from "../projects/files.ts";
import {
  GithubError,
  githubApp,
  installationToken,
} from "../projects/github.ts";

// The compiler calls this only for a shared reference in the selected block.
// Capture the source commit on first use and keep all nested reads on it.
export function projectQueryFiles(
  ctx: CommandContext,
  projectId: string,
  ref?: string,
  parent?: { path: string; body: string },
) {
  let commit = ref;
  let checked = false;
  return async (path: string) => {
    try {
      if (!commit) {
        const project = await requireProject(ctx, projectId);
        const token = await installationToken(
          await githubApp(ctx, project.repository),
        );
        commit =
          (await readDefaultHead(
            project.repository,
            project.defaultBranch,
            token,
          )) ?? undefined;
        if (!commit) return undefined;
      }
      if (parent && !checked) {
        const doc = await readProjectFileAtCommit(
          ctx,
          { projectId, path: parent.path, commitSha: commit },
          true,
        );
        if (doc.encoding !== "utf8" || doc.content !== parent.body)
          throw new CommandError("conflict", "The document has changed.", 409);
        checked = true;
      }
      const file = await readProjectFileAtCommit(
        ctx,
        { projectId, path, commitSha: commit },
        true,
      );
      return file.encoding === "utf8" ? file.content : undefined;
    } catch (error) {
      if (
        (error instanceof CommandError &&
          (error.code === "not_found" || error.status === 403)) ||
        (error instanceof GithubError && error.upstreamStatus === 404)
      )
        return undefined;
      throw error;
    }
  };
}
