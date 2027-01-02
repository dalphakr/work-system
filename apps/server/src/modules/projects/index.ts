import {
  githubAccounts,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { projectCommands as c } from "@work-system/protocol/projects";
import { and, eq } from "drizzle-orm";
import type { Registry } from "../../registry.ts";
import type { QueryRuntime } from "../structured-data/query.ts";
import {
  browseProjects,
  listProjects,
  projectDirectory,
  readProject,
  requireProject,
} from "./access.ts";
import type { MixedMergeBlock } from "./data-only-pulls.ts";
import { registerFiles } from "./files.ts";
import { registerGitCredential } from "./git-credential.ts";
import { registerGithub } from "./github.ts";
import { registerGithubTeams } from "./github-teams.ts";

import { registerIssues } from "./issues.ts";

import { registerMembership } from "./membership.ts";
import { registerPrivatePullDrafts } from "./private-drafts.ts";
import { registerPrivateReviews } from "./private-reviews.ts";
import { registerProjectAgents } from "./project-agents.ts";
import { registerPulls } from "./pulls.ts";
import { registerReviewDetails } from "./review-detail.ts";
import { registerSetup } from "./setup.ts";
export function register(
  registry: Registry,
  activeRuntime?: () => QueryRuntime | undefined,
  sqlAvailable?: () => Promise<boolean>,
  mixedMergeBlock?: MixedMergeBlock,
) {
  registerReviewDetails(registry);
  registerSetup(registry);
  registerPulls(registry, activeRuntime, sqlAvailable, mixedMergeBlock);
  registerPrivatePullDrafts(registry);
  registerPrivateReviews(registry);
  registerMembership(registry);
  registerProjectAgents(registry);
  registerIssues(registry, activeRuntime, sqlAvailable, mixedMergeBlock);
  registerGithub(registry);
  registerGitCredential(registry);
  registerGithubTeams(registry);
  registerFiles(registry);
  registry.onVisibility(
    "project",
    async (db, actor, id) => !!(await readProject(db, actor, id)),
  );
  registry.register(c.list, async (_, ctx) => ({
    projects: await listProjects(ctx, false, true),
  }));
  registry.register(c.directory, async ({ archived }, ctx) => ({
    projects: await projectDirectory(ctx, archived),
  }));
  registry.register(c.browse, async ({ archived }, ctx) => ({
    projects: await browseProjects(ctx, archived),
  }));
  registry.register(c.get, async ({ projectId }, ctx) => {
    const project = await requireProject(ctx, projectId);
    const members = await ctx.db
      .select({
        userId: projectMembers.userId,
        role: projectMembers.role,
        githubLogin: githubAccounts.login,
        access: repositoryGrants.state,
      })
      .from(projectMembers)
      .leftJoin(
        githubAccounts,
        and(
          eq(githubAccounts.memberId, projectMembers.userId),
          eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
        ),
      )
      .leftJoin(
        repositoryGrants,
        and(
          eq(repositoryGrants.projectId, projectId),
          eq(repositoryGrants.memberId, projectMembers.userId),
        ),
      )
      .where(eq(projectMembers.projectId, projectId));
    const [pending] =
      project.access === "pending"
        ? await ctx.db
            .select({ url: repositoryGrants.invitationUrl })
            .from(repositoryGrants)
            .where(
              and(
                eq(repositoryGrants.projectId, project.id),
                eq(repositoryGrants.memberId, ctx.actor.memberId),
                eq(repositoryGrants.state, "pending"),
              ),
            )
        : [];
    return {
      ...project,
      ...(pending?.url && { invitationUrl: pending.url }),
      members: members.map((m) => ({
        ...m,
        access: m.access ?? ("unlinked" as const),
      })),
    };
  });
}
