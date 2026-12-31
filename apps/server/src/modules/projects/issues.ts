import { createHash } from "node:crypto";
import { members } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import {
  type IssueGenerationField,
  issueCompletionReceipts,
  issueGenerationJobs,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { firstLine } from "@work-system/markdown/first-line";
import { isDataChannel } from "@work-system/protocol/data-channels";
import {
  issueCommands as c,
  type Issue,
  type IssueStatus,
  issueBranch,
  issueFields,
  issueIdentifier,
  type ProjectRole,
} from "@work-system/protocol/projects";
import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { actingAgentName } from "../agent-runs/acting-agent.ts";
import {
  findThread,
  missing,
  readThread,
  requireChannel,
  requireThread,
  sharedBranch,
  visiblePost,
} from "../conversations/access.ts";
import { notify, setFollow } from "../conversations/activity.ts";
import { notifyIssueStatus } from "../conversations/pull-notifications.ts";
import { type PostInput, postThread } from "../conversations/threads.ts";
import type { QueryRuntime } from "../structured-data/query.ts";
import {
  type ProjectWrite,
  requireGithubRepository,
  requireProject,
} from "./access.ts";
import {
  type MixedMergeBlock,
  standaloneIssuePull,
  standaloneIssuePulls,
} from "./data-only-pulls.ts";
import { issuePrompt } from "./generation.ts";
import {
  GithubError,
  githubApp,
  installationToken,
  request,
} from "./github.ts";
import { issueThreadId } from "./issue-reference.ts";
import { issueReviewSummaries } from "./pull-reply-summaries.ts";
import {
  applyIssueChange,
  type DelegatedPullEffects,
  delegatedPullEffects,
  requireIssueOnly,
} from "./pulls.ts";
export const ended = (status: IssueStatus) =>
  status === "completed" || status === "closed";
const view = (
  row: typeof projectIssues.$inferSelect,
  prefix: string,
): Issue => ({
  ...row,
  identifier: issueIdentifier(prefix, row.number),
  endedAt:
    ended(row.status) && row.endedAt
      ? new Date(row.endedAt).toISOString()
      : null,
});

function mayRemoveDesignation(
  role: ProjectRole | null,
  authorId: string | null,
  memberId: string,
) {
  return (
    role === "owner" ||
    role === "admin" ||
    (role === "member" && authorId === memberId)
  );
}

export async function hasPullThread(ctx: CommandContext, threadId: string) {
  const [pull] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.type, "pr"), eq(threads.parentThreadId, threadId)))
    .limit(1);
  return !!pull;
}

/**
 * Deleting an Issue thread removes its designation like IS-17 in the same
 * transaction, so both happen or neither does (03 IS-18). An Issue with PR
 * threads under it can't be deleted.
 */
export async function removeDeletedIssueThread(
  ctx: CommandContext,
  thread: { id: string; channelId: string },
) {
  const [issue] = await ctx.db
    .select({ threadId: projectIssues.threadId })
    .from(projectIssues)
    .where(eq(projectIssues.threadId, thread.id))
    .for("update");
  if (!issue) return;
  if (await hasPullThread(ctx, thread.id))
    throw new CommandError(
      "issue_has_pull_requests",
      "This issue has pull requests and can't be deleted.",
      409,
    );
  await ctx.db
    .delete(projectIssues)
    .where(eq(projectIssues.threadId, thread.id));
  await emitIssue(ctx, thread.id, thread.channelId, "projects.issue.removed");
}

export async function issueContext(
  ctx: CommandContext,
  threadId: string,
  write: ProjectWrite = false,
  options: {
    rejectNonProjectAsIneligible?: boolean;
    excludePrivateThreads?: boolean;
  } = {},
) {
  const thread = await readThread(ctx, threadId, options.excludePrivateThreads);
  const channel = await requireChannel(ctx, thread.channelId);
  if (!channel.projectId) {
    if (options.rejectNonProjectAsIneligible)
      throw new CommandError(
        "thread_not_eligible",
        "This thread cannot be converted to an issue.",
        409,
      );
    return missing();
  }
  const project = await requireProject(ctx, channel.projectId, write);
  if (write)
    await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, threadId))
      .for("update");
  const issueQuery = ctx.db
    .select()
    .from(projectIssues)
    .where(
      and(
        eq(projectIssues.threadId, threadId),
        eq(projectIssues.projectId, project.id),
      ),
    );
  // Keep one order with pullAccess/lockPullRows (project_issues -> project_pulls)
  // and issue-generation-jobs/importGithubPull (threads -> project_issues).
  const [row] = await (write ? issueQuery.for("update") : issueQuery);
  return { thread, channel, project, row };
}
// Only a standalone data PR can change its Issue status without a repository grant.
export async function issueStatusContext(
  ctx: CommandContext,
  threadId: string,
  confirmedPullId?: string,
) {
  const scope = await issueContext(ctx, threadId, "data-only");
  if (
    scope.project.access === "granted" ||
    (await standaloneIssuePull(ctx, threadId))
  )
    return scope;
  if (
    (scope.row?.status === "completed" && confirmedPullId) ||
    scope.row?.status === "closed"
  ) {
    const prior = await standaloneIssuePulls(ctx, [threadId], false);
    const permitted = prior.some((p) =>
      confirmedPullId
        ? p.threadId === confirmedPullId && p.state === "merged"
        : p.state === "closed",
    );
    if (permitted) return scope;
  }
  await requireProject(ctx, scope.project.id, true);
  return scope;
}
export async function emitIssue(
  ctx: CommandContext,
  threadId: string,
  channelId: string,
  event:
    | "projects.issue.updated"
    | "projects.issue.removed" = "projects.issue.updated",
) {
  const privateAncestor = await privateIssueOwner(ctx, threadId);
  await ctx.emit(
    event,
    {
      threadId,
      ...(ctx.actor.agentId
        ? {
            memberId: ctx.actor.memberId,
            agentId: ctx.actor.agentId,
            runId: ctx.actor.runId,
          }
        : {}),
    },
    privateAncestor
      ? { type: "member", id: privateAncestor.author_id }
      : { type: "channel", id: channelId },
  );
}

