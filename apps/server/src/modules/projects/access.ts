import type { Transaction } from "@work-system/db";
import { members } from "@work-system/db/schema/account";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import { channels } from "@work-system/db/schema/conversations";
import {
  projectCloudAgents,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq, getTableColumns, isNotNull, or, sql } from "drizzle-orm";
import {
  type Actor,
  CloudAgentActor,
  type CommandContext,
  CommandError,
  isAgentActor,
} from "../../registry.ts";

// Re-evaluate the invitation and the connection for every project. The
// connector is still the GitHub principal, never the private-project reader.
export function projectAgentRole(actor: CloudAgentActor) {
  return sql<typeof projectCloudAgents.$inferSelect.role | null>`(
    select pa.role from ${projectCloudAgents} pa
    join ${cloudAgents} a on a.id = pa.cloud_agent_id
    join ${members} m on m.id = a.member_id and m.workspace_id = a.workspace_id
    where pa.project_id = ${projects.id} and pa.cloud_agent_id = ${actor.agentId}
      and a.workspace_id = ${actor.workspaceId} and a.member_id = ${actor.memberId}
      and a.status = 'connected' and m.active
  )`;
}

function joinedProject(actor: Actor) {
  if (!(actor instanceof CloudAgentActor))
    return isNotNull(projectMembers.userId);
  return or(
    isNotNull(projectAgentRole(actor)),
    and(eq(projects.visibility, "public"), isNotNull(projectMembers.userId)),
  );
}

function visibleProjects(db: Transaction, actor: Actor) {
  const cloud = actor instanceof CloudAgentActor;
  return db
    .select({
      ...getTableColumns(projects),
      role: projectMembers.role,
      agentRole: cloud ? projectAgentRole(actor) : sql<null>`null`,
      access: repositoryGrants.state,
    })
    .from(projects)
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, actor.memberId),
      ),
    )
    .leftJoin(
      repositoryGrants,
      and(
        eq(repositoryGrants.projectId, projects.id),
        eq(repositoryGrants.memberId, actor.memberId),
        cloud ? isNotNull(projectMembers.userId) : undefined,
      ),
    );
}

/** The projectMembers join must be restricted to the current member. */
export function projectVisibility(actor: Actor) {
  return and(
    eq(projects.workspaceId, actor.workspaceId),
    or(
      joinedProject(actor),
      and(eq(projects.visibility, "public"), eq(projects.archived, false)),
    ),
  );
}

// Only the human workspace owner can discover projects outside normal read
// scope. Never use this predicate for content, agent tools or event audiences.
function directoryVisibility(ctx: CommandContext) {
  return ctx.actor.role === "owner" &&
    !isAgentActor(ctx.actor) &&
    !ctx.onBehalfOfCloudAgent &&
    !ctx.authenticatedMentionAgent &&
    !ctx.approvedAction
    ? and(
        eq(projects.workspaceId, ctx.actor.workspaceId),
        sql`exists (select 1 from ${members} m where m.id = ${ctx.actor.memberId}
           and m.workspace_id = ${ctx.actor.workspaceId} and m.active and m.role = 'owner')`,
      )
    : projectVisibility(ctx.actor);
}

// Only readable projects expose changes to active people and invited agents.
const activeProjectMemberCount = sql<number>`(
  select count(*)::int from ${projectMembers} pm
  join ${members} m on m.id = pm.user_id
  where pm.project_id = ${projects.id} and m.active
    and m.workspace_id::text = ${projects.workspaceId}
)+(
  select count(*)::int from ${projectCloudAgents} pa
  join ${cloudAgents} a on a.id = pa.cloud_agent_id
  join ${members} m on m.id = a.member_id and m.workspace_id = a.workspace_id
  where pa.project_id = ${projects.id} and a.status = 'connected' and m.active
    and a.workspace_id::text = ${projects.workspaceId}
)`;

