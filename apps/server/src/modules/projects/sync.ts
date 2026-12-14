import type { Database, Transaction } from "@work-system/db";
import {
  projectAccessJobs,
  projectMembers,
  projectPulls,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq, isNotNull, lte, ne, or } from "drizzle-orm";
import { listVerifiedWebhookWorkspaces } from "../../github-webhook-state.ts";
import type { Actor, CommandContext } from "../../registry.ts";
import { syncDefaultFiles } from "./default-files.ts";
import { discoverGithubPulls } from "./discover-pulls.ts";
import { githubApp, installationToken } from "./github.ts";
import { refreshDiscussions } from "./github-discussions.ts";
import { startIssueGeneration } from "./issue-generation-jobs.ts";
import { syncAccess } from "./membership.ts";
import { checkProjectPluginUpdates } from "./plugin-updates.ts";
import { refreshPull } from "./pulls.ts";

type PollProject = Pick<typeof projects.$inferSelect, "id" | "workspaceId">;
type MakeContext = (tx: Transaction, actor: Actor) => CommandContext;
async function retryAccessJobs(
  db: Database,
  makeContext: MakeContext,
  stopped: () => boolean,
) {
  const due = await db
    .select({ project: projects, memberId: projectAccessJobs.memberId })
    .from(projectAccessJobs)
    .innerJoin(projects, eq(projects.id, projectAccessJobs.projectId))
    .where(lte(projectAccessJobs.nextAttempt, new Date()))
    .orderBy(projectAccessJobs.nextAttempt)
    .limit(100);
  for (const { project, memberId } of due) {
    if (stopped()) return;
    const where = and(
      eq(projectAccessJobs.projectId, project.id),
      eq(projectAccessJobs.memberId, memberId),
    );
    await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(projects)
        .where(eq(projects.id, project.id))
        .for("no key update");
      const [job] = await tx
        .select()
        .from(projectAccessJobs)
        .where(and(where, lte(projectAccessJobs.nextAttempt, new Date())))
        .for("update");
      if (!current || !job) return;
      const ctx = makeContext(tx, {
        workspaceId: project.workspaceId,
        memberId,
        role: "member",
      });
      try {
        await syncAccess(
          ctx,
          current,
          await installationToken(await githubApp(ctx, current.repository)),
          false,
          memberId,
        );
        const [grant] = await tx
          .select()
          .from(repositoryGrants)
          .where(
            and(
              eq(repositoryGrants.projectId, project.id),
              eq(repositoryGrants.memberId, memberId),
            ),
          );
        if (grant?.state !== "failed" && grant?.state !== "revoke") {
          await tx.delete(projectAccessJobs).where(where);
          return;
        }
      } catch {
        /* Keep the persisted job when GitHub is temporarily unavailable. */
      }
      await tx
        .update(projectAccessJobs)
        .set({ nextAttempt: new Date(Date.now() + 600000) })
        .where(where);
    });
  }
}
export async function syncProjects(
  db: Database,
  makeContext: MakeContext,
  permissions: boolean,
  stopped: () => boolean = () => false,
  maintenance = true,
  contentDue: (project: PollProject) => boolean = () => true,
) {
  if (maintenance) await retryAccessJobs(db, makeContext, stopped);
  if (stopped()) return;
  const live = await db
    .select({ project: projects, owner: projectMembers.userId })
    .from(projects)
    .innerJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.role, "owner"),
      ),
    )
    .where(eq(projects.archived, false));
  for (const { project, owner } of live) {
    if (stopped()) return;
    const actor: Actor = {
      workspaceId: project.workspaceId,
      memberId: owner,
      role: "member",
    };
    if (maintenance) {
      try {
        await checkProjectPluginUpdates(
          db,
          actor,
          project.id,
          makeContext,
          stopped,
        );
      } catch {
        /* Retry source discovery next cycle. */
      }
    }
    if (contentDue(project)) {
      try {
        await db.transaction((tx) =>
          syncDefaultFiles(makeContext(tx, actor), project.id),
        );
      } catch {
        // Keep the last applied file tree and continue polling PRs independently.
      }
      let discovered: Set<number> | undefined;
      try {
        discovered = await discoverGithubPulls(
          db,
          makeContext,
          actor,
          project,
          stopped,
        );
      } catch {
        // Revisit the same update cursor after a failed listing or import.
      }
      const pulls = await db
        .select({
          id: projectPulls.threadId,
          number: projectPulls.number,
          state: projectPulls.state,
          pendingBase: projectPulls.pendingCommitBaseSha,
        })
        .from(projectPulls)
        .where(
          and(
            eq(projectPulls.projectId, project.id),
            // A closed PR can be reopened directly on GitHub.
            or(
              ne(projectPulls.state, "merged"),
              isNotNull(projectPulls.pendingCommitBaseSha),
              eq(projectPulls.discussionPending, true),
            ),
          ),
        );
      for (const pull of pulls) {
        if (stopped()) return;
        if (
          !discovered?.has(pull.number) &&
          (pull.state !== "merged" || pull.pendingBase)
        )
          try {
            await db.transaction((tx) =>
              refreshPull(makeContext(tx, actor), pull.id),
            );
          } catch {
            /* Preserve the last successful snapshot and retry on the next poll. */
          }
        try {
          await db.transaction((tx) =>
            refreshDiscussions(makeContext(tx, actor), pull.id),
          );
        } catch {
          // Keep conversation changes atomic and independent of PR state transitions.
        }
      }
    }
    if (permissions && !stopped()) {
      try {
        await db.transaction(async (tx) => {
          const ctx = makeContext(tx, actor);
          const [current] = await tx
            .select()
            .from(projects)
            .where(
              and(eq(projects.id, project.id), eq(projects.archived, false)),
            )
            .for("no key update");
          if (current)
            await syncAccess(
              ctx,
              current,
              await installationToken(await githubApp(ctx, current.repository)),
            );
        });
      } catch {
        /* A temporary installation or network failure is retried on the next cycle. */
      }
    }
  }
}