// IS-07: the first line without Markdown marks, cut at 80 characters.
const issueTitle = (body: string) =>
  firstLine(body, undefined, 80, "") || "Untitled issue";

async function validateAssignee(
  ctx: CommandContext,
  projectId: string,
  assigneeId: string,
) {
  const [eligible] = await ctx.db
    .select({ id: members.id })
    .from(projectMembers)
    .innerJoin(members, eq(members.id, projectMembers.userId))
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
        eq(members.id, assigneeId),
      ),
    );
  if (!eligible)
    throw new CommandError(
      "invalid_assignee",
      "Choose an active member of this project.",
      400,
    );
}
async function followAssignment(
  ctx: CommandContext,
  thread: typeof threads.$inferSelect,
  memberId: string,
) {
  const [privateThread] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        inArray(threads.id, [thread.id, ...thread.path]),
        eq(threads.isPrivate, true),
      ),
    )
    .limit(1);
  if (privateThread) return;
  await setFollow(ctx, thread.id, memberId, true);
  await notify(ctx, thread, memberId, "issue_assigned");
}

export async function onIssuePublished(
  ctx: CommandContext,
  thread: typeof threads.$inferSelect,
) {
  if (thread.type !== "thread") return;
  const [issue] = await ctx.db
    .select({ assignee: projectIssues.assigneeId })
    .from(projectIssues)
    .where(eq(projectIssues.threadId, thread.id));
  if (issue?.assignee && issue.assignee !== thread.authorId)
    await followAssignment(ctx, thread, issue.assignee);
}

type IssueProperties = Pick<
  Issue,
  "title" | "priority" | "status" | "dueDate" | "assigneeId"
>;
type IssueCreation = z.output<typeof c.create.input>;

// The properties a new Issue post gets, shown on an Agent's approval card
// before it is created (04 9-4, 9-5). A missing title is generated afterwards.
export async function newIssueValues(
  ctx: CommandContext,
  projectId: string,
  input: Pick<IssueCreation, "body"> & Partial<IssueProperties>,
) {
  if (input.assigneeId)
    await validateAssignee(ctx, projectId, input.assigneeId);
  const after: IssueProperties = {
    title: input.title ?? issueTitle(input.body),
    status: input.status ?? "todo",
    priority: input.priority ?? "none",
    dueDate: input.dueDate ?? null,
    assigneeId:
      input.assigneeId === undefined ? ctx.actor.memberId : input.assigneeId,
  };
  const generate: IssueGenerationField[] =
    input.title === undefined ? ["title"] : [];
  return { after, generate };
}

// Posts a thread in a project channel and designates it as an Issue
// (projects.issue.create, and thread.create with an issue input).
export async function createIssue(ctx: CommandContext, input: IssueCreation) {
  const channel = await requireChannel(ctx, input.channelId, true);
  if (!channel.projectId)
    throw new CommandError("thread_not_eligible", "Choose a project channel.");
  // Keep one lock order with projects.issue.attach (thread, then project) and
  // the project poller (project, then the event that holds the workspace).
  // Posting emits, so the parent and the project are taken first. No key
  // update still lets PR rows that reference the project be inserted.
  if (input.parentThreadId)
    await requireThread(ctx, input.parentThreadId, "write");
  await ctx.db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, channel.projectId))
    .for("no key update");
  const thread = await postThread(ctx, {
    ...input,
    isPrivate: input.visibility === "private",
    authorAgent: (await actingAgentName(ctx)) ?? undefined,
  });
  const issue = await designate(ctx, thread.id, {
    title: input.title,
    assigneeId: input.assigneeId,
    status: input.status,
    priority: input.priority,
    dueDate: input.dueDate,
  });
  return { thread, issue };
}

