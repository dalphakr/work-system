import { lockTarget } from "@work-system/db";
import { members, user } from "@work-system/db/schema/account";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import type { ProjectOwnerAssignment } from "@work-system/protocol";
import { and, eq, inArray, ne, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
} from "../../registry.ts";
import { projectVisibility } from "../projects/access.ts";

const invalidOwner = () =>
  new CommandError(
    "invalid_project_owner",
    "Choose an active member of each project as its new owner.",
    409,
  );

const ownership = alias(projectMembers, "ownership");
export function directManager(ctx: CommandContext) {
  return (
    ctx.actor.role !== "member" &&
    !isAgentActor(ctx.actor) &&
    !ctx.onBehalfOfCloudAgent &&
    !ctx.authenticatedMentionAgent &&
    !ctx.approvedAction
  );
}

function ownershipScope(
  ctx: CommandContext,
  memberId: string | typeof members.id,
) {
  return and(
    eq(projects.workspaceId, ctx.actor.workspaceId),
    eq(ownership.userId, memberId),
    eq(ownership.role, "owner"),
  );
}
function viewerMembership(ctx: CommandContext) {
  return and(
    eq(projectMembers.projectId, projects.id),
    eq(projectMembers.userId, ctx.actor.memberId),
  );
}

// Return a hint only when the same viewer could open the entire plan. This
// correlated aggregate returns null for no projects and false for mixed access.
export function needsOwnerTransfer(ctx: CommandContext) {
  if (!directManager(ctx)) return sql<boolean>`false`;
  const visible = ctx.db
    .select({
      allowed: sql<boolean>`bool_and(${projectVisibility(ctx.actor)})`,
    })
    .from(projects)
    .innerJoin(ownership, eq(ownership.projectId, projects.id))
    .leftJoin(projectMembers, viewerMembership(ctx))
    .where(ownershipScope(ctx, members.id));
  return sql<boolean>`case when not ${members.active}
      and ${members.id} <> ${ctx.actor.memberId}
      and ${members.role} <> 'owner'
      and (${ctx.actor.role} = 'owner' or ${members.role} = 'member')
      and exists (select 1 from ${members} manager
        where manager.id = ${ctx.actor.memberId} and manager.active
          and manager.workspace_id = ${members.workspaceId} and manager.role = ${ctx.actor.role})
      then coalesce((${visible}), false) else false end`;
}

async function ownedProjects(
  ctx: CommandContext,
  memberId: string,
  writing: boolean,
) {
  // Lock projects before reading membership. A visibility change or removal
  // that already held the project row must be reflected in the next query.
  await ctx.db
    .select({ id: projects.id })
    .from(projects)
    .innerJoin(ownership, eq(ownership.projectId, projects.id))
    .where(ownershipScope(ctx, memberId))
    .orderBy(projects.id)
    .for(writing ? "no key update" : "share", { of: lockTarget(projects) });
  // Directory discovery alone does not authorize reading a private roster.
  // Never return a partial plan or identify the inaccessible project.
  const rows = await ctx.db
    .select({
      id: projects.id,
      name: projects.name,
      identifier: projects.identifier,
      visible: sql<boolean>`(${projectVisibility(ctx.actor)})`,
    })
    .from(projects)
    .innerJoin(ownership, eq(ownership.projectId, projects.id))
    .leftJoin(projectMembers, viewerMembership(ctx))
    .where(ownershipScope(ctx, memberId))
    .orderBy(projects.id)
    .for("share", { of: ownership });
  if (rows.some((p) => !p.visible))
    throw new CommandError(
      "forbidden",
      "A workspace manager with access to all affected projects must do this.",
      403,
    );
  return rows;
}

function eligibleMembers(ctx: CommandContext, memberId: string, scope: SQL) {
  return ctx.db
    .select({
      projectId: projectMembers.projectId,
      id: members.id,
      name: user.name,
      email: user.email,
    })
    .from(projectMembers)
    .innerJoin(members, eq(members.id, projectMembers.userId))
    .innerJoin(user, eq(user.id, members.id))
    .where(
      and(
        scope,
        ne(projectMembers.userId, memberId),
        ne(projectMembers.role, "owner"),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    );
}

export async function deactivationPlan(ctx: CommandContext, memberId: string) {
  const owned = await ownedProjects(ctx, memberId, false);
  if (!owned.length) return { projects: [] };
  const candidates = await eligibleMembers(
    ctx,
    memberId,
    inArray(
      projectMembers.projectId,
      owned.map((p) => p.id),
    ),
  ).orderBy(projectMembers.projectId, user.name, members.id);
  const byProject = new Map<string, typeof candidates>();
  for (const row of candidates) {
    const group = byProject.get(row.projectId);
    if (group) group.push(row);
    else byProject.set(row.projectId, [row]);
  }
  return {
    projects: owned.map(({ id, name, identifier }) => ({
      id,
      name,
      identifier,
      candidates: (byProject.get(id) ?? []).map(({ id, name, email }) => ({
        id,
        name,
        email,
      })),
    })),
  };
}

export async function transferProjectOwners(
  ctx: CommandContext,
  memberId: string,
  assignments: ProjectOwnerAssignment[],
) {
  const owned = await ownedProjects(ctx, memberId, true);
  const selected = new Set(assignments.map((a) => a.projectId));
  if (owned.length && !assignments.length)
    throw new CommandError(
      "project_owners_required",
      "Choose a new owner for each project before continuing.",
      409,
    );
  if (
    selected.size !== assignments.length ||
    selected.size !== owned.length ||
    owned.some(({ id }) => !selected.has(id))
  )
    throw invalidOwner();
  if (!owned.length) return;
  // A nominee may belong to several of these projects. Only lock the
  // project/member pairs actually selected by the manager.
  const pairs = sql.join(
    assignments.map((a) => sql`(${a.projectId}, ${a.memberId})`),
    sql`, `,
  );
  const eligible = await eligibleMembers(
    ctx,
    memberId,
    sql`(${projectMembers.projectId}, ${projectMembers.userId}) in (values ${pairs})`,
  )
    .orderBy(projectMembers.projectId)
    .for("no key update", { of: lockTarget(projectMembers) });
  // The membership primary key guarantees at most one match per project.
  const transfers = eligible.map(({ projectId, id }) => ({
    projectId,
    ownerId: id,
  }));
  if (transfers.length !== owned.length) throw invalidOwner();
  for (const { projectId, ownerId } of transfers) {
    const changed = await ctx.db
      .update(projectMembers)
      .set({
        role: sql`case when ${projectMembers.userId} = ${ownerId} then 'owner' else 'member' end`,
      })
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          inArray(projectMembers.userId, [memberId, ownerId]),
        ),
      )
      .returning({ id: projectMembers.userId });
    if (changed.length !== 2) throw invalidOwner();
  }
  for (const transfer of transfers)
    await ctx.emit("projects.ownerChanged", transfer, {
      type: "project",
      id: transfer.projectId,
    });
}
