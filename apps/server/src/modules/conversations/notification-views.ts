import { user } from "@work-system/db/schema/account";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import {
  attachmentRefs,
  attachments,
  type notifications,
  threadReactions,
  threads,
} from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import {
  projectIssues,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { firstLine } from "@work-system/markdown/first-line";
import {
  type ConversationNotificationEvent,
  notificationEvent,
  teamMention,
} from "@work-system/protocol/conversations";
import { githubAuthor } from "@work-system/protocol/github-author";
import { issueIdentifier } from "@work-system/protocol/projects";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { rewriteConversationLinksForPreview } from "../../agent-private-links.ts";
import { delegatedRead } from "../../delegated-posts.ts";
import type { CommandContext } from "../../registry.ts";
import {
  channelView,
  requireChannel,
  type Thread,
  visiblePost,
} from "./access.ts";
import { markdownText } from "./activity.ts";
import { cloudAgentAuthors } from "./cloud-agent-access.ts";
import { channelLocationLabel } from "./location.ts";
import type { InboxFilter } from "./scope.ts";
import { transcriptionReceipt } from "./transcript-views.ts";
import { threadViews } from "./views.ts";

type Note = typeof notifications.$inferSelect;
type Item = { note: Note; row: Thread };
// The GitHub account a PR or Issue notice's event came from (05 NT-10).
const noticeGithubActor = z.object({ githubActor: githubAuthor });
// Notices about a PR or Issue event, whose post author didn't act.
const eventNotices = new Set<Note["type"]>([
  "pr_activity",
  "review_requested",
  "issue_status_changed",
]);
const mentionData = z.object({
  team: teamMention.optional(),
  mentionOrigin: z.enum(["edit", "post"]).optional(),
});
// What a run notice says about its run, read leniently: a notice may carry a
// state this list doesn't name.
const runData = z.object({
  runId: z.uuid().optional(),
  sessionRequest: z.unknown().optional(),
});
export async function notificationViews(
  ctx: CommandContext,
  rows: Item[],
  filter?: InboxFilter,
) {
  const views = await threadViews(
    ctx,
    rows.map((item) => item.row),
    filter,
  );
  const viewsById = new Map(views.map((view) => [view.id, view]));
  const actors = await ctx.db
    .select({ id: user.id, name: user.name, avatar: user.image })
    .from(user)
    .where(
      inArray(
        user.id,
        rows.flatMap(({ note }) => (note.actorId ? [note.actorId] : [])),
      ),
    );
  const ids = rows.map((item) => item.row.id);
  const actingCloudAgents = await cloudAgentAuthors(
    ctx,
    rows.map(({ note }) => note.actorCloudAgentId),
  );
  const githubPulls = await ctx.db
    .select({
      id: projectPulls.threadId,
      title: projectPulls.title,
      state: projectPulls.state,
      issueId: projectPulls.issueId,
    })
    .from(projectPulls)
    .where(inArray(projectPulls.threadId, ids));
  const dataPulls = await ctx.db
    .select({
      id: dataOnlyPulls.threadId,
      title: dataOnlyPulls.title,
      state: dataOnlyPulls.state,
      issueId: dataOnlyPulls.issueId,
    })
    .from(dataOnlyPulls)
    .where(inArray(dataOnlyPulls.threadId, ids));
  const pullById = new Map<
    string,
    { id: string; title: string; state: string; issueId: string }
  >();
  for (const row of dataPulls) pullById.set(row.id, row);
  // File and mixed PRs keep their projectPulls row (including files_merged).
  for (const row of githubPulls) pullById.set(row.id, row);
  const pulls = [...pullById.values()];
  // 05 P-207: an Agent run names the thread it ran in: the Issue thread it ran
  // under, or else the original post. Its posts are read as the recipient sees
  // them now.
  // A run notice sits on the run's answer, or on the AI thread itself when
  // the run's session asks for input. The run's own thread is a side chat's
  // thread, not the post it hangs under. Older notices without a run name
  // the original post.
  const runEvents = rows.map(({ note }) =>
    note.type === "agent_run"
      ? (runData.safeParse(note.eventData).data ?? {})
      : undefined,
  );
  const runIds = runEvents.flatMap((event) =>
    event?.runId ? [event.runId] : [],
  );
  const runRows = runIds.length
    ? await ctx.db
        .select({ id: agentRuns.id, threadId: agentRuns.threadId })
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.workspaceId, ctx.actor.workspaceId),
            inArray(agentRuns.id, runIds),
          ),
        )
    : [];
  const runSpots = rows.map(({ row }, i) => {
    const event = runEvents[i];
    if (!event) return undefined;
    if (event.sessionRequest)
      return { threadId: row.id, above: [...row.path, row.id] };
    const run = runRows.find((r) => r.id === event.runId);
    return { threadId: run?.threadId ?? row.rootId, above: row.path };
  });
  const access = delegatedRead(ctx);
  await access?.check(
    runSpots.flatMap((spot) => (spot ? [spot.threadId] : [])),
  );
  const runThreads = await ctx.db
    .select({ id: threads.id, body: threads.body })
    .from(threads)
    .where(
      and(
        inArray(
          threads.id,
          runSpots.flatMap((spot) =>
            spot ? [spot.threadId, ...spot.above] : [],
          ),
        ),
        isNull(threads.deletedAt),
        access?.condition(),
        visiblePost(ctx.actor.memberId),
      ),
    );
  // 01 M-09: a run thread that starts with its own attachment is named by it.
  const attachmentPosts = runThreads
    .filter((r) => r.body.includes("attachment://"))
    .map((r) => r.id);
  const metadata = {
    id: attachments.id,
    name: attachments.name,
    preview: attachments.preview,
  };
  const ready = and(
    eq(attachments.workspaceId, ctx.actor.workspaceId),
    eq(attachments.ready, true),
  );
  const runFiles = attachmentPosts.length
    ? await ctx.db
        .select({ ...metadata, postId: attachments.threadId })
        .from(attachments)
        .where(and(ready, inArray(attachments.threadId, attachmentPosts)))
        .unionAll(
          ctx.db
            .select({ ...metadata, postId: attachmentRefs.postId })
            .from(attachmentRefs)
            .innerJoin(
              attachments,
              eq(attachments.id, attachmentRefs.attachmentId),
            )
            .where(and(ready, inArray(attachmentRefs.postId, attachmentPosts))),
        )
    : [];
  const fileKey = (postId: string | null, attachmentId: string) =>
    JSON.stringify([postId, attachmentId]);
  const runFileMap = new Map(
    runFiles.map((file) => [fileKey(file.postId, file.id), file]),
  );
  const issueRows = await ctx.db
    .select()
    .from(projectIssues)
    .where(
      inArray(projectIssues.threadId, [
        ...ids,
        ...pulls.map((p) => p.issueId),
        ...runThreads.map((r) => r.id),
      ]),
    );
  // The Issue's pull request stage, as the Issue item shows it (05 P-191,
  // 03 Issue status icons): the stage that goes with the Issue's status
  // first, then the active draft or open PR, then a merged one.
  const issueGithubPulls = await ctx.db
    .select({
      id: projectPulls.threadId,
      issueId: projectPulls.issueId,
      state: projectPulls.state,
    })
    .from(projectPulls)
    .innerJoin(threads, eq(threads.id, projectPulls.threadId))
    .where(
      and(
        inArray(
          projectPulls.issueId,
          issueRows.map((i) => i.threadId),
        ),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
      ),
    )
    .orderBy(desc(projectPulls.updatedAt));
  const issueGithubIds = new Set(issueGithubPulls.map((p) => p.id));
  const issueDataPulls = await ctx.db
    .select({
      id: dataOnlyPulls.threadId,
      issueId: dataOnlyPulls.issueId,
      state: dataOnlyPulls.state,
    })
    .from(dataOnlyPulls)
    .innerJoin(threads, eq(threads.id, dataOnlyPulls.threadId))
    .where(
      and(
        inArray(
          dataOnlyPulls.issueId,
          issueRows.map((i) => i.threadId),
        ),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
      ),
    )
    .orderBy(desc(threads.createdAt));
  const issuePulls = [
    ...issueGithubPulls,
    ...issueDataPulls.filter((p) => !issueGithubIds.has(p.id)),
  ];
  const pullStage = (
    issueId: string,
    status: string,
  ): "draft" | "open" | "merged" | undefined => {
    const own = issuePulls.filter((p) => p.issueId === issueId);
    const matching = {
      in_progress: "draft",
      need_review: "open",
      completed: "merged",
    }[status];
    if (own.some((p) => p.state === matching))
      return matching === "draft" || matching === "open" ? matching : "merged";
    const active = own.find((p) => p.state === "draft" || p.state === "open");
    if (active) return active.state === "draft" ? "draft" : "open";
    return own.some((p) => p.state === "merged") ? "merged" : undefined;
  };
  const reactors = await ctx.db
    .selectDistinct({
      id: threadReactions.userId,
      threadId: threadReactions.threadId,
    })
    .from(threadReactions)
    .where(
      inArray(
        threadReactions.threadId,
        rows.filter((r) => r.note.type === "reaction").map((r) => r.row.id),
      ),
    );
  const rooms = new Map<string, Awaited<ReturnType<typeof channelView>>>();
  for (const id of new Set(rows.map((item) => item.row.channelId)))
    rooms.set(id, await channelView(ctx, await requireChannel(ctx, id)));
  const projectRows = await ctx.db
    .select({
      id: projects.id,
      name: projects.name,
      identifier: projects.identifier,
    })
    .from(projects)
    .where(
      and(
        eq(projects.workspaceId, ctx.actor.workspaceId),
        inArray(
          projects.id,
          [...rooms.values()].flatMap((r) =>
            r.projectId ? [r.projectId] : [],
          ),
        ),
      ),
    );
  const locations = new Map<string, string>();
  for (const room of rooms.values()) {
    const project = projectRows.find((p) => p.id === room.projectId);
    locations.set(
      room.id,
      await channelLocationLabel(ctx, room, room.name, project?.name),
    );
  }
  const found = [];
  // 01 D-45, 05 SR-07: hide a conversation link as plain-text previews do
  // before a body becomes plain text.
  const previews = await rewriteConversationLinksForPreview(ctx, [
    ...rows.map((item) => item.row.body),
    ...runThreads.map((r) => r.body),
  ]);
  const shown = (body: string) => previews.get(body) ?? body;
  for (const [i, { note, row }] of rows.entries()) {
    const thread = viewsById.get(row.id),
      room = rooms.get(row.channelId);
    if (!thread || !room) continue;
    const project = projectRows.find((p) => p.id === room.projectId);
    const location = locations.get(room.id) ?? room.name;
    const github =
      note.actorId === null
        ? (noticeGithubActor.safeParse(note.eventData).data?.githubActor ??
          (eventNotices.has(note.type) ? null : row.githubAuthor))
        : null;
    const actor = actors.find((a) => a.id === note.actorId) ?? {
      id: note.actorId,
      name: github?.login ?? note.actorId ?? "GitHub",
      avatar: github?.avatarUrl ?? null,
      github,
    };
    const pull = pulls.find((p) => p.id === row.id);
    const isRun = note.type === "agent_run";
    const spot = runSpots[i];
    const runThread = spot
      ? runThreads.find((r) => r.id === spot.threadId)
      : undefined;
    // A run's Issue is the nearest Issue thread above its answer that the
    // recipient can see now.
    const runIssueId = spot?.above.findLast(
      (id) =>
        runThreads.some((r) => r.id === id) &&
        issueRows.some((i) => i.threadId === id),
    );
    const issueThreadId = isRun ? runIssueId : (pull?.issueId ?? thread.id);
    const issueRow = issueRows.find((i) => i.threadId === issueThreadId);
    const issue =
      issueRow &&
      project &&
      issueRow.projectId === room.projectId &&
      (!pull || row.path.includes(issueRow.threadId))
        ? {
            id: issueRow.threadId,
            identifier: issueIdentifier(project.identifier, issueRow.number),
            title: issueRow.title,
            status: issueRow.status,
            pullRequest: pullStage(issueRow.threadId, issueRow.status),
          }
        : null;
    let threadFirstLine: string | undefined;
    if (runThread && !issue) {
      access?.record(runThread.id, runThread.body);
      // The first line, the way 01 M-09 names a thread.
      const line = firstLine(shown(runThread.body), (id) =>
        runFileMap.get(fileKey(runThread.id, id)),
      );
      if (line) threadFirstLine = line;
    }
    const stored = notificationEvent.safeParse(note.eventData);
    let event: ConversationNotificationEvent | null = stored.success
      ? stored.data
      : null;
    // Location labels and names always reflect the current recipient's view.
    switch (note.type) {
      case "mention": {
        const parsed = mentionData.safeParse(note.eventData).data;
        const team = parsed?.team;
        const edit =
          parsed?.mentionOrigin === "edit" ||
          (parsed?.mentionOrigin === undefined && row.editedAt !== null);
        event = {
          type: "mention",
          location,
          ...(team && { team }),
          ...(edit && { origin: "edit" as const }),
        };
        break;
      }
      case "share":
      case "channel_thread":
        event = { type: note.type, location };
        break;
      case "dm":
        event = {
          type: "dm",
          location: room.type === "group_dm" ? location : undefined,
        };
        break;
      case "reply":
      case "thread_activity":
        event = {
          type: note.type,
          pullRequestFor: pull ? issue?.identifier : undefined,
        };
        break;
      case "review_requested":
        event = { type: note.type };
        break;
      case "issue_assigned":
        if (issue) event = { type: note.type, issueId: issue.identifier };
        break;
      case "issue_status_changed":
        if (!event && issue)
          event = {
            type: note.type,
            issueId: issue.identifier,
            status: note.detail || issue.status,
          };
        break;
      case "reaction": {
        const r = reactors.filter((person) => person.threadId === row.id);
        event = {
          type: note.type,
          emoji: note.detail,
          others: Math.max(
            0,
            r.filter((v) => v.id !== row.authorId).length - 1,
          ),
        };
        break;
      }
      case "pr_reviewed":
      case "pr_activity":
      case "agent_run": {
        if (!event) {
          const legacy = notificationEvent.safeParse({
            type: note.type,
            result: note.detail,
            activity: note.detail,
            state: note.detail,
          });
          if (legacy.success) event = legacy.data;
        }
        break;
      }
    }
    // The cloud Agent that acted, named by its current alias (01 T-07): the
    // one recorded on the notice, or for older notices the post's own Agent.
    const acting = note.actorCloudAgentId
      ? actingCloudAgents(note.actorCloudAgentId, note.actorAgent)
      : note.actorAgent && note.actorId === row.authorId
        ? {
            authorAgent: thread.authorAgent,
            authorCloudAgent: thread.authorCloudAgent,
          }
        : null;
    const cloudAgent = acting?.authorCloudAgent ?? null;
    const activityId =
      note.type === "pr_activity" &&
      typeof note.eventData?.activityId === "string" &&
      note.eventData.activityId.length > 0
        ? note.eventData.activityId
        : undefined;
    found.push({
      ...note,
      actor: {
        ...actor,
        agent: acting && cloudAgent ? acting.authorAgent : note.actorAgent,
        cloudAgent,
      },
      thread,
      issue,
      ...(threadFirstLine && { threadFirstLine }),
      pull: pull ?? null,
      location,
      channelType: room.type,
      event,
      ...(activityId && { activityId }),
      excerpt: thread.transcription
        ? transcriptionReceipt
        : note.type === "pr_activity" && pull
          ? pull.title
          : markdownText(shown(row.body)).text.trim().slice(0, 500),
    });
  }
  return found;
}