async function privateIssueOwner(ctx: CommandContext, threadId: string) {
  const [owner] = await ctx.db.execute<{ author_id: string }>(
    sql`select a.author_id from ${threads} t join ${threads} a on a.id=t.id or a.id=any(t.path) where t.id=${threadId} and a.is_private limit 1`,
  );
  return owner;
}

import { isTranscriptPost } from "../conversations/transcript-views.ts";

async function designationValues(
  ctx: CommandContext,
  thread: typeof threads.$inferSelect,
  projectId: string,
  channelType: typeof channels.$inferSelect.type,
  fields: Partial<IssueProperties>,
  existingThread: boolean,
) {
  if (existingThread && (await isTranscriptPost(ctx, thread.id)))
    throw new CommandError(
      "invalid_input",
      "Create an issue from a reply to this transcription.",
    );
  const [prAncestor] = thread.path.length
    ? await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(and(inArray(threads.id, thread.path), eq(threads.type, "pr")))
        .limit(1)
    : [];
  const [origin] = thread.sourceThreadId
    ? await ctx.db
        .select({ type: channels.type })
        .from(threads)
        .innerJoin(channels, eq(channels.id, threads.channelId))
        .where(eq(threads.id, thread.sourceThreadId))
    : [];
  if (
    thread.type !== "thread" ||
    thread.deletedAt ||
    prAncestor ||
    (thread.sourceThreadId &&
      (channelType !== "project" || !origin || !isDataChannel(origin.type)))
  )
    throw new CommandError(
      "thread_not_eligible",
      "This thread cannot be designated as an issue.",
      409,
    );
  let assigneeId = fields.assigneeId;
  if (assigneeId === undefined) {
    const [author] = thread.authorId
      ? await ctx.db
          .select({ active: members.active })
          .from(members)
          .where(
            and(
              eq(members.id, thread.authorId),
              eq(members.workspaceId, ctx.actor.workspaceId),
            ),
          )
      : [];
    assigneeId = author?.active ? thread.authorId : ctx.actor.memberId;
  } else if (assigneeId !== null) {
    await validateAssignee(ctx, projectId, assigneeId);
  }
  const candidates: IssueGenerationField[] = existingThread
    ? ["title", "priority", "status", "dueDate"]
    : ["title"];
  const missingFields = candidates.filter((key) => fields[key] === undefined);
  const values = {
    priority: fields.priority ?? "none",
    dueDate: fields.dueDate ?? null,
    status: fields.status ?? "todo",
    title: fields.title ?? issueTitle(thread.body),
    assigneeId,
  };
  return { values, missingFields };
}

async function designate(
  ctx: CommandContext,
  threadId: string,
  fields: Partial<IssueProperties>,
  existingThread = false,
) {
  const { project, thread, channel, row } = await issueContext(
    ctx,
    threadId,
    true,
    { rejectNonProjectAsIneligible: existingThread },
  );
  if (row) {
    if (existingThread)
      throw new CommandError(
        "thread_not_eligible",
        "This thread is already an issue.",
        409,
      );
    return view(row, project.identifier);
  }
  const { values, missingFields } = await designationValues(
    ctx,
    thread,
    project.id,
    channel.type,
    fields,
    existingThread,
  );
  let job = missingFields.length
    ? await issuePrompt(ctx, thread, existingThread, missingFields)
    : undefined;
  // With no added note or shareable source there is nothing for the model to infer.
  if (
    thread.sourceThreadId &&
    !thread.body.trim() &&
    job?.sourceThreadIds.length === 1
  )
    job = undefined;
  const [counter] = await ctx.db
    .update(projects)
    .set({ lastIssueNumber: sql`${projects.lastIssueNumber}+1` })
    .where(eq(projects.id, project.id))
    .returning({ number: projects.lastIssueNumber });
  if (!counter) return missing();
  const [issue] = await ctx.db
    .insert(projectIssues)
    .values({
      ...values,
      endedAt: ended(values.status) ? new Date().toISOString() : null,
      titleSource: fields.title ? "manual" : "first_line",
      titlePending: Boolean(job) && missingFields.includes("title"),
      projectId: project.id,
      threadId,
      number: counter.number,
    })
    .returning();
  if (!issue) return missing();
  if (job) {
    await ctx.db.insert(issueGenerationJobs).values({
      threadId,
      memberId: ctx.actor.memberId,
      fields: missingFields,
      ...job,
      deadline: new Date(Date.now() + 20_000),
    });
  }
  if (fields.assigneeId && fields.assigneeId !== thread.authorId)
    await followAssignment(ctx, thread, fields.assigneeId);
  await emitIssue(ctx, threadId, thread.channelId);
  return view(issue, project.identifier);
}

