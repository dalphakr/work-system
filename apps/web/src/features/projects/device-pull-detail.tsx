import {
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { firstLine } from "@work-system/markdown/first-line";
import {
  type ConversationThread,
  conversationCommands,
} from "@work-system/protocol/conversations";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import {
  privateReviewCommands,
  projectCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { DataChanges } from "@work-system/ui/patterns/pr/data-changes";
import { MergeFailure } from "@work-system/ui/patterns/pr/merge-button";
import { PRPost } from "@work-system/ui/patterns/pr/pr-post";
import type {
  PullRequestSection,
  PullRequestState,
} from "@work-system/ui/patterns/pr/pr-types";
import { DataDiff } from "@work-system/ui/patterns/structured-data/data-diff";
import { ThreadFileList } from "@work-system/ui/patterns/thread/thread-file-list";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { ThreadScreen } from "@work-system/ui/screens/thread/thread-screen";
import {
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  ListTodoIcon,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { failureText } from "../../action-failure";
import { CommandError, refusedInput } from "../../api";
import type { ScreenProps } from "../../feature";
import { isIPad } from "../../ipad/platform";
import { LoadErrorEmpty, LoadErrorLine } from "../../load-error";
import { readStorageJson, removeStorage, writeStorage } from "../../storage";
import { createUuid } from "../../uuid";
import { usePeople } from "../conversations/data";
import { PostedConversationBody } from "../conversations/posted-conversation-body";
import type { PostedDropdownSelection } from "../conversations/posted-query-markdown";
import { PostedReactionButtons } from "../conversations/posted-thread-actions";
import type { Selected as ThreadMenuSelected } from "../conversations/thread-menu";
import { DefinitionYamlDiff } from "../structured-data/definition-diff";
import { RetainedValues } from "../structured-data/retained-values";
import { threadTimestamp } from "../timestamps";
import {
  type Connection,
  projectKey,
  retryBusyDataCommand,
  useAction,
  useData,
} from "./data";
import { dataMergeBlock, dataStatusBlock } from "./data-apply";
import { dataChangeRows } from "./data-change-rows";
import {
  DataPullConflictRow,
  type PullConflict,
  type PullConflictChoice,
} from "./data-pull-conflict-row";
import {
  type DataPullDiffAddress,
  dataPullDiffAddress,
  dataPullDiffs,
  fetchDataPullDiffPage,
  markRecordingAgents,
  recordingAgentNames,
} from "./data-pull-diff";
import { useDataPullReviewers } from "./data-pull-reviewers";
import {
  type CommentAnchor,
  DataReviewCommentInput,
  displayValue,
  draftDataComment,
  PendingDataComment,
} from "./data-review-comments";
import { DataUpdateActivity } from "./data-update-activity";
import {
  DataVersionActions,
  type useDataVersionAction,
} from "./data-version-actions";
import { projectAuthor } from "./github-author";
import {
  InsertConflictTarget,
  type InsertTarget,
} from "./insert-conflict-target";
import { refreshProjectChanges } from "./live";
import { PrivateReviewRow } from "./private-review";
import { PullDatabaseSummary } from "./pull-database-summary";
import { ReviewComposer } from "./review-composer";
import {
  DataDiffNote,
  ReviewDataContent,
  reviewDataNotes,
} from "./review-data-context";
import { ReviewParentPosts } from "./review-file-body";
import { ReviewMenu } from "./review-menu";
import { PullShares } from "./shares";
import { TabletReview, useTabletOnline } from "./tablet-review";
import { type DataDiffJump, useDataDiffJump } from "./use-data-diff-jump";

// Old servers enforce strict input objects for both queries.
function lacksConflictInput(error: unknown) {
  return (
    error instanceof CommandError &&
    error.status === 400 &&
    error.code === "invalid_input" &&
    /^Unrecognized keys?: (?:"includeReviewState", )?"includeConflicts"$/.test(
      refusedInput(error),
    )
  );
}

/**
 * The data-only pull request's summary with its original conflicts and review
 * state. Reviews reads the same query so both share one check (08 DR-12).
 */
export function dataOnlyStatusQuery(p: Connection, pullId: string) {
  const input = {
    pullRequestId: pullId,
    includeReviewState: true,
    includeConflicts: true,
  } as const;
  return queryOptions({
    queryKey: [...projectKey(p), dataPullCommands.get.name, input],
    queryFn: ({ signal }) => p.command(dataPullCommands.get, input, signal),
    retry: retryBusyDataCommand,
  });
}

const inlineReviewDraft = z.object({
  rdb: z.uuid(),
  targetId: z.string(),
  version: z.int().positive(),
  anchor: draftDataComment.shape.data_anchor,
  body: z.string(),
});
type InlineReviewDraft = z.output<typeof inlineReviewDraft>;

const dataOnlyReviewDraft = z
  .object({
    id: z.uuid(),
    body: z.string(),
    isPrivate: z.boolean(),
    decision: z.object({
      verdict: z.enum(["approve", "request_changes", "comment"]),
      version: z.int().positive(),
    }),
    notes: z.array(draftDataComment.omit({ head: true })),
    editing: inlineReviewDraft,
  })
  .partial();

export function DataPullThread({
  section,
  setSection,
  checkingAccess,
  onAddReaction,
  onSelectPost,
  reactionDialog,
  p,
  pullId,
  dropdownSelection,
  thread,
  parents,
  person,
  membersLoadState,
  onRetryMembers,
  selected,
  select,
  failure,
  setFailure,
  versionAction,
}: {
  section: PullRequestSection;
  setSection: (next: PullRequestSection) => void;
  checkingAccess: boolean;
  onAddReaction: () => void;
  onSelectPost: (selection: ThreadMenuSelected) => void;
  reactionDialog: ReactNode;
  p: ScreenProps;
  pullId: string;
  dropdownSelection: PostedDropdownSelection;
  thread: ConversationThread;
  parents: readonly ConversationThread[];
  person: (id: string) => ThreadPerson;
  membersLoadState?: "loading" | "error";
  onRetryMembers?: () => void;
  selected: string;
  select: (target: string) => void;
  failure: string;
  setFailure: (message: string) => void;
  versionAction: ReturnType<typeof useDataVersionAction>;
}) {
  const dataJump = useDataDiffJump(section === "diff");
  const { body } = thread;
  const people = usePeople(p);
  const client = useQueryClient();
  const conflicts = useQuery(dataOnlyStatusQuery(p, pullId));
  const legacyConflicts = lacksConflictInput(conflicts.error);
  const current = useData(
    p,
    dataPullCommands.get,
    {
      pullRequestId: pullId,
      includeReviewState: true,
    },
    legacyConflicts,
  );
  const legacyInput =
    current.error instanceof CommandError &&
    current.error.code === "invalid_input" &&
    current.error.status === 400;
  const previous = useData(
    p,
    dataPullCommands.get,
    { pullRequestId: pullId },
    legacyInput,
  );
  const summary = legacyConflicts
    ? legacyInput
      ? previous
      : current
    : conflicts;
  const refresh = () => refreshProjectChanges(client, projectKey(p));
  const check = useMutation({
    mutationFn: async () => {
      if (legacyConflicts) {
        await summary.refetch();
        return;
      }
      const { queryKey } = dataOnlyStatusQuery(p, pullId);
      const previous = client.getQueryState(queryKey);
      const next = await p.command(dataPullCommands.get, {
        pullRequestId: pullId,
        includeReviewState: true,
        includeConflicts: true,
      });
      // An event-driven access or version refresh takes precedence.
      if (
        client.getQueryState(queryKey) === previous &&
        previous?.data?.dataVersion === next.dataVersion
      )
        client.setQueryData(queryKey, next);
      else await client.invalidateQueries({ queryKey });
    },
    onError: () => summary.refetch(),
  });
  const draftKey = JSON.stringify([
    "data-review-draft",
    p.session.workspace.id,
    p.session.member.id,
    pullId,
  ]);
  const [draft] = useState(
    () => dataOnlyReviewDraft.safeParse(readStorageJson(draftKey)).data ?? {},
  );
  const [reviewBody, setReviewBody] = useState(draft.body ?? "");
  const online = useTabletOnline(isIPad());
  const [reviewId, setReviewId] = useState(() => draft.id ?? createUuid());
  const [isPrivate, setIsPrivate] = useState(draft.isPrivate ?? false);
  const [decision, setDecision] = useState(draft.decision);
  // A data-only pull request has no Git head, so its notes bind a data version.
  const [dataNotes, setDataNotes] = useState(draft.notes ?? []);
  const [editing, setEditing] = useState(draft.editing);
  const hasDraft = useRef(Boolean(Object.keys(draft).length));
  useEffect(() => {
    const raw = editing?.body.trim() ? editing : undefined;
    if (reviewBody || isPrivate || decision || dataNotes.length || raw) {
      writeStorage(
        draftKey,
        JSON.stringify({
          id: reviewId,
          body: reviewBody,
          isPrivate,
          decision,
          notes: dataNotes,
          editing: raw,
        }),
      );
      hasDraft.current = true;
    } else if (hasDraft.current) {
      removeStorage(draftKey);
      hasDraft.current = false;
    }
  }, [draftKey, reviewId, reviewBody, isPrivate, decision, dataNotes, editing]);
  const submit = useAction(p, retryBusyDataCommand, refresh);
  const replies = useData(p, conversationCommands.listReplies, {
    threadId: pullId,
  });
  // Servers without data review comments on data-only pulls show none.
  const contextual = useData(p, dataPullCommands.reviewComments, {
    pullRequestId: pullId,
    includeDataContext: true,
  });
  const lacksContext =
    contextual.error instanceof CommandError &&
    contextual.error.status === 400 &&
    contextual.error.code === "invalid_input" &&
    refusedInput(contextual.error) === 'Unrecognized key: "includeDataContext"';
  const legacyComments = useData(
    p,
    dataPullCommands.reviewComments,
    {
      pullRequestId: pullId,
    },
    lacksContext,
  );
  const savedComments = lacksContext ? legacyComments : contextual;
  const files = useData(p, conversationCommands.listFiles, {
    threadId: pullId,
  });
  const channel = useData(p, conversationCommands.getChannel, {
    channelId: thread.channelId,
  });
  const project = useData(
    p,
    projectCommands.get,
    { projectId: channel.data?.projectId ?? "" },
    !!channel.data?.projectId,
  );
  // A data-only pull request has no repository. The server checks data
  // access, so a member without a repository grant still sees their drafts.
  const privateReviews = useData(
    p,
    privateReviewCommands.list,
    { pullId },
    !!project.data?.role,
  );
  const checkedDatabase =
    !legacyConflicts &&
    summary.data?.reviewState &&
    ["open", "draft"].includes(summary.data.reviewState.state) &&
    summary.data.reviewState.mergeAllowed
      ? p.session.workspace.id
      : undefined;
  const checked =
    summary.isSuccess && summary.fetchStatus === "idle"
      ? summary.data
      : undefined;
  const failedDatabases = checked?.databases.flatMap((database) =>
    database.access === "visible" && database.state === "failed"
      ? [database.displayName]
      : [],
  );
  const { partialVersion, pending, clearPartialFailure } = versionAction;
  const reviewState = checked?.reviewState;
  const mergeReason = reviewState?.mergeBlockReason;
  const lostAccess =
    (summary.error instanceof CommandError &&
      [403, 404].includes(summary.error.status)) ||
    mergeReason === "project_write_required" ||
    mergeReason === "membership_required";
  const partialResultEnded =
    !!checked &&
    (checked.dataVersion !== partialVersion ||
      reviewState?.state !== "open" ||
      (!pending && !failedDatabases?.length));
  useEffect(() => {
    if (partialVersion !== undefined && (lostAccess || partialResultEnded))
      clearPartialFailure();
  }, [partialVersion, lostAccess, partialResultEnded, clearPartialFailure]);
  const roster = useDataPullReviewers({
    p,
    pullId,
    reviews: reviewState?.latestReviews ?? [],
    person,
    membersLoadState,
    onRetryMembers,
  });
  const restoredInline = useRef(false);
  useEffect(() => {
    if (
      restoredInline.current ||
      checkingAccess ||
      summary.fetchStatus !== "idle"
    )
      return;
    const saved = draft.editing;
    const current = summary.data;
    if (!saved || !current) return;
    restoredInline.current = true;
    if (
      current.dataVersion === saved.version &&
      current.reviewState?.state === "open" &&
      current.reviewState.canReview.length &&
      current.databases.some(
        (db) =>
          db.access === "visible" &&
          db.rdbId === saved.rdb &&
          db.targets.some((target) => target.targetId === saved.targetId),
      )
    ) {
      select(saved.targetId);
      setSection("diff");
    }
  }, [
    checkingAccess,
    draft.editing,
    select,
    setSection,
    summary.data,
    summary.fetchStatus,
  ]);
  if (checkingAccess || summary.isPending)
    return <p role="status">Loading data changes…</p>;
  if (summary.fetchStatus !== "idle")
    return <p role="status">Loading data changes…</p>;
  if (summary.error)
    return (
      <LoadErrorEmpty
        message="Couldn't load data changes."
        error={summary.error}
        onRetry={() => void summary.refetch()}
      />
    );
  if (!summary.data) return <p role="status">Pull request unavailable</p>;
  const rows = dataChangeRows(summary.data, { checkedDatabase });
  const activeTarget =
    rows.targets.find((t) => t.id === selected)?.id ?? rows.targets[0]?.id;
  const db = summary.data.databases.find(
    (db) =>
      db.access === "visible" &&
      db.targets.some((t) => t.targetId === activeTarget),
  );
  const target =
    db?.access === "visible"
      ? db.targets.find((t) => t.targetId === activeTarget)
      : undefined;
  const address = target && dataPullDiffAddress(target);
  const { dataVersion } = summary.data;
  const mergeFailure =
    partialVersion === dataVersion && !lostAccess && failedDatabases?.length
      ? `Couldn't apply data to ${failedDatabases.join(", ")}.`
      : undefined;
  const reason =
    mergeReason === "changes_requested"
      ? "Changes requested"
      : mergeReason === "project_write_required"
        ? "You don't have permission to merge"
        : mergeReason === "unavailable"
          ? "Data checks are unavailable"
          : dataMergeBlock(summary.data, dataVersion);
  const actions = reviewState?.state === "open" && (
    <DataVersionActions
      pending={versionAction.pending}
      approve={() =>
        versionAction.start({ mode: "approve", version: dataVersion })
      }
      merge={() => versionAction.start({ mode: "merge", version: dataVersion })}
      canApprove={reviewState.canReview.includes("approve")}
      canMerge={
        reviewState.mergeAllowed &&
        summary.data.mergeBlock?.code !== "conflicts"
      }
      mergeReason={reason}
    />
  );
  const verdict = decision?.verdict ?? "comment";
  const decisionIsCurrent = !decision || decision.version === dataVersion;
  const readableData = new Set(
    summary.data.databases.flatMap((database) =>
      database.access === "visible" ? [database.rdbId] : [],
    ),
  );
  const visibleNotes = dataNotes.filter((note) => readableData.has(note.rdb));
  const notesAreCurrent = visibleNotes.every(
    (note) => note.version === dataVersion,
  );
  const canSubmit =
    online &&
    decisionIsCurrent &&
    notesAreCurrent &&
    reviewState?.canReview.includes(verdict) &&
    (verdict === "approve" || !!reviewBody.trim() || visibleNotes.length > 0);
  // 03 PT-02 without the GitHub lines, with the data lines of 08 DR-12 first.
  // A viewer who can't merge sees the same status.
  const statusBlock = dataStatusBlock(summary.data, dataVersion);
  const postState: PullRequestState =
    reviewState?.state && reviewState.state !== "open"
      ? reviewState.state
      : statusBlock === "conflicts" || rows.targets.some((t) => t.conflict)
        ? "data-conflicts"
        : statusBlock
          ? "review-required"
          : reviewState?.changesRequested
            ? "changes-requested"
            : reviewState?.approval === "current"
              ? "ready-to-merge"
              : "ready-for-review";
  const visibleDatabases = summary.data.databases.filter(
    (d) => d.access === "visible",
  ).length;
  const reviewNotes = new Map<string, ReactNode[]>();
  function addReviewNote(changeId: string, node: ReactNode) {
    const notes = reviewNotes.get(changeId);
    if (notes) notes.push(node);
    else reviewNotes.set(changeId, [node]);
  }
  const saved =
    savedComments.isSuccess &&
    savedComments.fetchStatus === "idle" &&
    replies.isSuccess &&
    replies.fetchStatus === "idle"
      ? savedComments.data
      : undefined;
  const savedNotes = reviewDataNotes(
    pullId,
    summary.data,
    saved?.dataComments,
    {
      replies: replies.data?.threads,
      person,
    },
  );
  for (const { comment: note, targetId, byline } of savedNotes)
    if (targetId)
      addReviewNote(
        note.data_anchor.changeId,
        <DataDiffNote key={note.threadId} comment={note} byline={byline} />,
      );
  for (const note of visibleNotes)
    if (note.version === dataVersion && !submit.isPending)
      addReviewNote(
        note.data_anchor.changeId,
        <PendingDataComment
          key={note.id}
          note={note}
          update={(body) =>
            setDataNotes((items) =>
              items.map((item) =>
                item.id === note.id ? { ...item, body } : item,
              ),
            )
          }
          remove={() =>
            setDataNotes((items) => items.filter((item) => item.id !== note.id))
          }
        />,
      );
  const canCommentOnData =
    !!reviewState?.canReview.length &&
    reviewState.state === "open" &&
    db?.access === "visible" &&
    !submit.isPending;
  const review = () => {
    if (!canSubmit || submit.isPending) return;
    submit.mutate(async () => {
      const comments = visibleNotes.map(({ id, data_anchor, body }) => ({
        id,
        data_anchor,
        body,
      }));
      if (isPrivate)
        await p.command(privateReviewCommands.save, {
          pullId,
          id: reviewId,
          body: reviewBody.trim(),
          verdict,
          comments: [],
          ...(comments.length && { dataComments: comments }),
          expectedDataVersion: dataVersion,
          expectedVersion: 0,
        });
      else
        await p.command(conversationCommands.createThread, {
          id: reviewId,
          parentThreadId: pullId,
          body:
            reviewBody.trim() ||
            (verdict === "approve" ? "Approved" : "Review comments"),
          visibility: "public",
          expectedMemberId: p.session.member.id,
          expectedWorkspaceId: p.session.workspace.id,
          review: {
            verdict,
            data_version: dataVersion,
            ...(comments.length && {
              data_comments: comments.map(({ id: _id, ...comment }) => comment),
            }),
          },
        });
      setReviewBody("");
      setDecision(undefined);
      setDataNotes([]);
      setIsPrivate(false);
      setReviewId(createUuid());
      setSection("comments");
    });
  };
  const commentOnlyReason = reviewState?.canReview.includes("approve")
    ? undefined
    : reviewState?.state === "open"
      ? "You can't approve or request changes on your own pull request"
      : "Only comments are available on a closed or merged pull request";
  const visiblePrivate =
    privateReviews.error instanceof CommandError &&
    [401, 403, 404].includes(privateReviews.error.status)
      ? []
      : (privateReviews.data?.reviews ?? []);
  const privateRow = (item: (typeof visiblePrivate)[number]) => (
    <PrivateReviewRow
      key={item.id}
      p={p}
      review={item}
      dataVersion={dataVersion}
      writable={!!reviewState?.canReview.length}
      channel={channel.data ? `# ${channel.data.name}` : "this pull request"}
      commentOnlyReason={commentOnlyReason}
    />
  );
  function openDataTarget(id: string, noteId?: string) {
    dataJump.request(id, noteId);
    setFailure("");
    select(id);
    setSection("diff");
  }
  const changeList = (
    <DataChanges
      {...rows}
      onTargetSelect={openDataTarget}
      onCheckAgain={() => check.mutate()}
      checking={check.isPending}
    />
  );
  const menuActions = [];
  const changeState = (
    label: string,
    action: "draft" | "ready" | "close" | "reopen",
    icon: ReactNode,
  ) => ({
    label,
    icon,
    run: () =>
      submit.mutate(() => p.command(pullCommands.change, { pullId, action })),
  });
  if (project.data?.role && !project.data.archived && reviewState) {
    if (reviewState.state === "closed")
      menuActions.push(
        changeState(
          "Reopen pull request",
          "reopen",
          <GitPullRequestIcon aria-hidden />,
        ),
      );
    if (reviewState.state === "open" || reviewState.state === "draft") {
      menuActions.push(
        reviewState.state === "draft"
          ? changeState(
              "Ready for review",
              "ready",
              <GitPullRequestIcon aria-hidden />,
            )
          : changeState(
              "Convert to draft",
              "draft",
              <GitPullRequestDraftIcon aria-hidden />,
            ),
      );
      menuActions.push(
        changeState(
          "Close pull request",
          "close",
          <GitPullRequestClosedIcon aria-hidden />,
        ),
      );
    }
  }
  const issueId = thread.parentThreadId;
  if (issueId)
    menuActions.push({
      label: "Open issue",
      icon: <ListTodoIcon aria-hidden />,
      run: () =>
        p.navigate({ kind: "issue", id: issueId }, { element: "thread" }),
    });
  return (
    <div className="@container/data-pull min-h-0 flex-1" data-device-pull>
      <ThreadScreen
        className={[
          "overflow-clip",
          "@max-sm/data-pull:[&_[data-slot=data-target]]:grid @max-sm/data-pull:[&_[data-slot=data-target]]:grid-cols-[auto_minmax(0,1fr)] @max-sm/data-pull:[&_[data-slot=data-target]]:gap-y-1",
          "@max-sm/data-pull:[&_[data-slot=item-content]]:grid @max-sm/data-pull:[&_[data-slot=item-content]]:gap-0",
          "@max-sm/data-pull:[&_[data-slot=item-title]]:block @max-sm/data-pull:[&_[data-slot=item-title]]:w-auto @max-sm/data-pull:[&_[data-slot=item-title]]:wrap-anywhere",
          "@max-sm/data-pull:[&_[data-slot=item-description]]:wrap-anywhere @max-sm/data-pull:[&_[data-slot=item-actions]]:col-span-full @max-sm/data-pull:[&_[data-slot=item-actions]]:flex-wrap",
        ].join(" ")}
        header={
          <ReviewMenu
            p={p}
            body={body}
            state={reviewState?.state ?? "open"}
            review={
              isIPad() &&
              !!reviewState?.canReview.length && (
                <TabletReview
                  key={reviewId}
                  subtitle={firstLine(body)}
                  body={reviewBody}
                  onChange={setReviewBody}
                  verdict={verdict}
                  onVerdict={(v) =>
                    setDecision({ verdict: v, version: dataVersion })
                  }
                  commentOnlyReason={commentOnlyReason}
                  isPrivate={isPrivate}
                  count={visibleNotes.length}
                  pending={submit.isPending}
                  canSubmit={!!canSubmit}
                  onSubmit={review}
                  error={
                    submit.error?.message ??
                    (!decisionIsCurrent || !notesAreCurrent
                      ? "The data changed. Choose your review action again."
                      : undefined)
                  }
                />
              )
            }
            isPrivate={false}
            channel={channel.data}
            project={project.data}
            actions={menuActions}
          />
        }
        parents={
          <ReviewParentPosts
            p={p}
            person={person}
            parents={parents}
            projectId={channel.data?.projectId}
            issueId={issueId}
            canReact={!!channel.data?.canPost}
            onSelect={onSelectPost}
          />
        }
        composer={
          reviewState?.canReview.length ? (
            <div className="flex max-h-[50%] min-w-0 shrink-0 flex-col">
              <ReviewComposer
                p={p}
                body={reviewBody}
                onChange={setReviewBody}
                verdict={verdict}
                onVerdict={(v) =>
                  setDecision({ verdict: v, version: dataVersion })
                }
                commentOnlyReason={commentOnlyReason}
                isPrivate={isPrivate}
                onPrivateChange={setIsPrivate}
                canSubmit={!!canSubmit}
                pending={submit.isPending}
                onSubmit={review}
                channelId={thread.channelId}
                inlineComments={
                  visibleNotes.length > 0 && (
                    <section
                      className="grid max-h-28 gap-1 overflow-y-auto pb-2"
                      aria-label="Inline comments"
                    >
                      <span className="text-sm font-medium">
                        {visibleNotes.length} inline{" "}
                        {visibleNotes.length === 1 ? "comment" : "comments"}
                      </span>
                      {visibleNotes.map((note) => (
                        <div
                          key={note.id}
                          className="flex flex-wrap items-center gap-2"
                        >
                          {note.data_anchor.column !== undefined && (
                            <span className="basis-full text-paragraph-mini font-medium text-muted-foreground">
                              {note.data_anchor.column}
                            </span>
                          )}
                          <span className="min-w-0 flex-1 truncate">
                            {note.location && note.location + " · "}
                            {firstLine(note.body)}
                          </span>
                          {note.version !== dataVersion && (
                            <Badge variant="amber">Outdated</Badge>
                          )}
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label="Remove data comment"
                            onClick={() =>
                              setDataNotes((items) =>
                                items.filter((item) => item.id !== note.id),
                              )
                            }
                          >
                            <X />
                          </Button>
                        </div>
                      ))}
                    </section>
                  )
                }
              />
              {!decisionIsCurrent && (
                <p role="alert">
                  The data changed. Choose your review action again.
                </p>
              )}
              {submit.error && (
                <p role="alert">
                  {failureText("Couldn't submit the review.", submit.error)}
                </p>
              )}
            </div>
          ) : undefined
        }
        rootPost={
          <PRPost
            author={projectAuthor(thread, person)}
            {...threadTimestamp(thread)}
            state={postState}
            reviewers={roster.reviewers}
            reviewerPicker={roster.picker}
            mergeButton={actions}
            dataApply
            mergeFailure={
              mergeFailure && <MergeFailure reason={mergeFailure} />
            }
            section={section}
            onSectionChange={setSection}
            sectionCounts={{
              comments: thread.replyCount,
              summary: visibleDatabases,
              diff: rows.targets.length,
              shares: thread.shareCount,
              files: files.data?.files.length,
            }}
            files={[]}
            reactions={
              <PostedReactionButtons
                p={p}
                thread={thread}
                disabled={!channel.data?.canPost}
              />
            }
            onAddReaction={channel.data?.canPost ? onAddReaction : undefined}
            dataChanges={changeList}
          >
            <PostedConversationBody
              {...p}
              thread={thread}
              stored={thread}
              projectId={channel.data?.projectId}
              members={people.data?.members}
              retainedSelection={dropdownSelection}
            />
            <p className="text-sm text-muted-foreground">No file changes</p>
          </PRPost>
        }
      >
        <div className="flex min-w-0 flex-col gap-3 p-4">
          {section === "comments" && (
            <>
              {roster.activity}

              {dataVersion > 1 && (
                <DataUpdateActivity
                  p={p}
                  pullId={pullId}
                  summary={summary.data}
                  person={person}
                  activityId={p.location.activityId}
                />
              )}
              {replies.error && (
                <LoadErrorLine
                  message="Couldn't load comments."
                  error={replies.error}
                  onRetry={() => void replies.refetch()}
                />
              )}
              {replies.data?.threads.map((reply) => {
                const draft = visiblePrivate.find((r) => r.id === reply.id);
                if (draft) return privateRow(draft);
                const latest = (
                  roster.submittedReviews ?? reviewState?.latestReviews
                )?.find((r) => r.threadId === reply.id);
                return (
                  <div key={reply.id} data-reply-id={reply.id}>
                    <ThreadRow
                      author={projectAuthor(reply, person)}
                      {...threadTimestamp(reply)}
                      headerAction={
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            p.navigate(
                              { kind: "thread", id: reply.id },
                              { target: "drawer" },
                            )
                          }
                        >
                          Open thread
                        </Button>
                      }
                    >
                      {latest && (
                        <span>
                          {latest.verdict === "approve"
                            ? "Approved"
                            : latest.verdict === "request_changes"
                              ? "Changes requested"
                              : "Commented"}{" "}
                          · Data version {latest.dataVersion}
                        </span>
                      )}
                      <ReviewDataContent
                        reviewId={reply.id}
                        data={
                          reply.deletedAt || reply.isPrivate
                            ? undefined
                            : {
                                notes: savedNotes,
                                hidden: saved?.hiddenDataComments,
                                select: openDataTarget,
                              }
                        }
                      >
                        <PostedConversationBody
                          {...p}
                          thread={reply}
                          stored={reply}
                          projectId={channel.data?.projectId}
                          members={people.data?.members}
                        />
                      </ReviewDataContent>
                    </ThreadRow>
                  </div>
                );
              })}
              {visiblePrivate
                .filter(
                  (item) =>
                    !replies.data?.threads.some(
                      (reply) => reply.id === item.id,
                    ),
                )
                .map(privateRow)}
            </>
          )}
          {section === "summary" && (
            <PullDatabaseSummary
              summary={summary.data}
              fileGroupCount={0}
              total={visibleDatabases}
            />
          )}
          {section === "files" && (
            <ThreadFileList
              status={
                files.isError ? "error" : files.data ? "ready" : "loading"
              }
              files={files.data?.files ?? []}
              onRetry={() => void files.refetch()}
              onOpenFile={({ projectId, path }) => {
                if (projectId)
                  p.navigate(
                    {
                      kind: "project-files",
                      id: JSON.stringify({ projectId, path }),
                      title: path.split("/").at(-1),
                    },
                    { element: "file" },
                  );
              }}
            />
          )}
          {section === "shares" && (
            <PullShares p={p} post={thread} name={(id) => person(id).name} />
          )}
          {failure && <p role="alert">{failure}</p>}
          {section === "diff" &&
            db?.access === "visible" &&
            target &&
            address && (
              <RecordedDiff
                key={JSON.stringify([
                  p.session.member.id,
                  pullId,
                  dataVersion,
                  selected,
                ])}
                p={p}
                pullId={pullId}
                version={summary.data.dataVersion}
                rdb={db.rdbId}
                databaseName={db.displayName}
                address={address}
                targetId={target.targetId}
                hasConflict={target.conflictCount > 0}
                actions={null}
                includeConflicts={!legacyConflicts}
                reviewNotes={reviewNotes}
                jump={dataJump.jump}
                inlineDraft={{
                  value:
                    editing?.rdb === db.rdbId &&
                    editing.targetId === target.targetId &&
                    editing.version === dataVersion
                      ? editing
                      : undefined,
                  onChange: setEditing,
                }}
                onDataComment={
                  canCommentOnData
                    ? (data_anchor, body, location) =>
                        setDataNotes((notes) => [
                          ...notes,
                          {
                            id: createUuid(),
                            rdb: db.rdbId,
                            version: dataVersion,
                            data_anchor,
                            body,
                            location,
                          },
                        ])
                    : undefined
                }
                refresh={refresh}
                setFailure={setFailure}
              />
            )}
          {reactionDialog}
        </div>
      </ThreadScreen>
    </div>
  );
}
export function RecordedDiff({
  p,
  pullId,
  version,
  rdb,
  databaseName,
  address,
  targetId,
  hasConflict,
  actions,
  includeConflicts,
  onDataComment,
  reviewNotes,
  jump,
  inlineDraft,
  refresh,
  setFailure,
}: {
  p: Connection;
  pullId: string;
  version: number;
  rdb: string;
  databaseName: string;
  address: DataPullDiffAddress;
  targetId: string;
  hasConflict: boolean;
  actions: ReactNode;
  includeConflicts: boolean;
  onDataComment?: (
    anchor: CommentAnchor,
    body: string,
    location: string,
  ) => void;
  reviewNotes?: ReadonlyMap<string, ReactNode[]>;
  jump?: DataDiffJump;
  inlineDraft?: {
    value?: InlineReviewDraft;
    onChange: (next: InlineReviewDraft | undefined) => void;
  };
  refresh: () => Promise<unknown>;
  setFailure: (message: string) => void;
}) {
  const { schema, table } = address;
  const [localComment, setLocalComment] = useState<CommentAnchor>();
  const editingComment = inlineDraft ? inlineDraft.value?.anchor : localComment;
  function setEditingComment(anchor: CommentAnchor | undefined) {
    if (inlineDraft)
      inlineDraft.onChange(
        anchor && { anchor, body: "", rdb, targetId, version },
      );
    else setLocalComment(anchor);
  }
  const supportsTableCreates = useRef(true);
  const supportsTableEdits = useRef(true);
  const supportsColumnEdits = useRef(true);
  const supportsColumnAdds = useRef(true);
  const supportsColumnDrops = useRef(true);
  const supportsRetainedTypeChanges = useRef(true);
  const supportsTableIndexes = useRef(true);
  const supportsTableDrops = useRef(true);
  const supportsColumnAlterations = useRef(true);
  const supportsRenames = useRef(true);
  const resolution = useMutation({
    mutationFn: ({
      conflict,
      choice,
      insertTarget,
    }: {
      conflict: PullConflict;
      choice: PullConflictChoice;
      insertTarget?: InsertTarget;
    }) => {
      setFailure("");
      return p.command(dataPullCommands.resolve, {
        pullRequestId: pullId,
        changeId: conflict.changeId,
        expectedDataVersion: version,
        stamp: conflict.stamp,
        choice,
        ...(insertTarget && { insertTarget }),
      });
    },
    onError: (error) => setFailure(error.message),
    onSettled: refresh,
  });
  const q = useInfiniteQuery({
    queryKey: [
      ...projectKey(p),
      "data-pull-diff",
      pullId,
      version,
      rdb,
      address,
      includeConflicts,
    ],
    initialPageParam: 0,
    retry: retryBusyDataCommand,
    gcTime: 0,
    queryFn: async ({ pageParam, signal }) => {
      const {
        page,
        supportsTableCreates: creates,
        supportsTableEdits: edits,
        supportsColumnEdits: columns,
        supportsRenames: renames,
        supportsColumnAdds: additions,
        supportsTableIndexes: indexes,
        supportsTableDrops: drops,
        supportsColumnDrops: columnDrops,
        supportsRetainedTypeChanges: retainedTypeChanges,
        supportsColumnAlterations: alterations,
      } = await fetchDataPullDiffPage(
        p.command,
        {
          pullRequestId: pullId,
          rdb,
          ...address,
          cursor: pageParam,
          includeConflicts,
          includeTableCreates: supportsTableCreates.current,
          includeTableEdits: supportsTableEdits.current,
          includeColumnEdits: supportsColumnEdits.current,
          includeRenames: supportsRenames.current,
          includeColumnAdds: supportsColumnAdds.current,
          includeColumnDrops: supportsColumnDrops.current,
          includeRetainedTypeChanges: supportsRetainedTypeChanges.current,
          includeTableIndexes: supportsTableIndexes.current,
          includeTableDrops: supportsTableDrops.current,
          includeColumnAlterations: supportsColumnAlterations.current,
        },
        signal,
      );
      supportsTableCreates.current = creates;
      supportsTableEdits.current = edits;
      supportsColumnEdits.current = columns;
      supportsRenames.current = renames;
      supportsColumnAdds.current = additions;
      supportsColumnDrops.current = columnDrops;
      supportsRetainedTypeChanges.current = retainedTypeChanges;
      supportsTableIndexes.current = indexes;
      supportsTableDrops.current = drops;
      supportsColumnAlterations.current = alterations;
      if (page.dataVersion !== version) {
        if (page.dataVersion > version) void refresh();
        throw new Error(
          "The pull request has changed. Open the updated changes.",
        );
      }
      return page;
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  if (q.isError)
    return (
      <LoadErrorLine
        message="Couldn't load rows."
        error={q.error}
        onRetry={() => void refresh()}
      />
    );
  if (!q.data || (q.isFetching && !q.isFetchingNextPage))
    return <p role="status">Loading rows…</p>;
  const loaded = q.data.pages.flatMap((page) => page.changes);
  const group = markRecordingAgents(
    dataPullDiffs(loaded, databaseName),
    loaded,
    recordingAgentNames(
      loaded,
      Object.assign({}, ...q.data.pages.map((page) => page.recordedAgentNames)),
    ),
  ).find((g) => g.target.id === targetId);
  const commentable = q.data.pages
    .flatMap((page) => page.changes)
    .filter(isRowChange)
    .filter(
      (change) =>
        change.targetId === targetId &&
        change.primaryKey &&
        change.rowKey?.kind !== "unique",
    );
  function selectComment(changeId: string, column?: string) {
    if (!onDataComment) return;
    const row = commentable.find((change) => change.id === changeId);
    if (!row) {
      setFailure("Only a row with a primary key can receive a review comment.");
      return;
    }
    if (
      column !== undefined &&
      !(
        (row.op !== "insert" && Object.hasOwn(row.before, column)) ||
        (row.op !== "delete" && Object.hasOwn(row.after, column))
      )
    ) {
      setFailure("The selected cell is absent from this change.");
      return;
    }
    setFailure("");
    setEditingComment({ changeId, column });
  }
  const conflictRows = Object.fromEntries(
    q.data.pages.flatMap((page) =>
      (page.conflicts ?? []).map((conflict) => [
        conflict.changeId,
        <DataPullConflictRow
          key={JSON.stringify([conflict.changeId, conflict.stamp])}
          conflict={conflict}
          busy={resolution.isPending || q.isFetching}
          insertTarget={
            schema !== undefined &&
            table !== undefined &&
            conflict.kind === "insert_collision" &&
            conflict.choices.includes("keep_original") && (
              <InsertConflictTarget
                p={p}
                source={{ rdb, schema, table }}
                conflict={{
                  pullRequestId: pullId,
                  expectedDataVersion: version,
                  changeId: conflict.changeId,
                  stamp: conflict.stamp,
                }}
                busy={resolution.isPending || q.isFetching}
                onConflictChanged={(message) => {
                  setFailure(message);
                  void refresh();
                }}
                confirm={(insertTarget) => {
                  if (!resolution.isPending && !q.isFetching)
                    resolution.mutate({
                      conflict,
                      choice: "keep_pull_request",
                      insertTarget,
                    });
                }}
              />
            )
          }
          resolve={(current, choice) => {
            if (!resolution.isPending && !q.isFetching)
              resolution.mutate({ conflict: current, choice });
          }}
        />,
      ]),
    ),
  );
  const annotations: Record<string, ReactNode> = { ...conflictRows };
  for (const row of group?.rows ?? []) {
    const notes = reviewNotes?.get(row.key);
    if (notes?.length)
      annotations[row.key] = (
        <>
          {annotations[row.key]}
          {notes}
        </>
      );
  }
  const editingRow =
    editingComment &&
    commentable.find((row) => row.id === editingComment.changeId);
  if (
    onDataComment &&
    editingComment &&
    editingRow?.primaryKey &&
    schema &&
    table
  ) {
    const location = [
      schema + "." + table,
      displayValue(editingRow.primaryKey),
      editingComment.column,
    ]
      .filter((part) => part !== undefined)
      .join(" · ");
    annotations[editingRow.id] = (
      <>
        {annotations[editingRow.id]}
        <DataReviewCommentInput
          key={JSON.stringify(editingComment)}
          anchor={editingComment}
          draft={
            inlineDraft?.value && {
              body: inlineDraft.value.body,
              onChange: (body) =>
                inlineDraft.onChange({
                  anchor: editingComment,
                  body,
                  rdb,
                  targetId,
                  version,
                }),
            }
          }
          onCancel={() => setEditingComment(undefined)}
          onSave={(body) => {
            onDataComment(editingComment, body, location);
            setEditingComment(undefined);
          }}
        />
      </>
    );
  }
  return (
    group && (
      <>
        <p
          ref={jump?.targetId === targetId ? jump.ready : undefined}
          className="text-sm font-medium"
        >
          Data version {version}
        </p>
        <DataDiff
          filterLoaded={isIPad()}
          key={targetId}
          {...group}
          target={
            hasConflict ? { ...group.target, conflict: true } : group.target
          }
          columns={q.hasNextPage ? (group.columns ?? []) : group.columns}
          rows={q.hasNextPage ? (group.rows ?? []) : group.rows}
          definition={
            group.yamlDefinitions
              ? group.yamlDefinitions.map(({ id, ...entry }) => (
                  <DefinitionYamlDiff key={id} {...entry} />
                ))
              : q.data.pages
                  .flatMap((page) => page.changes)
                  .filter(
                    (c) =>
                      c.targetId === targetId &&
                      c.op === "structure" &&
                      c.keptValues,
                  )
                  .map((c) => <RetainedValues key={c.id} change={c} />)
          }
          defaultOpen
          className="@container"
          onCommentRow={
            onDataComment && commentable.length ? selectComment : undefined
          }
          onCommentCell={
            onDataComment && commentable.length ? selectComment : undefined
          }
          comments={annotations}
          hasMore={q.hasNextPage}
          loadingMore={q.isFetchingNextPage}
          onLoadMore={() => void q.fetchNextPage()}
        />
        {!resolution.isPending && actions}
      </>
    )
  );
}
