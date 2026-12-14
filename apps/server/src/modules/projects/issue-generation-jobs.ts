import { randomUUID } from "node:crypto";
import type { Database, Transaction } from "@work-system/db";
import { events, members, workspaces } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import {
  pullDescriptionJobs as descriptions,
  issueGenerationJobs as jobs,
  projectIssues,
  projectPulls,
  projects,
  pullSummaryJobs as summaries,
} from "@work-system/db/schema/projects";
import { readWorkspaceDefault } from "@work-system/server/workspace-model";
import { and, eq, lte, sql } from "drizzle-orm";
import {
  type Actor,
  type CommandContext,
  CommandError,
} from "../../registry.ts";
import { requireChannel, requireThread } from "../conversations/access.ts";
import { requireProject } from "./access.ts";
import { canUseIssueSources, generateIssue } from "./generation.ts";
import { emitIssue, ended } from "./issues.ts";
import { runQueuedDescription } from "./pull-description.ts";
import { runQueuedSummary } from "./pull-summary.ts";

type MakeContext = (tx: Transaction, actor: Actor) => CommandContext;
type Work = typeof jobs.$inferSelect;
type Answer = Awaited<ReturnType<typeof generateIssue>>;

async function actorContext(
  tx: Transaction,
  job: Work,
  projectId: string,
  makeContext: MakeContext,
) {
  const [member] = await tx
    .select({
      memberId: members.id,
      workspaceId: members.workspaceId,
      role: members.role,
    })
    .from(members)
    .where(and(eq(members.id, job.memberId), eq(members.active, true)));
  if (!member) return;
  const ctx = makeContext(tx, member);
  try {
    const target = await requireThread(ctx, job.threadId);
    if (target.deletedAt) return;
    const titleOnly = job.fields.length === 1 && job.fields[0] === "title";
    const channel = await requireChannel(ctx, target.channelId, !titleOnly);
    if (titleOnly) await requireProject(ctx, projectId, true);
    if (
      channel.projectId !== projectId ||
      !(await canUseIssueSources(ctx, target, job))
    )
      return;
    return ctx;
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
  }
}