export async function shareDataIssue(
  ctx: CommandContext,
  source: typeof threads.$inferSelect,
  channelId: string,
  post: Pick<PostInput, "id" | "body" | "sourceThreadId" | "onCreated">,
  fields: Partial<IssueProperties>,
) {
  const origin = await requireChannel(ctx, source.channelId);
  const target = await requireChannel(ctx, channelId);
  if (
    !isDataChannel(origin.type) ||
    target.type !== "project" ||
    !target.projectId
  )
    throw new CommandError(
      "invalid_input",
      "Choose a data channel thread and a project channel.",
    );
  await ctx.db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, target.projectId))
    .for("no key update");
  let issue: Issue | undefined;
  const share = await postThread(ctx, {
    ...post,
    channelId,
    async onCreated(row) {
      issue = await designate(ctx, row.id, fields, true);
      await post.onCreated?.(row);
    },
  });
  if (!issue) {
    // A retry must not allocate a second number or reattach a detached Issue.
    const { row, project } = await issueContext(ctx, share.id);
    if (!row)
      throw new CommandError("conflict", "This share is not an Issue.", 409);
    issue = view(row, project.identifier);
  }
  return { share, issue };
}

function registerIssueActions(
  registry: Registry,
  mixedMergeBlock?: MixedMergeBlock,
) {
  for (const command of [c.attach, c.update, c.regenerateTitle]) {
    registry.onAgentAction(command.name, async (raw, ctx, mode) => {
      const { threadId } = command.input.parse(raw);
      const current = await requireThread(ctx, threadId);
      // An ancestor can be published independently of this Issue. Lock ancestors
      // in parent -> child order before this thread to match thread.publish.
      const ancestors = current.path.length
        ? await ctx.db
            .select({ private: threads.isPrivate })
            .from(threads)
            .where(inArray(threads.id, current.path))
            .orderBy(sql`cardinality(${threads.path})`, asc(threads.id))
            .for("share")
        : [];
      const submitted =
        command.name === c.update.name ? c.update.input.parse(raw) : undefined;
      const statusOnly =
        submitted?.status !== undefined &&
        submitted.title === undefined &&
        submitted.priority === undefined &&
        submitted.assigneeId === undefined &&
        submitted.dueDate === undefined;
      const { project, channel, row } = statusOnly
        ? await issueStatusContext(
            ctx,
            threadId,
            submitted.confirmMerges?.[0]?.pullId,
          )
        : await issueContext(ctx, threadId, true);
      // Do not expose a prior receipt once the target or its ancestry is inaccessible.
      const thread = await requireThread(
        ctx,
        threadId,
        command.name === c.regenerateTitle.name
          ? "read"
          : statusOnly
            ? "data-only"
            : "write",
      );
      if (thread.deletedAt) return missing();
      const requiresApproval =
        !thread.isPrivate && !ancestors.some((a) => a.private);
      const target = {
        projectId: project.id,
        threadId,
        channelId: thread.channelId,
      };
      if (mode === "replay") return { requiresApproval, effect: target };
      const before = row ? issueFields.parse(row) : null;
      if (command.name === c.regenerateTitle.name) {
        if (!before) return missing();
        const source = await issuePrompt(ctx, thread, true, ["title"]);
        return {
          requiresApproval,
          effect: {
            ...target,
            before: before.title,
            sourceHash: createHash("sha256")
              .update(JSON.stringify(source))
              .digest("hex"),
          },
        };
      }
      let after: IssueProperties;
      let generate: IssueGenerationField[] = [];
      let cancelGeneration: IssueGenerationField[] = [];
      let assigned: string | null = null;
      let readyPulls: DelegatedPullEffects["readyPulls"] = [];
      let mergePulls: DelegatedPullEffects["mergePulls"] = [];
      let closePulls: DelegatedPullEffects["closePulls"] = [];
      let twoSteps = false;
      if (command.name === c.attach.name) {
        const fields = c.attach.input.parse(raw);
        if (before) after = before;
        else {
          const plan = await designationValues(
            ctx,
            thread,
            project.id,
            channel.type,
            fields,
            true,
          );
          after = plan.values;
          generate = plan.missingFields;
        }
      } else {
        if (!before) return missing();
        const parsedUpdate = c.update.input.parse(raw);
        const changes = issueFields.partial().parse(raw);
        after = { ...before, ...changes };
        const [job] = await ctx.db
          .select({ fields: issueGenerationJobs.fields })
          .from(issueGenerationJobs)
          .where(eq(issueGenerationJobs.threadId, threadId));
        cancelGeneration =
          job?.fields.filter((key) => changes[key] !== undefined) ?? [];
        if (changes.assigneeId && changes.assigneeId !== before.assigneeId) {
          await validateAssignee(ctx, project.id, changes.assigneeId);
          assigned = changes.assigneeId;
        }
        if (parsedUpdate.issueOnly) {
          await requireIssueOnly(ctx, threadId, changes.status);
        } else {
          const pullEffects = await delegatedPullEffects(
            ctx,
            threadId,
            project,
            changes.status,
            parsedUpdate.confirmMerges,
            mixedMergeBlock,
          );
          readyPulls = pullEffects.readyPulls;
          mergePulls = pullEffects.mergePulls;
          closePulls = pullEffects.closePulls;
          twoSteps = pullEffects.twoSteps;
        }
      }
      return {
        requiresApproval,
        twoSteps,
        effect: {
          ...target,
          source: thread.body,
          before,
          after,
          generate,
          cancelGeneration,
          readyPulls,
          ...(mergePulls.length > 0 && { mergePulls }),
          ...(closePulls.length > 0 && { closePulls }),
          followAssignee: requiresApproval ? assigned : null,
          notifyAssignee:
            requiresApproval &&
            assigned &&
            assigned !== ctx.actor.memberId &&
            (await findThread(
              { ...ctx, actor: { ...ctx.actor, memberId: assigned } },
              threadId,
            ))
              ? assigned
              : null,
        },
      };
    });
  }
}