export function projectDirectory(ctx: CommandContext, archived: boolean) {
  return ctx.db
    .select({
      id: projects.id,
      name: projects.name,
      identifier: projects.identifier,
      repository: projects.repository,
      archived: projects.archived,
      visibility: projects.visibility,
      role: projectMembers.role,
      // A directory-only row must not reveal membership of a hidden project
      // through changes to a known workspace member's status.
      memberCount: sql<number>`case when ${projectVisibility(ctx.actor)}
        then ${activeProjectMemberCount}
        else (select count(*)::int from ${projectMembers} pm where pm.project_id = ${projects.id})
        end`,
      defaultChannelId: sql<
        string | null
      >`case when ${projectVisibility(ctx.actor)}
        then (select c.id from ${channels} c where c.project_id = ${projects.id} and c.is_default limit 1)
        end`,
    })
    .from(projects)
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, ctx.actor.memberId),
      ),
    )
    .where(and(directoryVisibility(ctx), eq(projects.archived, archived)))
    .orderBy(projects.name, projects.id);
}

export async function projectForJoin(ctx: CommandContext, id: string) {
  const [project] = await visibleProjects(ctx.db, ctx.actor).where(
    and(directoryVisibility(ctx), eq(projects.id, id)),
  );
  if (!project) throw projectNotFound();
  return project;
}

function projectNotFound() {
  return new CommandError(
    "not_found",
    "This page doesn't exist or you don't have access.",
    404,
  );
}

export async function readProject(db: Transaction, actor: Actor, id: string) {
  const [project] = await visibleProjects(db, actor).where(
    and(projectVisibility(actor), eq(projects.id, id)),
  );
  if (!project) return;
  return {
    ...project,
    // Preserve public participation without inheriting a manager's role.
    role:
      actor instanceof CloudAgentActor
        ? (project.agentRole ?? (project.role && ("member" as const)))
        : project.role,
    access: project.access ?? ("unlinked" as const),
  };
}

export type RepositoryInstallation = Pick<
  typeof projects.$inferSelect,
  "repository" | "repositoryInstalled"
>;

/** Only a confirmed installation observation can block a repository command. */
export function requireGithubRepository(project: RepositoryInstallation) {
  if (project.repositoryInstalled === false)
    throw new CommandError(
      "github_repo_not_accessible",
      `GitHub can't access ${project.repository}`,
      409,
    );
}

export type ProjectWrite = boolean | "data-only" | "conversation";

export async function requireProject(
  ctx: CommandContext,
  id: string,
  write: ProjectWrite = false,
) {
  const project = await readProject(ctx.db, ctx.actor, id);
  if (!project) throw projectNotFound();
  if (write && !project.role)
    throw new CommandError("forbidden", "Join this project first.", 403);
  if (write && project.archived)
    throw new CommandError(
      "project_archived",
      "This project is archived.",
      409,
    );
  if (
    (write === true || (write === "conversation" && !project.agentRole)) &&
    project.access !== "granted"
  )
    throw new CommandError(
      "repository_access_pending",
      `You can post after you get access to ${project.repository}.`,
      403,
    );
  return project;
}

export async function listProjects(
  ctx: CommandContext,
  archived: boolean,
  joinedOnly: boolean,
) {
  const rows = await visibleProjects(ctx.db, ctx.actor)
    .where(
      and(
        projectVisibility(ctx.actor),
        eq(projects.archived, archived),
        joinedOnly ? joinedProject(ctx.actor) : undefined,
      ),
    )
    .orderBy(
      ...(joinedOnly
        ? [projectMembers.joinedAt, projects.id]
        : [projects.name, projects.id]),
    );
  return rows.map((p) => ({
    ...p,
    role:
      ctx.actor instanceof CloudAgentActor
        ? (p.agentRole ?? (p.role && ("member" as const)))
        : p.role,
    access: p.access ?? ("unlinked" as const),
  }));
}

export async function browseProjects(ctx: CommandContext, archived: boolean) {
  const rows = await listProjects(ctx, archived, false);
  if (!rows.length) return [];
  const ids = sql.join(
    rows.map((p) => sql`${p.id}`),
    sql`,`,
  );
  const counts = await ctx.db.execute<{
    id: string;
    count: number;
    channel_id: string | null;
  }>(
    sql`select ${projects.id}, ${activeProjectMemberCount} as count,
      (select c.id from ${channels} c where c.project_id = ${projects.id} and c.is_default limit 1) as channel_id
      from ${projects} where ${projects.id} in (${ids})`,
  );
  const details = new Map(counts.map((row) => [row.id, row]));
  return rows.map((p) => ({
    ...p,
    memberCount: details.get(p.id)?.count ?? 0,
    defaultChannelId: details.get(p.id)?.channel_id ?? null,
  }));
}
