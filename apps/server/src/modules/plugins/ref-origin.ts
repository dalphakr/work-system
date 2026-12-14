import { projectPulls, pullActivities } from "@work-system/db/schema/projects";
import {
  pluginCommitSha,
  type pluginOpenInput,
  type pluginRefOrigin,
} from "@work-system/protocol/plugins";
import { and, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { findThread } from "../conversations/access.ts";
import { requireProject } from "../projects/access.ts";
import {
  GithubError,
  githubApp,
  installationToken,
  request,
} from "../projects/github.ts";
import { forbidden, missing } from "./releases.ts";

type Open = z.output<typeof pluginOpenInput>;
type Origin = z.output<typeof pluginRefOrigin>;

// Tickets issued before explicit origins carry a signed pullId.
export function effectiveOrigin(
  input: Pick<Open, "refOrigin"> & { pullId?: string },
): Origin | undefined {
  return (
    input.refOrigin ??
    (input.pullId ? { kind: "pull", pullId: input.pullId } : undefined)
  );
}

async function onDefaultBranch(
  ctx: CommandContext,
  project: { repository: string; defaultBranch: string },
  ref: string,
) {
  const base = `/repos/${project.repository}`;
  const token = await installationToken(
    await githubApp(ctx, project.repository),
  );
  const branch = project.defaultBranch
    .split("/")
    .map(encodeURIComponent)
    .join("/");
  try {
    const {
      object: { sha },
    } = z
      .object({ object: z.object({ sha: pluginCommitSha }) })
      .parse(await request(`${base}/git/ref/heads/${branch}`, token));
    if (sha === ref) return true;
    const comparison = z
      .object({
        status: z.string(),
        merge_base_commit: z.object({ sha: pluginCommitSha }),
      })
      .parse(
        await request(`${base}/compare/${ref}...${sha}?per_page=1`, token),
      );
    return (
      comparison.status === "ahead" && comparison.merge_base_commit.sha === ref
    );
  } catch (error) {
    if (
      error instanceof GithubError &&
      [404, 409, 422].includes(error.upstreamStatus)
    )
      return false;
    throw error;
  }
}

export async function bindRefOrigin(
  ctx: CommandContext,
  input: Open,
  deviceChecked = false,
): Promise<Origin | undefined> {
  if (
    (input.remoteFileEmbed || input.remoteFolderEmbed) &&
    ((input.remoteFileEmbed && input.remoteFolderEmbed) ||
      !input.parentViewId ||
      input.entrypoint !== "preview" ||
      input.fileSource !== "remote" ||
      input.referenceId ||
      input.attachmentId ||
      !input.filePath)
  )
    throw missing();
  if (
    input.referenceId &&
    (!input.parentViewId ||
      input.entrypoint !== "preview" ||
      input.fileSource !== "local" ||
      input.attachmentId ||
      !input.filePath)
  )
    throw missing();
  if (
    input.ref &&
    (!input.filePath || !["file", "preview"].includes(input.entrypoint))
  )
    throw forbidden();
  // The runtime checked HEAD in the connected clone. This origin grants no upstream Git reads.
  if (input.refOrigin?.kind === "local-head") {
    if (
      !deviceChecked ||
      !input.ref ||
      !input.projectId ||
      input.fileSource !== "local" ||
      input.attachmentId ||
      input.parentViewId ||
      input.threadId
    )
      throw forbidden();
    return input.refOrigin;
  }
  return bindProjectRef(ctx, input);
}
export async function bindProjectRef(
  ctx: CommandContext,
  { projectId, ref, refOrigin }: Pick<Open, "projectId" | "ref" | "refOrigin">,
): Promise<Origin | undefined> {
  if (!ref) {
    if (refOrigin) throw forbidden();
    return undefined;
  }
  if (!projectId || refOrigin?.kind === "local-head") throw forbidden();
  const project = await requireProject(ctx, projectId);
  if (
    refOrigin?.kind === "project" &&
    (await onDefaultBranch(ctx, project, ref))
  )
    return { kind: "project" };

  const recorded = ctx.db
    .select({ id: pullActivities.pullId })
    .from(pullActivities)
    .where(eq(pullActivities.headSha, ref));
  const candidates = await ctx.db
    .select({ id: projectPulls.threadId })
    .from(projectPulls)
    .where(
      and(
        eq(projectPulls.projectId, projectId),
        refOrigin?.kind === "pull"
          ? eq(projectPulls.threadId, refOrigin.pullId)
          : undefined,
        or(
          eq(projectPulls.headSha, ref),
          inArray(projectPulls.threadId, recorded),
        ),
      ),
    )
    .orderBy(projectPulls.threadId);
  // A legacy location does not distinguish two PRs that shared this SHA.
  if (!refOrigin && candidates.length !== 1) throw missing();
  for (const { id } of candidates) {
    if (await findThread(ctx, id)) return { kind: "pull", pullId: id };
  }
  throw missing();
}