export function registerIssues(
  registry: Registry,
  activeRuntime?: () => QueryRuntime | undefined,
  sqlAvailable?: () => Promise<boolean>,
  mixedMergeBlock?: MixedMergeBlock,
) {
  registerIssueActions(registry, mixedMergeBlock);
  registry.register(c.forBranch, async ({ projectId, branch }, ctx) => {
    const project = await requireProject(ctx, projectId);
    const [row] = await ctx.db
      .select({
        ...getTableColumns(projectIssues),
        isPrivate: threads.isPrivate,
      })
      .from(projectIssues)
      .innerJoin(threads, eq(threads.id, projectIssues.threadId))
      .where(
        and(
          eq(projectIssues.projectId, projectId),
          eq(projectIssues.branch, branch),
          visiblePost(ctx.actor.memberId),
          isNull(threads.deletedAt),
        ),
      );
    return row
      ? { ...view(row, project.identifier), isPrivate: row.isPrivate }
      : null;
  });
  registry.register(
    c.create,
    async (input, ctx) => (await createIssue(ctx, input)).issue,
  );
  registry.register(c.attach, ({ threadId, ...fields }, ctx) =>
    designate(ctx, threadId, fields, true),
  );
  registry.register(c.get, async (input, ctx) => {
    const threadId = await issueThreadId(ctx, input);
    const { row, project, thread } = await issueContext(ctx, threadId, false, {
      excludePrivateThreads: input.excludePrivateThreads,
    });
    if (thread.deletedAt) return missing();
    const hasPullRequests = await hasPullThread(ctx, threadId);
    const dataPulls = hasPullRequests
      ? await standaloneIssuePulls(ctx, [threadId], false)
      : [];
    const active = dataPulls.find(
      (p) => p.state === "open" || p.state === "draft",
    );
    const reopenable =
      row?.status === "closed" && dataPulls.some((p) => p.state === "closed");
    return {
      ...view(row ?? missing(), project.identifier),
      isPrivate: thread.isPrivate,
      hasPullRequests,
      ...((active || reopenable) && { hasStandaloneDataPull: true }),
      ...(active &&
        (active.state === "open" || active.state === "draft") && {
          pullRequest: active.state,
        }),
      canRemove:
        !ctx.actor.agentId &&
        !project.archived &&
        project.access === "granted" &&
        mayRemoveDesignation(
          project.role,
          thread.authorId,
          ctx.actor.memberId,
        ) &&
        !hasPullRequests,
    };
  });
  registry.register(c.regenerateTitle, async ({ threadId }, ctx) => {
    const { project, channel, row } = await issueContext(ctx, threadId, true);
    if (!row) return missing();
    const thread = await requireThread(ctx, threadId);
    if (thread.deletedAt) return missing();
    const job = {
      memberId: ctx.actor.memberId,
      fields: ["title" as const],
      ...(await issuePrompt(ctx, thread, true, ["title"])),
      deadline: new Date(Date.now() + 20_000),
      nextAttempt: new Date(),
      waitAfterSequence: null,
      attempt: null,
    };
    // The old attempt cannot finish against the replacement. An Issue update
    // takes the same locks and removes title from the job when a person edits it.
    await ctx.db
      .insert(issueGenerationJobs)
      .values({ threadId, ...job })
      .onConflictDoUpdate({ target: issueGenerationJobs.threadId, set: job });
    const [updated] = await ctx.db
      .update(projectIssues)
      .set({ titlePending: true })
      .where(eq(projectIssues.threadId, threadId))
      .returning();
    await emitIssue(ctx, threadId, channel.id);
    return view(updated ?? missing(), project.identifier);
  });
  registry.register(
    c.update,
    async (
      { threadId, issueOnly, requestId, confirmMerges, ...changes },
      ctx,
    ) => {
      if (issueOnly && (requestId || confirmMerges))
        throw new CommandError(
          "invalid_input",
          "An issue-only edit cannot confirm a merge.",
        );
      const statusOnly =
        changes.status !== undefined && Object.keys(changes).length === 1;
      const { project, thread, row } = statusOnly
        ? await issueStatusContext(
            ctx,
            threadId,
            changes.status === "completed" && requestId
              ? confirmMerges?.[0]?.pullId
              : undefined,
          )
        : await issueContext(ctx, threadId, true);
      if (!row) return missing();
      let inputHash: string | undefined;
      if (requestId) {
        if (changes.status !== "completed" || !confirmMerges?.length)
          throw new CommandError(
            "invalid_input",
            "A completion request must confirm its pull request.",
          );
        inputHash = createHash("sha256")
          .update(JSON.stringify({ confirmMerges, changes }))
          .digest("hex");
        // Bind a request ID before contacting GitHub, even across different issues.
        await ctx.db.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${requestId}, 931))`,
        );
        const [receipt] = await ctx.db
          .select()
          .from(issueCompletionReceipts)
          .where(eq(issueCompletionReceipts.requestId, requestId));
        if (receipt) {
          if (
            receipt.memberId !== ctx.actor.memberId ||
            receipt.issueId !== threadId ||
            receipt.inputHash !== inputHash
          )
            throw new CommandError(
              "conflict",
              "This request ID belongs to another completion.",
              409,
            );
          for (const { pullId } of confirmMerges)
            await requireThread(ctx, pullId);
          return c.update.output.parse(receipt.result);
        }
      }
      if (!Object.keys(changes).length) return view(row, project.identifier);
      if (changes.assigneeId && changes.assigneeId !== row.assigneeId) {
        await validateAssignee(ctx, project.id, changes.assigneeId);
      }
      if (issueOnly) {
        await requireIssueOnly(ctx, threadId, changes.status);
      } else {
        await applyIssueChange(
          ctx,
          threadId,
          project,
          thread.channelId,
          changes,
          confirmMerges,
          requestId,
          activeRuntime?.(),
          sqlAvailable,
          mixedMergeBlock,
        );
      }
      const [next] = await ctx.db
        .update(projectIssues)
        .set({
          ...changes,
          ...(changes.title !== undefined
            ? { titleSource: "manual" as const, titlePending: false }
            : {}),
          endedAt:
            changes.status && changes.status !== row.status
              ? ended(changes.status)
                ? new Date().toISOString()
                : null
              : row.endedAt,
        })
        .where(eq(projectIssues.threadId, threadId))
        .returning();
      const [job] = await ctx.db
        .select({ fields: issueGenerationJobs.fields })
        .from(issueGenerationJobs)
        .where(eq(issueGenerationJobs.threadId, threadId))
        .for("update");
      if (job) {
        const fields = job.fields.filter((key) => changes[key] === undefined);
        if (!fields.length)
          await ctx.db
            .delete(issueGenerationJobs)
            .where(eq(issueGenerationJobs.threadId, threadId));
        else if (fields.length !== job.fields.length)
          await ctx.db
            .update(issueGenerationJobs)
            .set({ fields })
            .where(eq(issueGenerationJobs.threadId, threadId));
      }
      if (changes.assigneeId && changes.assigneeId !== row.assigneeId)
        await followAssignment(ctx, thread, changes.assigneeId);
      if (changes.status && changes.status !== row.status) {
        // A merge this completion ran already told its followers (05 ST-07).
        const pulls = [
          ...(await ctx.db
            .select({ id: projectPulls.threadId })
            .from(projectPulls)
            .where(eq(projectPulls.issueId, threadId))),
          ...(await ctx.db
            .select({ id: dataOnlyPulls.threadId })
            .from(dataOnlyPulls)
            .where(eq(dataOnlyPulls.issueId, threadId))),
        ];
        await notifyIssueStatus(ctx, threadId, changes.status, {
          eventThreads: pulls.map((pull) => pull.id),
        });
      }
      await emitIssue(ctx, threadId, thread.channelId);
      const result = view(next ?? missing(), project.identifier);
      if (requestId && inputHash) {
        const snapshot = c.update.output.parse(result);
        await ctx.db.insert(issueCompletionReceipts).values({
          requestId,
          issueId: threadId,
          memberId: ctx.actor.memberId,
          inputHash,
          result: snapshot,
        });
        return snapshot;
      }
      return result;
    },
  );
  registry.register(c.remove, async ({ threadId }, ctx) => {
    const { thread, project, row } = await issueContext(ctx, threadId, true);
    if (!row) return missing();
    if (
      !mayRemoveDesignation(project.role, thread.authorId, ctx.actor.memberId)
    )
      throw new CommandError(
        "forbidden",
        "Only the author or project administrators can remove the issue.",
        403,
      );
    if (await hasPullThread(ctx, threadId))
      throw new CommandError(
        "issue_has_pull_requests",
        "Close this issue instead.",
        409,
      );
    await ctx.db
      .delete(projectIssues)
      .where(eq(projectIssues.threadId, threadId));
    await emitIssue(ctx, threadId, thread.channelId, "projects.issue.removed");
    return c.remove.output.parse({ ok: true });
  });
  registry.register(
    c.list,
    async (
      {
        projectId,
        ancestorId,
        mine,
        status,
        open,
        order,
        offset,
        limit,
        assigneeId,
        cursor,
        includeCounts,
        excludePrivateThreads,
      },
      ctx,
    ) => {
      if (projectId) await requireProject(ctx, projectId);
      if (ancestorId) await readThread(ctx, ancestorId, excludePrivateThreads);
      const membership = and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, ctx.actor.memberId),
      );
      const visible = and(
        eq(projects.workspaceId, ctx.actor.workspaceId),
        or(
          and(eq(projects.archived, false), eq(projects.visibility, "public")),
          isNotNull(projectMembers.userId),
        ),
        visiblePost(ctx.actor.memberId),
        sharedBranch(excludePrivateThreads),
        isNull(threads.deletedAt),
        ctx.pluginPosts,
        mine
          ? and(
              eq(projectIssues.assigneeId, ctx.actor.memberId),
              isNotNull(projectMembers.userId),
              eq(projects.archived, false),
            )
          : undefined,
        projectId ? eq(projects.id, projectId) : undefined,
        ancestorId ? sql`${ancestorId} = any(${threads.path})` : undefined,
        assigneeId === null
          ? isNull(projectIssues.assigneeId)
          : assigneeId === undefined
            ? undefined
            : eq(projectIssues.assigneeId, assigneeId),
      );
      // Use PostgreSQL's exact timestamp precision and retain the boundary
      // values even when the issue at the end of the page has moved or gone.
      const grouped = !!status && order !== "recent" && !ancestorId;
      const doneGroup = grouped && ended(status);
      const due = sql`coalesce(${projectIssues.dueDate}, 'infinity')`;
      const priority = sql`array_position(array['high','medium','low','none'],${projectIssues.priority})`;
      const posted = sql`coalesce(${threads.publishedAt}, ${projectIssues.createdAt})`;
      const orderedAt = sql`-extract(epoch from ${doneGroup ? projectIssues.endedAt : posted})`;
      const time = sql`coalesce(${orderedAt}, 'Infinity'::numeric)`;
      const cursorTime = cursor?.time ?? "Infinity";
      const after = cursor
        ? doneGroup
          ? sql`(${time}, ${projectIssues.threadId}) >
              (${cursorTime}::numeric, ${cursor.threadId})`
          : sql`(${due}, ${priority}, ${time}, ${projectIssues.threadId}) >
              (${cursor.dueDate ?? "infinity"}, array_position(array['high','medium','low','none'], ${cursor.priority}), ${cursorTime}::numeric, ${cursor.threadId})`
        : undefined;
      const rows = await ctx.db
        .select({
          ...getTableColumns(projectIssues),
          prefix: projects.identifier,
          isPrivate: threads.isPrivate,
          time: sql<string | null>`(${orderedAt})::text`,
        })
        .from(projectIssues)
        .innerJoin(projects, eq(projectIssues.projectId, projects.id))
        .innerJoin(threads, eq(projectIssues.threadId, threads.id))
        .leftJoin(projectMembers, membership)
        .where(
          and(
            visible,
            status ? eq(projectIssues.status, status) : undefined,
            open
              ? notInArray(projectIssues.status, ["completed", "closed"])
              : undefined,
            after,
          ),
        )
        .orderBy(
          ...(grouped
            ? [...(doneGroup ? [] : [due, priority]), time]
            : [
                ...(order === "recent"
                  ? [
                      sql`greatest(${threads.createdAt}, ${threads.publishedAt}, ${threads.editedAt}) desc`,
                    ]
                  : []),
                // Descendant lists combine both Done statuses.
                ancestorId
                  ? sql`array_position(array['need_review','in_progress','todo','backlog'],${projectIssues.status}) asc nulls last`
                  : sql`array_position(array['need_review','in_progress','todo','backlog','completed','closed'],${projectIssues.status})`,
                sql`${projectIssues.endedAt} desc nulls last`,
                asc(projectIssues.dueDate),
                priority,
                sql`${posted} desc`,
              ]),
          asc(projectIssues.threadId),
        )
        .offset(offset)
        .limit(limit + 1);
      const counts = includeCounts
        ? (
            await ctx.db
              .select({ status: projectIssues.status, total: count() })
              .from(projectIssues)
              .innerJoin(projects, eq(projectIssues.projectId, projects.id))
              .innerJoin(threads, eq(projectIssues.threadId, threads.id))
              .leftJoin(projectMembers, membership)
              .where(visible)
              .groupBy(projectIssues.status)
          ).reduce(
            (totals, row) => {
              totals[ended(row.status) ? "done" : "open"] += row.total;
              return totals;
            },
            { open: 0, done: 0 },
          )
        : undefined;
      const page = rows.slice(0, limit);
      const openIds = page
        .filter((row) => !ended(row.status))
        .map((row) => row.threadId);
      const allIds = page.map((row) => row.threadId);
      const [summaries, pullStages, dataStages] = await Promise.all([
        openIds.length
          ? issueReviewSummaries(ctx, openIds)
          : Promise.resolve(undefined),
        allIds.length
          ? ctx.db
              .select({
                issueId: projectPulls.issueId,
                state: projectPulls.state,
              })
              .from(projectPulls)
              .innerJoin(threads, eq(threads.id, projectPulls.threadId))
              .where(
                and(
                  inArray(projectPulls.issueId, allIds),
                  inArray(projectPulls.state, ["draft", "open", "merged"]),
                  eq(threads.parentThreadId, projectPulls.issueId),
                  eq(threads.type, "pr"),
                  eq(threads.isPrivate, false),
                  isNull(threads.deletedAt),
                  visiblePost(ctx.actor.memberId),
                ),
              )
          : Promise.resolve([]),
        standaloneIssuePulls(ctx, allIds, false),
      ]);
      const standalone = new Set(
        dataStages
          .filter((p) => p.state === "draft" || p.state === "open")
          .map((p) => p.issueId),
      );
      const closedStandalone = new Set(
        dataStages.filter((p) => p.state === "closed").map((p) => p.issueId),
      );
      const stageByIssue = new Map<string, "draft" | "open" | "merged">();
      const stageRank = { merged: 1, draft: 2, open: 3 } as const;
      for (const pRow of [...pullStages, ...dataStages]) {
        if (
          pRow.state !== "draft" &&
          pRow.state !== "open" &&
          pRow.state !== "merged"
        )
          continue;
        const prev = stageByIssue.get(pRow.issueId);
        if (!prev || stageRank[pRow.state] > stageRank[prev])
          stageByIssue.set(pRow.issueId, pRow.state);
      }
      const last = page.at(-1);
      return {
        issues: page.map((row) => ({
          ...view(row, row.prefix),
          reviewSummary: summaries?.get(row.threadId),
          pullRequest: stageByIssue.get(row.threadId),
          ...((standalone.has(row.threadId) ||
            (row.status === "closed" &&
              closedStandalone.has(row.threadId))) && {
            hasStandaloneDataPull: true,
          }),
          isPrivate: row.isPrivate,
        })),
        hasMore: rows.length > limit,
        ...(grouped &&
          last &&
          rows.length > limit && {
            nextCursor: {
              status: last.status,
              threadId: last.threadId,
              dueDate: last.dueDate,
              priority: last.priority,
              time: last.time,
            },
          }),
        counts,
      };
    },
  );
  registry.register(c.branch, async ({ threadId }, ctx) => {
    const { thread, row, project } = await issueContext(ctx, threadId, true);
    if (!row) return missing();
    if (ended(row.status))
      throw new CommandError("issue_not_open", "Reopen the issue first.", 409);
    requireGithubRepository(project);
    const branch =
        row.branch ??
        issueBranch(issueIdentifier(project.identifier, row.number), row.title),
      token = await installationToken(await githubApp(ctx, project.repository));
    const base = `/repos/${project.repository}/git`;
    const ref = (name: string) =>
      `${base}/ref/heads/${name.split("/").map(encodeURIComponent).join("/")}`;
    try {
      await request(ref(branch), token);
    } catch (error) {
      if (!(error instanceof GithubError && error.upstreamStatus === 404))
        throw error;
      const tip = z
        .object({ object: z.object({ sha: z.string() }) })
        .parse(await request(ref(project.defaultBranch), token));
      try {
        await request(`${base}/refs`, token, "POST", {
          ref: `refs/heads/${branch}`,
          sha: tip.object.sha,
        });
      } catch (error) {
        if (!(error instanceof GithubError && error.upstreamStatus === 422))
          throw error;
        await request(ref(branch), token);
      }
    }
    if (row.branch !== branch) {
      await ctx.db
        .update(projectIssues)
        .set({ branch })
        .where(eq(projectIssues.threadId, threadId));
      await emitIssue(ctx, threadId, thread.channelId);
    }
    return view({ ...row, branch }, project.identifier);
  });
}