export function startProjectPolling(
  sync: (
    due: { maintenance: boolean; permissions: boolean },
    stopped: () => boolean,
  ) => Promise<void>,
) {
  let stopped = false,
    running: Promise<void> | undefined;
  let tickNumber = 0,
    nextMaintenance = 0,
    nextPermissions = 0;
  const tick = () => {
    const tick = tickNumber++;
    if (stopped || running) return running;
    const maintenance = tick >= nextMaintenance;
    const permissions = tick >= nextPermissions;
    if (maintenance) nextMaintenance = tick + 2;
    if (permissions) nextPermissions = tick + 20;
    running = sync({ maintenance, permissions }, () => stopped)
      .catch((error: unknown) => {
        console.error(
          "Project sync failed:",
          error instanceof Error ? error.name : "unknown error",
        );
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  };
  const timer = setInterval(tick, 30_000);
  timer.unref();
  tick();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  };
}

// Make the decision once per tick from committed receiver state. Keep only the
// last five minutes of project checks so newly linked projects are checked immediately.
export function projectContentSchedule(
  readVerified: () => Promise<ReadonlySet<string>>,
) {
  const nextVerifiedCheck = new Map<string, number>();
  return async () => {
    const verified = await readVerified().catch(() => new Set<string>());
    const now = performance.now();
    for (const [id, due] of nextVerifiedCheck) {
      if (due <= now) nextVerifiedCheck.delete(id);
    }
    return (project: PollProject) => {
      if (
        verified.has(project.workspaceId) &&
        nextVerifiedCheck.has(project.id)
      )
        return false;
      nextVerifiedCheck.set(project.id, now + 300_000);
      return true;
    };
  };
}

export function startProjectSync(db: Database, makeContext: MakeContext) {
  const contentSchedule = projectContentSchedule(() =>
    listVerifiedWebhookWorkspaces(db),
  );
  const stopGeneration = startIssueGeneration(db, makeContext);
  const stopPolling = startProjectPolling(
    async ({ permissions, maintenance }, stopped) =>
      syncProjects(
        db,
        makeContext,
        permissions,
        stopped,
        maintenance,
        await contentSchedule(),
      ),
  );
  return async () => {
    await Promise.all([stopPolling(), stopGeneration()]);
  };
}