async function claim(db: Database) {
  return db.transaction(async (tx) => {
    // Claim transactions are short. Serialize selection across server instances
    // so two workers cannot both skip an earlier workspace job before its lease commits.
    const [lock] = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock(687, 1) as acquired`,
    );
    if (!lock?.acquired) return;
    // Order workspace model jobs at PostgreSQL precision across job types.
    const [next] = await tx.execute<{
      id: string;
      kind: "issue" | "description" | "summary";
      projectId: string;
    }>(sql`
      with tasks as (
        select j.thread_id as id, 'issue' as kind, i.project_id as project_id, p.workspace_id,
          i.created_at, j.next_attempt, j.wait_after_sequence, j.attempt
        from ${jobs} j join ${projectIssues} i on i.thread_id=j.thread_id join ${projects} p on p.id=i.project_id
        union all
        select d.id, 'description', i.project_id, d.workspace_id, d.created_at, d.next_attempt, d.wait_after_sequence, d.attempt
        from ${descriptions} d join ${projectIssues} i on i.thread_id=d.issue_id where d.state='waiting'
        union all
        select s.pull_id, 'summary', p.project_id, s.workspace_id, s.created_at, s.next_attempt, s.wait_after_sequence, s.attempt
        from ${summaries} s join ${projectPulls} p on p.thread_id=s.pull_id where not s.failed
      )
      select t.id,t.kind,t.project_id as "projectId" from tasks t join ${workspaces} w on w.id::text=t.workspace_id
      where not exists(select 1 from tasks a where a.workspace_id=t.workspace_id and a.attempt is not null and a.next_attempt>now())
        and (t.next_attempt<=now() or (t.wait_after_sequence is not null and exists (
          select 1 from ${events} e where e.workspace_id=w.id and e.sequence>t.wait_after_sequence and e.type='workspace_model.updated'
        )))
      order by t.created_at,t.id limit 1
    `);
    if (!next) return;
    const lease = {
      waitAfterSequence: null,
      attempt: randomUUID(),
      nextAttempt: new Date(Date.now() + 90_000),
    };
    if (next.kind === "summary") {
      const [job] = await tx
        .update(summaries)
        .set(lease)
        .where(and(eq(summaries.pullId, next.id), eq(summaries.failed, false)))
        .returning();
      if (job) return { kind: "summary" as const, job };
      return;
    }
    if (next.kind === "description") {
      const [job] = await tx
        .update(descriptions)
        .set(lease)
        .where(
          and(eq(descriptions.id, next.id), eq(descriptions.state, "waiting")),
        )
        .returning();
      if (job) return { kind: "description" as const, job };
      return;
    }
    const [job] = await tx
      .update(jobs)
      .set(lease)
      .where(eq(jobs.threadId, next.id))
      .returning();
    if (job) return { kind: "issue" as const, job, projectId: next.projectId };
  });
}

type Completion =
  | { kind: "deadline" }
  | {
      kind: "answer";
      attempt: string | null;
      answer: Answer;
      authorized: boolean;
      waitAfterSequence?: number;
      defaultChanged?: boolean;
    };
async function finish(
  db: Database,
  makeContext: MakeContext,
  id: string,
  result: Completion,
) {
  await db.transaction(async (tx) => {
    // The command which edits an issue locks the thread before the issue and job.
    const [thread] = await tx
      .select({ id: threads.id, channelId: threads.channelId })
      .from(threads)
      .where(eq(threads.id, id))
      .for("update");
    if (!thread) return;
    const [issue] = await tx
      .select()
      .from(projectIssues)
      .where(eq(projectIssues.threadId, id))
      .for("update");
    const [job] = await tx
      .select()
      .from(jobs)
      .where(eq(jobs.threadId, id))
      .for("update");
    if (!job || !issue) return;
    if (
      result.kind === "deadline"
        ? !job.deadline || job.deadline.getTime() > Date.now()
        : job.attempt !== result.attempt
    )
      return;
    // A configuration race can precede any provider call. Keep the original
    // fields and deadline when rerouting to the newly selected default.
    if (result.kind === "answer" && result.defaultChanged) {
      await tx
        .update(jobs)
        .set({
          attempt: null,
          nextAttempt: new Date(),
          waitAfterSequence: null,
        })
        .where(eq(jobs.threadId, id));
      return;
    }
    const ctx = await actorContext(tx, job, issue.projectId, makeContext);
    const answer =
      result.kind === "answer" && result.authorized && ctx
        ? result.answer
        : undefined;
    // A manual edit removes title from the queued job. A later explicit
    // regeneration may deliberately replace an existing manual title.
    const keepTitle = !!ctx && job.fields.includes("title");
    const updates: Partial<typeof projectIssues.$inferInsert> = {
      titlePending: false,
    };
    if (answer) {
      if (keepTitle && answer.title) {
        updates.title = answer.title;
        updates.titleSource = "generated";
      }
      const fields =
        job.deadline && job.deadline.getTime() > Date.now() ? job.fields : [];
      if (fields.includes("priority") && answer.priority)
        updates.priority = answer.priority;
      if (fields.includes("dueDate") && answer.dueDate !== undefined)
        updates.dueDate = answer.dueDate;
      if (
        fields.includes("status") &&
        answer.status &&
        issue.status === "todo"
      ) {
        const [linked] = await tx
          .select({ id: projectPulls.threadId })
          .from(projectPulls)
          .where(eq(projectPulls.issueId, id))
          .limit(1);
        if (!linked) {
          updates.status = answer.status;
          updates.endedAt = ended(answer.status)
            ? new Date().toISOString()
            : null;
        }
      }
    }
    if (issue.titlePending || answer) {
      await tx
        .update(projectIssues)
        .set(updates)
        .where(eq(projectIssues.threadId, id));
      if (ctx) await emitIssue(ctx, id, thread.channelId);
    }
    if (
      !answer &&
      keepTitle &&
      (result.kind === "deadline" || result.authorized)
    ) {
      await tx
        .update(jobs)
        .set({
          fields: ["title"],
          deadline: null,
          ...(result.kind === "answer"
            ? {
                attempt: null,
                waitAfterSequence: result.waitAfterSequence ?? null,
                // Model events wake retained jobs immediately. The periodic check
                // also recovers from retained-event expiry or a missed wakeup.
                nextAttempt: new Date(
                  Date.now() +
                    (result.waitAfterSequence !== undefined ? 300_000 : 60_000),
                ),
              }
            : {}),
        })
        .where(eq(jobs.threadId, id));
    } else await tx.delete(jobs).where(eq(jobs.threadId, id));
  });
}

async function runNext(
  db: Database,
  makeContext: MakeContext,
  signal: AbortSignal,
) {
  const next = await claim(db);
  if (!next) return;
  if (next.kind === "summary") return runQueuedSummary(db, next.job, signal);
  if (next.kind === "description")
    return runQueuedDescription(db, next.job, signal);
  const { job, projectId } = next;
  const result = await db.transaction(async (tx) => {
    const ctx = await actorContext(tx, job, projectId, makeContext);
    if (!ctx) return { authorized: false, answer: undefined };
    const [workspace] = await tx
      .select({ sequence: workspaces.sequence })
      .from(workspaces)
      .where(eq(workspaces.id, ctx.actor.workspaceId));
    if (!workspace) return { authorized: false, answer: undefined };
    const [current] = await tx
      .select({ fields: jobs.fields, attempt: jobs.attempt })
      .from(jobs)
      .where(eq(jobs.threadId, job.threadId));
    if (!current || current.attempt !== job.attempt)
      return { authorized: false, answer: undefined };
    const expected = await readWorkspaceDefault(ctx);
    if (expected?.status !== "ready")
      return {
        authorized: true,
        answer: undefined,
        waitAfterSequence: workspace.sequence,
      };
    try {
      const answer = await generateIssue(
        ctx,
        job.threadId,
        job.prompt,
        AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
        current.fields,
        { aiModelId: expected.aiModelId, modelId: expected.modelId },
      );
      return { authorized: true, answer };
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      if (error.code === "default_model_changed")
        return { authorized: true, answer: undefined, defaultChanged: true };
      // Provider failures publish a health observation after this transaction.
      // Wait only if the shared model actually entered an unavailable state.
      return {
        authorized: true,
        answer: undefined,
        probeHealth: workspace.sequence,
      };
    }
  });
  let waiting = result.waitAfterSequence;
  if (result.probeHealth !== undefined) {
    const state = await db.transaction(async (tx) => {
      const ctx = await actorContext(tx, job, projectId, makeContext);
      return ctx && readWorkspaceDefault(ctx);
    });
    if (state?.status === "needs_attention" || state === null)
      waiting = result.probeHealth;
  }
  await finish(db, makeContext, job.threadId, {
    kind: "answer",
    attempt: job.attempt,
    ...result,
    waitAfterSequence: waiting,
  });
}

export function startIssueGeneration(db: Database, makeContext: MakeContext) {
  const shutdown = new AbortController();
  let processing: Promise<void> | undefined,
    expiring: Promise<void> | undefined;
  function report(error: unknown) {
    console.error(
      "Issue generation failed",
      error instanceof Error ? error.name : "unknown",
    );
  }
  async function expire() {
    const rows = await db
      .select({ id: jobs.threadId })
      .from(jobs)
      .where(lte(jobs.deadline, new Date()))
      .orderBy(jobs.deadline)
      .limit(50);
    for (const { id } of rows)
      await finish(db, makeContext, id, { kind: "deadline" });
  }
  const tick = () => {
    if (!expiring)
      expiring = expire()
        .catch(report)
        .finally(() => {
          expiring = undefined;
        });
    if (!processing)
      processing = runNext(db, makeContext, shutdown.signal)
        .catch(report)
        .finally(() => {
          processing = undefined;
        });
  };
  const timer = setInterval(tick, 1000);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    shutdown.abort();
    await Promise.all([processing, expiring]);
  };
}
