import { lockTarget } from "@work-system/db";
import { members as workspaceMembers } from "@work-system/db/schema/account";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  githubChallenges,
  projectAccessJobs,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import {
  managementCommands as c,
  githubCommands,
  grantCommands,
  suggestProjectIdentifier,
} from "@work-system/protocol/projects";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { lockPromotion } from "../account/ownership.ts";
import { ensureDefaultChannel } from "../conversations/channels.ts";
import { cloudAgentActor } from "../conversations/cloud-agent-access.ts";
import { deleteRevokedProjectNotifications } from "../conversations/revoked-notifications.ts";
import {
  projectForJoin,
  readProject,
  requireGithubRepository,
  requireProject,
} from "./access.ts";
import { readDefaultHead } from "./default-files.ts";
import {
  acceptRepositoryInvitation,
  accountWhere,
  appJwt,
  GithubError,
  githubApp,
  installationToken,
  memberToken,
  request,
} from "./github.ts";

const forbidden = () =>
  new CommandError("forbidden", "You cannot manage this project.", 403);
const success = { ok: true } as const;

import {
  accessSources,
  currentGithubLogin,
  installationIncludesRepository,
  pendingInvitation,
  repositoryInvitationUrl,
  unverifiedGithubAccount,
  verifyRepositoryWrite,
} from "./repository-access.ts";

type Project = typeof projects.$inferSelect;
async function lockProjectRow(ctx: CommandContext, id: string) {
  await ctx.db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(eq(projects.workspaceId, ctx.actor.workspaceId), eq(projects.id, id)),
    )
    .for("no key update");
}
async function locked(ctx: CommandContext, id: string) {
  await lockProjectRow(ctx, id);
  return requireProject(ctx, id);
}

// Check GitHub without holding locks across a network request. Disconnect
// locks the account before projects, so pin that identity in the same order.
async function verifyOwnerJoin(
  ctx: CommandContext,
  project: Awaited<ReturnType<typeof projectForJoin>>,
) {
  requireGithubRepository(project);
  const user = await verifyRepositoryWrite(project, await memberToken(ctx));
  const [account] = await ctx.db
    .select({ id: githubAccounts.githubId, login: githubAccounts.login })
    .from(githubAccounts)
    .where(accountWhere(ctx))
    .for("share");
  if (account?.id !== String(user.id)) throw unverifiedGithubAccount();
  return {
    login: user.login,
    linkedLogin: account.login,
    project,
  };
}

async function requireCurrentJoinRole(ctx: CommandContext) {
  const [member] = await ctx.db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, ctx.actor.workspaceId),
        eq(workspaceMembers.id, ctx.actor.memberId),
        eq(workspaceMembers.active, true),
      ),
    )
    .for("share");
  if (!member || (member.role === "owner") !== (ctx.actor.role === "owner"))
    throw forbidden();
}

// P-045 applies only to a legacy public project with no active participants.
// The joining account and project are locked, and no membership was added yet.
async function releaseInactiveOwner(ctx: CommandContext, projectId: string) {
  const former = await ctx.db
    .update(projectMembers)
    .set({ role: "member" })
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.role, "owner"),
        sql`exists (select 1 from ${workspaceMembers} m
          where m.id = ${projectMembers.userId} and m.workspace_id = ${ctx.actor.workspaceId}
            and not m.active)`,
        sql`not exists (select 1 from ${projectMembers} pm
          join ${workspaceMembers} m on m.id = pm.user_id
          where pm.project_id = ${projectId} and m.workspace_id = ${ctx.actor.workspaceId}
            and m.active)`,
      ),
    )
    .returning({ id: projectMembers.userId });
  return former.length > 0;
}

// Record an observed permission without taking ownership of it. Preserve the
// provenance of any existing Work System grant for later leave/revoke.
async function recordOwnerAccess(
  ctx: CommandContext,
  project: Awaited<ReturnType<typeof projectForJoin>>,
  verified: Awaited<ReturnType<typeof verifyOwnerJoin>>,
) {
  const { login, linkedLogin, project: prior } = verified;
  requireGithubRepository(project);
  if (
    project.repositoryId !== prior.repositoryId ||
    project.repository !== prior.repository
  )
    throw new CommandError(
      "invalid_repository",
      "Repository identity changed.",
      409,
    );
  const [record] = await ctx.db
    .select()
    .from(repositoryGrants)
    .where(
      and(
        eq(repositoryGrants.projectId, project.id),
        eq(repositoryGrants.memberId, ctx.actor.memberId),
      ),
    )
    .for("update");
  if (
    prior.visibility !== project.visibility ||
    prior.access !== (record?.state ?? null) ||
    record?.state === "revoke"
  )
    throw new CommandError(
      "conflict",
      "Repository access changed. Try joining again.",
      409,
    );
  if (
    record?.managed &&
    ![login, linkedLogin].some(
      (name) => name.toLowerCase() === record.login.toLowerCase(),
    )
  )
    throw unverifiedGithubAccount();
  const observed = {
    login,
    state: "granted" as const,
    invitation: null,
    invitationUrl: null,
    remainingAccess: null,
  };
  await ctx.db
    .insert(repositoryGrants)
    .values({
      projectId: project.id,
      memberId: ctx.actor.memberId,
      ...observed,
    })
    .onConflictDoUpdate({
      target: [repositoryGrants.projectId, repositoryGrants.memberId],
      set: observed,
    });
}
function requirePublicForCloudAgent(ctx: CommandContext, project: Project) {
  if (ctx.onBehalfOfCloudAgent && project.visibility !== "public")
    throw new CommandError(
      "conflict",
      "This project is no longer public.",
      409,
    );
}

// The approving member's management rights and the requesting Agent's
// invitation are independent. Check both under the project lock. Only the
// original public archive request is available without an invitation.
async function requireAgentArchive(
  ctx: CommandContext,
  project: Project,
  archived: boolean,
) {
  const agent = ctx.onBehalfOfCloudAgent;
  if (!agent) return;
  if (!archived || project.archived) throw forbidden();
  const [connection] = await ctx.db
    .select()
    .from(cloudAgents)
    .where(
      and(
        eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
        eq(cloudAgents.id, agent.id),
      ),
    );
  const actor = connection && (await cloudAgentActor(ctx, connection));
  if (!actor) throw forbidden();
  const current = await readProject(ctx.db, actor, project.id);
  if (current?.agentRole === "admin") return;
  requirePublicForCloudAgent(ctx, project);
  if (!current || current.agentRole) throw forbidden();
}

async function accounts(ctx: CommandContext, match?: SQL) {
  return ctx.db
    .select({
      memberId: githubAccounts.memberId,
      login: githubAccounts.login,
      githubId: githubAccounts.githubId,
      workspaceRole: workspaceMembers.role,
    })
    .from(githubAccounts)
    .innerJoin(
      workspaceMembers,
      eq(workspaceMembers.id, githubAccounts.memberId),
    )
    .where(
      and(
        eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
        eq(workspaceMembers.workspaceId, ctx.actor.workspaceId),
        eq(workspaceMembers.active, true),
        match,
      ),
    );
}
async function removeChannels(
  ctx: CommandContext,
  projectId: string,
  userId: string,
) {
  await ctx.db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.userId, userId),
        inArray(
          channelMembers.channelId,
          ctx.db
            .select({ id: channels.id })
            .from(channels)
            .where(eq(channels.projectId, projectId)),
        ),
      ),
    );
}
function repositoryAccessChanged(ctx: CommandContext, projectId: string) {
  return ctx.emit(
    "projects.repositoryAccessChanged",
    { projectId },
    { type: "project", id: projectId },
  );
}

export async function syncAccess(
  ctx: CommandContext,
  project: Project,
  token: string | undefined,
  clear = false,
  target?: string | { githubMemberId: string },
) {
  const fromWebhook = typeof target === "object";
  const linked = await accounts(
    ctx,
    fromWebhook
      ? eq(githubAccounts.githubId, target.githubMemberId)
      : target
        ? eq(githubAccounts.memberId, target)
        : undefined,
  );
  const onlyMember = fromWebhook ? linked[0]?.memberId : target;
  if (fromWebhook && !onlyMember) return;
  const participants = await ctx.db
    .select({ id: projectMembers.userId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, project.id),
        onlyMember ? eq(projectMembers.userId, onlyMember) : undefined,
      ),
    );
  // A connect, webhook or retry must not manufacture the permission that
  // the owner will need at Join. Leave existing public grants alone as well.
  const owner = linked.find((a) => a.workspaceRole === "owner");
  const skipOwner =
    !clear &&
    project.visibility === "public" &&
    owner &&
    !participants.some((m) => m.id === owner.memberId)
      ? owner.memberId
      : undefined;
  const wanted = clear
    ? []
    : linked.filter(
        (a) =>
          (project.visibility === "public" && a.memberId !== skipOwner) ||
          participants.some((m) => m.id === a.memberId),
      );
  // Deliveries do not confer project membership or create a grant for an ineligible account.
  if (fromWebhook && !wanted.length) return;
  const scope = and(
    eq(repositoryGrants.projectId, project.id),
    onlyMember ? eq(repositoryGrants.memberId, onlyMember) : undefined,
    skipOwner
      ? sql`(${repositoryGrants.memberId} <> ${skipOwner} or ${repositoryGrants.state} = 'revoke')`
      : undefined,
  );
  const existing = await ctx.db
    .select()
    .from(repositoryGrants)
    .where(scope)
    .for("update");
  const key = (memberId: string) =>
    and(
      eq(repositoryGrants.projectId, project.id),
      eq(repositoryGrants.memberId, memberId),
    );
  if (!wanted.length && !existing.length) return;
  const base = `/repos/${project.repository}`;
  token ??= await installationToken(await githubApp(ctx, project.repository));
  const included =
    wanted.length > 0 && (await installationIncludesRepository(project, token));
  if (fromWebhook && !included) return;
  for (const account of wanted) {
    const record = existing.find((r) => r.memberId === account.memberId);
    if (!included) {
      // An installation losing the repository does not revoke a member's verified grant.
      if (!record)
        await ctx.db
          .insert(repositoryGrants)
          .values({
            projectId: project.id,
            memberId: account.memberId,
            login: account.login,
            state: "failed",
          })
          .onConflictDoNothing();
      continue;
    }
    let login: string | undefined;
    let previous = record?.previous ?? null,
      verifiedPrior = record?.verifiedPrior ?? false,
      inherited = record?.inherited ?? null,
      managed = record?.managed ?? false,
      invitation = record?.invitation ?? null;
    let invitationUrl = record?.invitationUrl ?? null;
    try {
      login = await currentGithubLogin(account.githubId, token);
      const path = `${base}/collaborators/${encodeURIComponent(login)}`;
      const { permission, user } = z
        .object({
          permission: z.string(),
          user: z.object({ id: z.number().int().positive() }).nullish(),
        })
        .parse(
          await request(`${path}/permission`, token).catch((error) => {
            if (error instanceof GithubError && error.upstreamStatus === 404)
              return { permission: "none" };
            throw error;
          }),
        );
      if (user && String(user.id) !== account.githubId)
        throw unverifiedGithubAccount();
      if (!["admin", "maintain", "write"].includes(permission) && !invitation) {
        if (!managed) {
          const sources =
            permission === "none"
              ? { direct: null, organization: false }
              : await accessSources(project.repository, login, token);
          previous = sources.direct;
          inherited = sources.organization;
          verifiedPrior = true;
          const pending = await pendingInvitation(
            project.repository,
            login,
            token,
          );
          if (pending) {
            invitation = pending.id;
            invitationUrl = repositoryInvitationUrl(
              project.repository,
              pending.html_url,
            );
          }
        }
        if (!invitation) {
          // The account may have been renamed while invitations and permission sources were read.
          if (
            (
              await currentGithubLogin(account.githubId, token)
            ).toLowerCase() !== login.toLowerCase()
          )
            throw unverifiedGithubAccount();
          const response = await request(path, token, "PUT", {
            permission: "push",
          });
          managed = true;
          if (response !== null) {
            const issued = z
              .object({
                id: z.number().int().positive(),
                html_url: z.string().nullish(),
              })
              .parse(response);
            invitation = issued.id;
            invitationUrl = repositoryInvitationUrl(
              project.repository,
              issued.html_url,
            );
            try {
              await acceptRepositoryInvitation(ctx, account, issued.id);
              invitation = null;
            } catch (error) {
              // Keep the invitation when GitHub or the recipient's credential is unavailable.
              if (!(error instanceof CommandError)) throw error;
            }
          }
        }
      } else if (["admin", "maintain", "write"].includes(permission))
        invitation = null;
      const values = {
        projectId: project.id,
        memberId: account.memberId,
        login,
        managed,
        verifiedPrior,
        inherited,
        previous,
        invitation,
        invitationUrl: invitation ? invitationUrl : null,
        remainingAccess: null,
        state: invitation ? ("pending" as const) : ("granted" as const),
      };
      await ctx.db
        .insert(repositoryGrants)
        .values(values)
        .onConflictDoUpdate({
          target: [repositoryGrants.projectId, repositoryGrants.memberId],
          set: values,
        });
    } catch (error) {
      // A failed identity read says nothing about repository access. Bulk reconciliation
      // can still check other accounts; a targeted retry must report the failure.
      if (
        !target &&
        error instanceof CommandError &&
        error.code === "github_identity_unverified"
      )
        continue;
      if (!(error instanceof GithubError) || !login) throw error;
      if (
        record &&
        [401, 403, 404].includes(error.upstreamStatus) &&
        !(await installationIncludesRepository(project, token))
      )
        continue;
      const values = {
        projectId: project.id,
        memberId: account.memberId,
        login,
        managed,
        verifiedPrior,
        inherited,
        previous,
        invitation,
        invitationUrl: invitation ? invitationUrl : null,
        remainingAccess: null,
        state: "failed" as const,
      };
      await ctx.db
        .insert(repositoryGrants)
        .values(values)
        .onConflictDoUpdate({
          target: [repositoryGrants.projectId, repositoryGrants.memberId],
          set: values,
        });
    }
  }
  for (const record of existing.filter(
    (r) => !wanted.some((a) => a.memberId === r.memberId),
  )) {
    try {
      if (record.state === "retained" && !clear) continue;
      const path = `${base}/collaborators/${encodeURIComponent(record.login)}`;
      let inherited: boolean | null = record.inherited;
      let remainingDirect: string | null = null;
      if (record.managed && record.invitation) {
        try {
          await request(
            `${base}/invitations/${record.invitation}`,
            token,
            "DELETE",
          );
          await ctx.db.delete(repositoryGrants).where(key(record.memberId));
          continue;
        } catch (error) {
          if (!(error instanceof GithubError && error.upstreamStatus === 404))
            throw error;
        }
      }
      if (record.managed) {
        const sources = await accessSources(
          project.repository,
          record.login,
          token,
        );
        inherited = sources.organization;
        remainingDirect = sources.direct;
        if (sources.direct === "push") {
          if (record.previous && !record.verifiedPrior)
            throw new GithubError(
              409,
              "The original direct role could not be verified.",
            );
          if (record.previous)
            await request(path, token, "PUT", { permission: record.previous });
          else await request(path, token, "DELETE");
          remainingDirect = record.previous;
        }
      } else {
        try {
          const sources = await accessSources(
            project.repository,
            record.login,
            token,
          );
          inherited = sources.organization;
          remainingDirect = sources.direct;
        } catch {
          inherited = null;
        }
      }
      // 03 PJ-10.2: record what access is left, from GitHub's permission sources.
      const remainingAccess = inherited
        ? ("organization" as const)
        : remainingDirect
          ? ("previous" as const)
          : inherited === null
            ? null
            : ("none" as const);
      if (remainingDirect || inherited || inherited === null)
        await ctx.db
          .update(repositoryGrants)
          .set({
            state: "retained",
            managed: false,
            previous: remainingDirect,
            remainingAccess,
            invitation: null,
            invitationUrl: null,
            inherited,
          })
          .where(key(record.memberId));
      else await ctx.db.delete(repositoryGrants).where(key(record.memberId));
    } catch (error) {
      if (clear && !onlyMember) throw error;
      await ctx.db
        .update(repositoryGrants)
        .set({ state: "revoke" })
        .where(key(record.memberId));
      await ctx.db
        .insert(projectAccessJobs)
        .values({ projectId: project.id, memberId: record.memberId })
        .onConflictDoUpdate({
          target: [projectAccessJobs.projectId, projectAccessJobs.memberId],
          set: { nextAttempt: new Date(Date.now() + 600000) },
        });
    }
  }
  const before = new Map(existing.map((row) => [row.memberId, row.state]));
  const after = await ctx.db
    .select({
      memberId: repositoryGrants.memberId,
      state: repositoryGrants.state,
    })
    .from(repositoryGrants)
    .where(scope);
  if (
    after.length !== before.size ||
    after.some((row) => row.state !== before.get(row.memberId))
  )
    await repositoryAccessChanged(ctx, project.id);
}
async function createStep<T>(code: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof CommandError &&
      [
        "github_account_missing",
        "github_account_expired",
        "github_authorization_failed",
        "project_conflict",
        "forbidden",
      ].includes(error.code)
    )
      throw error;
    throw new CommandError(
      code,
      error instanceof CommandError
        ? error.message
        : "The project could not be created at this step.",
      error instanceof CommandError ? error.status : 500,
    );
  }
}
const repo = z.object({
  id: z.number().int(),
  full_name: z.string(),
  default_branch: z.string(),
  permissions: z.object({ admin: z.boolean() }).optional(),
});
export function registerMembership(registry: Registry) {
  registry.onMemberStatusChanged(async (ctx, memberId) => {
    // Lock every affected project in id order before the first ownership
    // event. Locking one project after another's event inverts the
    // project-then-workspace order used by the poller and issue.create.
    const affected = await ctx.db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.workspaceId, ctx.actor.workspaceId),
          sql`(
      ${projects.visibility}='public' or exists(select 1 from ${projectMembers} m where m.project_id=${projects.id} and m.user_id=${memberId}) or exists(select 1 from ${repositoryGrants} g where g.project_id=${projects.id} and g.member_id=${memberId})
    )`,
        ),
      )
      .orderBy(projects.id)
      .for("no key update");
    for (const { id } of affected) {
      await ctx.db
        .insert(projectAccessJobs)
        .values({ projectId: id, memberId })
        .onConflictDoUpdate({
          target: [projectAccessJobs.projectId, projectAccessJobs.memberId],
          set: { nextAttempt: new Date() },
        });
    }
  });
  const ownGrant = (ctx: CommandContext, projectId: string) =>
    and(
      eq(repositoryGrants.projectId, projectId),
      eq(repositoryGrants.memberId, ctx.actor.memberId),
    );
  registry.register(grantCommands.repository, async ({ projectId }, ctx) => {
    const project = await requireProject(ctx, projectId);
    try {
      const token = await installationToken(
        await githubApp(ctx, project.repository),
      );
      return {
        accessible: await installationIncludesRepository(project, token),
      };
    } catch (error) {
      if (
        error instanceof GithubError &&
        [401, 403, 404].includes(error.upstreamStatus)
      )
        return { accessible: false };
      throw error;
    }
  });
  registry.register(grantCommands.retry, async ({ projectId, userId }, ctx) => {
    const project = await locked(ctx, projectId);
    if (
      project.archived ||
      !project.role ||
      (userId !== ctx.actor.memberId && project.role === "member")
    )
      throw forbidden();
    const [member] = await ctx.db
      .select({ id: projectMembers.userId })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, userId),
        ),
      );
    if (!member)
      throw new CommandError("not_found", "Project member not found.", 404);
    await syncAccess(
      ctx,
      project,
      await installationToken(await githubApp(ctx, project.repository)),
      false,
      userId,
    );
    return success;
  });
  registry.register(grantCommands.list, async ({ projectId }, ctx) => {
    const project = await requireProject(ctx, projectId);
    if (!project.role || project.role === "member") throw forbidden();
    const rows = await ctx.db
      .select()
      .from(repositoryGrants)
      .where(eq(repositoryGrants.projectId, projectId));
    const grants = [];
    let token: string | undefined;
    for (const row of rows) {
      // 03 PJ-10.2: the access recorded at revocation, read again while GitHub is reachable.
      let inherited =
        row.remainingAccess === "organization" ? true : row.inherited;
      let directPermission =
        row.remainingAccess === "previous" ? row.previous : null;
      if (!project.archived) {
        try {
          token ??= await installationToken(
            await githubApp(ctx, project.repository),
          );
          const sources = await accessSources(
            project.repository,
            row.login,
            token,
          );
          inherited = sources.organization;
          directPermission = sources.direct;
        } catch {
          // Keep the recorded access when GitHub can't confirm it now.
        }
      }
      grants.push({
        memberId: row.memberId,
        login: row.login,
        directPermission:
          directPermission === "push"
            ? "write"
            : directPermission === "pull"
              ? "read"
              : directPermission,
        state: row.state,
        ...(row.state === "pending" &&
          row.invitationUrl && { invitationUrl: row.invitationUrl }),
        managed: row.managed,
        inherited,
      });
    }
    return { grants };
  });
  registry.register(grantCommands.get, async ({ projectId }, ctx) => {
    await requireProject(ctx, projectId);
    const [record] = await ctx.db
      .select()
      .from(repositoryGrants)
      .where(ownGrant(ctx, projectId));
    return {
      state: record?.state ?? ("unlinked" as const),
      invitation: record?.invitation ?? null,
      ...(record?.state === "pending" &&
        record.invitationUrl && { invitationUrl: record.invitationUrl }),
    };
  });
  registry.register(grantCommands.accept, async ({ projectId }, ctx) => {
    const project = await requireProject(ctx, projectId);
    if (project.archived)
      throw new CommandError(
        "project_archived",
        "This project is archived.",
        409,
      );
    const where = ownGrant(ctx, projectId);
    const [record] = await ctx.db
      .select()
      .from(repositoryGrants)
      .where(where)
      .for("update");
    if (record?.state === "granted") return success;
    if (!record?.invitation || record.state !== "pending")
      throw new CommandError(
        "no_invitation",
        "No pending GitHub invitation.",
        409,
      );
    await request(
      `/user/repository_invitations/${record.invitation}`,
      await memberToken(ctx),
      "PATCH",
    );
    await ctx.db
      .update(repositoryGrants)
      .set({ state: "granted", invitation: null, invitationUrl: null })
      .where(where);
    await repositoryAccessChanged(ctx, projectId);
    return success;
  });
  registry.register(githubCommands.disconnect, async (_, ctx) => {
    const { memberId, workspaceId } = ctx.actor;
    const ownChallenges = and(
      eq(githubChallenges.workspaceId, workspaceId),
      eq(githubChallenges.memberId, memberId),
    );
    // projects.github.connect takes its challenge before the account row.
    await ctx.db
      .select({ state: githubChallenges.state })
      .from(githubChallenges)
      .where(ownChallenges)
      .for("update");
    const account = await ctx.db
      .select()
      .from(githubAccounts)
      .where(
        and(
          eq(githubAccounts.workspaceId, workspaceId),
          eq(githubAccounts.memberId, memberId),
        ),
      )
      .for("update");
    if (!account.length) return success;
    // Take every lock before the first event: syncAccess emits per project,
    // and locking the next project or grant after an event inverts the
    // lock-then-emit order of the poller, issue.create and grant accept.
    const owned = await ctx.db
      .select({ project: projects })
      .from(repositoryGrants)
      .innerJoin(projects, eq(repositoryGrants.projectId, projects.id))
      .where(
        and(
          eq(repositoryGrants.memberId, memberId),
          eq(projects.workspaceId, workspaceId),
        ),
      )
      .orderBy(projects.id)
      .for("no key update", { of: lockTarget(projects) });
    if (owned.length) {
      await ctx.db
        .select({ projectId: repositoryGrants.projectId })
        .from(repositoryGrants)
        .where(
          and(
            eq(repositoryGrants.memberId, memberId),
            inArray(
              repositoryGrants.projectId,
              owned.map(({ project }) => project.id),
            ),
          ),
        )
        .orderBy(repositoryGrants.projectId)
        .for("update");
      for (const { project } of owned)
        await syncAccess(
          ctx,
          project,
          await installationToken(await githubApp(ctx, project.repository)),
          true,
          memberId,
        );
    }
    await ctx.db.delete(githubChallenges).where(ownChallenges);
    await ctx.db
      .delete(githubAccounts)
      .where(
        and(
          eq(githubAccounts.workspaceId, workspaceId),
          eq(githubAccounts.memberId, memberId),
        ),
      );
    await ctx.emit(
      "projects.github.disconnected",
      {},
      { type: "member", id: memberId },
    );
    await ctx.emit("member.updated", { memberId }, { type: "workspace" });
    return success;
  });
  registry.register(c.accounts, async (_, ctx) => ({
    memberIds: (await accounts(ctx)).map((a) => a.memberId),
  }));
  registry.register(
    c.identifier,
    async ({ name, repository, candidate }, ctx) => {
      const rows = await ctx.db
        .select({ id: projects.identifier })
        .from(projects)
        .where(eq(projects.workspaceId, ctx.actor.workspaceId));
      const taken = rows.map((r) => r.id);
      return {
        suggestion: suggestProjectIdentifier(name, repository, taken),
        taken: !!candidate && taken.includes(candidate),
      };
    },
  );
  registry.register(c.create, async (input, ctx) => {
    const app = await githubApp(ctx, input.repository),
      userToken = await memberToken(ctx);
    const [owner, name] = input.repository.split("/");
    if (owner?.toLowerCase() !== app.organization.toLowerCase() || !name)
      throw new CommandError(
        "invalid_repository",
        "Select a repository in the installed organization.",
      );
    const [taken] = await ctx.db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.workspaceId, ctx.actor.workspaceId),
          eq(projects.identifier, input.identifier),
        ),
      );
    if (taken)
      throw new CommandError(
        "project_conflict",
        "This identifier is already in use.",
        409,
      );
    const ids = [...new Set([ctx.actor.memberId, ...input.memberIds])];
    const linked = await accounts(ctx);
    if (ids.some((id) => !linked.some((a) => a.memberId === id)))
      throw new CommandError(
        "invalid_project_member",
        "Invite workspace members with linked GitHub accounts.",
      );
    const token = await installationToken(app);
    const remote = await createStep(
      input.createRepository ? "create-repository" : "save-default-branch",
      async () => {
        if (!input.createRepository)
          return repo.parse(
            await request(`/repos/${input.repository}`, userToken),
          );
        // 03 PJ-03 / GH-02: Personal account installations create repos via /user/repos.
        const installation = await request(
          `/app/installations/${app.installationId}`,
          await appJwt(app),
        )
          .then((data) =>
            z.object({ account: z.object({ type: z.string() }) }).parse(data),
          )
          .catch(() => null);
        const createPath =
          installation?.account.type === "User"
            ? "/user/repos"
            : `/orgs/${owner}/repos`;
        return repo.parse(
          await request(createPath, userToken, "POST", {
            name,
            private: true,
            auto_init: true,
          }),
        );
      },
    );
    if (!input.createRepository && !remote.permissions?.admin)
      throw forbidden();
    const installed = await createStep("save-default-branch", async () =>
      repo.parse(await request(`/repos/${input.repository}`, token)),
    );
    if (remote.id !== installed.id)
      throw new CommandError(
        "invalid_repository",
        "Repository identity changed.",
        409,
      );
    const filesCommitSha = await createStep("save-default-branch", () =>
      readDefaultHead(installed.full_name, installed.default_branch, token),
    );
    // A deactivation can finish during GitHub setup. Serialize the first
    // ownership row with the status check before making the project visible.
    const [creator] = await ctx.db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, ctx.actor.workspaceId),
          eq(workspaceMembers.id, ctx.actor.memberId),
          eq(workspaceMembers.active, true),
        ),
      )
      .for("share");
    if (!creator) throw forbidden();
    const [project] = await ctx.db
      .insert(projects)
      .values({
        id: crypto.randomUUID(),
        workspaceId: ctx.actor.workspaceId,
        identifier: input.identifier,
        name: input.name ?? name,
        repository: installed.full_name,
        repositoryId: String(installed.id),
        visibility:
          input.visibility ?? (input.createRepository ? "public" : "private"),
        defaultBranch: installed.default_branch,
        filesCommitSha,
      })
      .onConflictDoNothing()
      .returning();
    if (!project) {
      const [used] = await ctx.db
        .select({ id: projects.id })
        .from(projects)
        .where(
          and(
            eq(projects.workspaceId, ctx.actor.workspaceId),
            eq(projects.repositoryId, String(installed.id)),
          ),
        );
      throw new CommandError(
        "project_conflict",
        used
          ? "This repository is already connected."
          : "This identifier is already in use.",
        409,
      );
    }
    await createStep("add-members", async () =>
      ctx.db.insert(projectMembers).values(
        ids.map((userId) => ({
          projectId: project.id,
          userId,
          role:
            userId === ctx.actor.memberId
              ? ("owner" as const)
              : ("member" as const),
        })),
      ),
    );
    const channel = await createStep("create-channel", () =>
      ensureDefaultChannel(ctx, project.id, [ctx.actor.memberId]),
    );
    // 03 PJ-06: once steps 1-3 succeed, step 4 access failures must not roll back project creation.
    try {
      await syncAccess(ctx, project, token);
    } catch {
      for (const memberId of ids) {
        await ctx.db
          .insert(projectAccessJobs)
          .values({ projectId: project.id, memberId })
          .onConflictDoUpdate({
            target: [projectAccessJobs.projectId, projectAccessJobs.memberId],
            set: { nextAttempt: new Date() },
          });
      }
    }
    await ctx.emit(
      "projects.created",
      { projectId: project.id },
      { type: "project", id: project.id },
    );
    return { ...project, role: "owner" as const, channelId: channel.id };
  });
  registry.register(c.join, async ({ projectId }, ctx) => {
    let verified: Awaited<ReturnType<typeof verifyOwnerJoin>> | undefined;
    if (ctx.actor.role === "owner") {
      const candidate = await projectForJoin(ctx, projectId);
      if (candidate.archived) throw forbidden();
      if (candidate.role) return requireProject(ctx, projectId);
      verified = await verifyOwnerJoin(ctx, candidate);
    } else {
      await lockPromotion(ctx.db, ctx.actor.memberId);
    }
    await requireCurrentJoinRole(ctx);
    await lockProjectRow(ctx, projectId);
    const p = await projectForJoin(ctx, projectId);
    if (p.archived) throw forbidden();
    if (!p.role) {
      if (verified) {
        await recordOwnerAccess(ctx, p, verified);
      } else {
        await memberToken(ctx);
      }
      const repair =
        p.visibility === "public" &&
        (await releaseInactiveOwner(ctx, projectId));
      await ctx.db.insert(projectMembers).values({
        projectId,
        userId: ctx.actor.memberId,
        role: repair ? "owner" : "member",
      });
      if (verified) {
        if (p.access !== "granted")
          await repositoryAccessChanged(ctx, projectId);
      } else {
        await syncAccess(
          ctx,
          p,
          await installationToken(await githubApp(ctx, p.repository)),
        );
      }
      if (repair)
        await ctx.emit(
          "projects.ownerChanged",
          { projectId, ownerId: ctx.actor.memberId },
          { type: "project", id: projectId },
        );
      await ctx.emit(
        "projects.memberAdded",
        { projectId },
        { type: "project", id: projectId },
      );
      if (verified) {
        // The event now holds the workspace row also used for ownership
        // transfers. Roll back the grant, membership and events if one won.
        await requireCurrentJoinRole(ctx);
      }
    }
    return requireProject(ctx, projectId);
  });
  async function change(
    ctx: CommandContext,
    projectId: string,
    userId: string,
    role: "member" | "admin" | null,
    self = false,
  ) {
    const p = await locked(ctx, projectId);
    if (!p.role || p.archived || (!self && p.role === "member"))
      throw forbidden();
    const where = and(
      eq(projectMembers.projectId, projectId),
      eq(projectMembers.userId, userId),
    );
    const [old] = await ctx.db.select().from(projectMembers).where(where);
    if (
      old?.role === "owner" ||
      (!self &&
        p.role !== "owner" &&
        (old?.role === "admin" || role === "admin"))
    )
      throw forbidden();
    if (role) {
      if (!(await accounts(ctx)).some((a) => a.memberId === userId))
        throw new CommandError(
          "github_account_missing",
          "This member must connect GitHub.",
        );
      await ctx.db
        .insert(projectMembers)
        .values({ projectId, userId, role })
        .onConflictDoUpdate({
          target: [projectMembers.projectId, projectMembers.userId],
          set: { role },
        });
    } else {
      await ctx.db.delete(projectMembers).where(where);
      await removeChannels(ctx, projectId, userId);
      if (p.visibility === "private")
        await deleteRevokedProjectNotifications(ctx, projectId, userId);
    }
    await syncAccess(
      ctx,
      p,
      await installationToken(await githubApp(ctx, p.repository)),
    );
    await ctx.emit(
      "projects.memberUpdated",
      { projectId },
      { type: "project", id: projectId },
    );
    await ctx.emit(
      "projects.membershipChanged",
      {},
      { type: "member", id: userId },
    );
    return success;
  }
  registry.register(c.addMembers, async ({ projectId, memberIds }, ctx) => {
    const p = await locked(ctx, projectId);
    if (!p.role || p.role === "member" || p.archived) throw forbidden();
    const ids = [...new Set(memberIds)],
      eligible = new Set((await accounts(ctx)).map((a) => a.memberId));
    if (ids.some((id) => !eligible.has(id)))
      throw new CommandError(
        "invalid_project_member",
        "Invite active members with a connected GitHub account.",
      );
    const added = await ctx.db
      .insert(projectMembers)
      .values(
        ids.map((userId) => ({ projectId, userId, role: "member" as const })),
      )
      .onConflictDoNothing()
      .returning({ id: projectMembers.userId });
    if (added.length) {
      await syncAccess(
        ctx,
        p,
        await installationToken(await githubApp(ctx, p.repository)),
      );
      await ctx.emit(
        "projects.memberUpdated",
        { projectId },
        { type: "project", id: projectId },
      );
      for (const m of added)
        await ctx.emit(
          "projects.membershipChanged",
          {},
          { type: "member", id: m.id },
        );
    }
    return success;
  });
  registry.register(c.changeMember, ({ projectId, userId, role }, ctx) =>
    change(ctx, projectId, userId, role),
  );
  registry.register(c.leave, ({ projectId }, ctx) =>
    change(ctx, projectId, ctx.actor.memberId, null, true),
  );
  registry.register(c.update, async ({ projectId, ...values }, ctx) => {
    const p = await locked(ctx, projectId);
    if (!p.role || p.role === "member" || p.archived) throw forbidden();
    if (values.name || values.visibility)
      await ctx.db
        .update(projects)
        .set(values)
        .where(eq(projects.id, projectId));
    const next = await requireProject(ctx, projectId);
    if (p.visibility === "public" && next.visibility === "private")
      await deleteRevokedProjectNotifications(ctx, projectId);
    if (p.visibility !== next.visibility)
      await syncAccess(
        ctx,
        next,
        await installationToken(await githubApp(ctx, next.repository)),
      );
    await ctx.emit(
      "projects.updated",
      { projectId },
      { type: "project", id: projectId },
    );
    if (p.visibility !== next.visibility)
      await ctx.emit("projects.visibilityChanged", {}, { type: "workspace" });
    return next;
  });
  registry.register(c.archive, async ({ projectId, archived }, ctx) => {
    const p = await locked(ctx, projectId);
    if (!p.role || p.role === "member") throw forbidden();
    await requireAgentArchive(ctx, p, archived);
    await ctx.db
      .update(projects)
      .set({ archived })
      .where(eq(projects.id, projectId));
    if (!archived && p.archived) {
      // 03 PJ-16.4: refresh open PRs before emitting so lock-before-emit order holds.
      const { refreshProjectOpenPulls } = await import("./pulls.ts");
      await refreshProjectOpenPulls(ctx, p).catch(() => {});
    }
    await ctx.emit(
      "projects.updated",
      { projectId },
      { type: "project", id: projectId },
    );
    return { ...p, archived };
  });
  registry.register(c.delete, async ({ projectId, confirmName }, ctx) => {
    const p = await locked(ctx, projectId);
    if (p.role !== "owner" || !p.archived || confirmName !== p.name)
      throw forbidden();
    requirePublicForCloudAgent(ctx, p);
    await syncAccess(
      ctx,
      p,
      await installationToken(await githubApp(ctx, p.repository)),
      true,
    );
    const members = await ctx.db
      .select()
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId));
    const channelIds = ctx.db
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.projectId, projectId));
    const postIds = ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(inArray(threads.channelId, channelIds));
    await ctx.db
      .update(threads)
      .set({ sourceThreadId: null })
      .where(inArray(threads.sourceThreadId, postIds));
    await ctx.db.delete(threads).where(inArray(threads.channelId, channelIds));
    await ctx.db.delete(channels).where(eq(channels.projectId, projectId));
    await ctx.db.delete(projects).where(eq(projects.id, projectId));
    for (const m of members)
      await ctx.emit(
        "projects.deleted",
        { projectId },
        { type: "member", id: m.userId },
      );
    return success;
  });
}
