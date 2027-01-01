import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { TaskCheckboxToggle } from "@work-system/markdown";
import { firstLine } from "@work-system/markdown/first-line";
import {
  type ConversationChannel,
  conversationCommands as c,
  type FeedThread,
  type SentCursor,
} from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import { formatDateSeparator } from "@work-system/ui/lib/date-time";
import { FeedRow } from "@work-system/ui/patterns/feed/feed-row";
import { LaterCompletionButton } from "@work-system/ui/patterns/feed/later-completion";
import { SentFilters } from "@work-system/ui/patterns/feed/sent-filters";
import { RowThreadLabel } from "@work-system/ui/patterns/structured-data/data-channel";
import { DateDivider } from "@work-system/ui/patterns/thread/date-divider";
import {
  type FeedKind,
  FeedScreen,
  type FeedScreenContent,
  FeedTabHeader,
} from "@work-system/ui/screens/feed/feed-screen";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ScreenProps } from "../../feature";
import { FrameHeader, frameLayouts } from "../../frame-header";
import { isIPad } from "../../ipad/platform.ts";
import { LoadErrorLine } from "../../load-error";
import { createUuid } from "../../uuid";
import { ProjectThreadIssue } from "../projects/thread-issue";
import { tableLocation } from "../structured-data/location";
import { formatRowAnchorKey } from "../structured-data/row-anchor";
import {
  jumpToTableRow,
  rememberTableRowHighlight,
  tableRowCommentScope,
} from "../structured-data/table-row-comments-state";
import { threadTimestamp } from "../timestamps";
import { AgentRootBodySkeleton } from "./agent-root-body";
import { agentBadge } from "./agent-thread";
import { requestReplyFocus } from "./composer-focus";
import { ConversationDay } from "./conversation-dividers";
import { key, useConversationEvents, usePeople } from "./data";
import { InlineThreadEdit } from "./inline-edit";
import { ThreadRowWithPRSummary, usePRReplySummaries } from "./issue-pr-reply";
import { screenLocationForTarget } from "./location-target";
import {
  cachedChannelCanPost,
  canTogglePostCheckboxes,
  togglePostTaskCheckbox,
  useCachedQueryData,
} from "./markdown-helpers";
import { postAuthor } from "./post-author";
import {
  PostedConversationBody,
  PostedThreadShare,
} from "./posted-conversation-body";
import { PostedThreadActions } from "./posted-thread-actions";
import { useThreadListNavigation } from "./row-shortcuts";
import {
  ThreadActionSurface,
  ThreadBodyLink,
  ThreadMore,
} from "./thread-actions-menu";
import { type Selected, ThreadMenu } from "./thread-menu";
import {
  useDisplayedThreadPreferences,
  useThreadPreference,
} from "./thread-preferences";
import { useDisplayedThreadReactions } from "./thread-reactions";
import { threadRowGutter } from "./thread-row-open";
import { recordingRoot } from "./transcription/native";
import {
  hasTranscriptReceipt,
  RecordingProgress,
  TranscriptBadge,
} from "./transcription/posts";
import { isRecordingPlaceholder } from "./transcription/posts-title";
import { MeetingReader } from "./transcription/reader";

type FeedPage = { offset?: number; before?: SentCursor };
const firstPage: FeedPage = { offset: 0 };
const pageSize = 50;

export function PersonalFeed(p: ScreenProps) {
  const kind = p.location.kind;
  if (kind !== "threads" && kind !== "sent" && kind !== "later") return null;
  return (
    <Feed
      key={JSON.stringify([p.session.workspace.id, p.session.member.id, kind])}
      {...p}
      kind={kind}
    />
  );
}
function Feed(p: ScreenProps & { kind: FeedKind }) {
  useConversationEvents(p);
  const { kind } = p;
  const client = useQueryClient();
  const people = usePeople(p);
  const reactions = useDisplayedThreadReactions(p);
  const displayPreferences = useDisplayedThreadPreferences(p);
  const updatePreference = useThreadPreference(p);
  const cachedChannels = useCachedQueryData<ConversationChannel[]>([
    ...key(p),
    "channels",
  ]);
  const canPostInChannel = useMemo(
    () => cachedChannelCanPost(cachedChannels),
    [cachedChannels],
  );
  const togglingCheckboxIds = useRef(new Set<string>());
  const feedContainer = useRef<HTMLDivElement>(null);
  useThreadListNavigation(feedContainer);
  const [togglingCheckboxes, setTogglingCheckboxes] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [checkboxError, setCheckboxError] = useState("");
  const [unread, setUnread] = useState<boolean | undefined>(undefined),
    [completed, setCompleted] = useState(false);
  const [privateOnly, setPrivateOnly] = useState(false);
  const [channelId, setChannelId] = useState("");
  const channels = useQuery({
    queryKey: [...key(p), "sent-channels"],
    queryFn: ({ signal }) => p.command(c.sentChannels, {}, signal),
    enabled: kind === "sent",
  });
  const [selected, setSelected] = useState<Selected | null>(null);
  // The thread whose row body is an editor (01 I-16).
  const [editing, setEditing] = useState<string | null>(null);
  const select = (choice: Selected) => {
    if (choice.operation === "edit" && !isIPad()) setEditing(choice.thread.id);
    else setSelected(choice);
  };
  const summary = useQuery({
    queryKey: [...key(p), "unread-summary"],
    queryFn: () => p.command(c.summary, {}),
    enabled: kind === "threads",
  });
  const saved = useQuery({
    queryKey: [...key(p), "saved-count"],
    queryFn: () => p.command(c.savedCount, {}),
    enabled: kind === "later",
  });
  useEffect(() => {
    if (unread === undefined && summary.data)
      setUnread(summary.data.threads > 0);
  }, [unread, summary.data]);
  const feed = useInfiniteQuery({
    queryKey: [
      ...key(p),
      "home-feed",
      kind,
      !!unread,
      completed,
      ...(kind === "sent" && (privateOnly || channelId)
        ? [{ privateOnly, channelId }]
        : []),
    ],
    initialPageParam: firstPage,
    queryFn: ({ pageParam: { before, offset }, signal }) =>
      kind === "threads"
        ? p.command(
            c.followed,
            { filter: unread ? "unread" : "all", limit: pageSize, offset },
            signal,
          )
        : kind === "later"
          ? p.command(
              c.later,
              {
                state: completed ? "completed" : "saved",
                limit: pageSize,
                offset,
              },
              signal,
            )
          : p.command(
              c.sent,
              {
                limit: pageSize,
                before,
                privateOnly: privateOnly || undefined,
                channelId: channelId || undefined,
              },
              signal,
            ),
    getNextPageParam: (page, pages): FeedPage | undefined => {
      const last = page.at(-1);
      if (page.length !== pageSize || !last) return;
      return kind === "sent"
        ? {
            before: {
              id: last.id,
              postedAt: last.publishedAt ?? last.createdAt,
            },
          }
        : { offset: pages.length * pageSize };
    },
    enabled: kind !== "threads" || unread !== undefined,
  });
  const roomQuery = (channelId: string) => ({
    queryKey: [...key(p), "selected-room", channelId],
    queryFn: () => p.command(c.getChannel, { channelId }),
  });
  const room = useQuery({
    ...roomQuery(selected?.thread.channelId ?? ""),
    enabled: !!selected,
  });
  // Resolve the source grant before opening a picker or requesting focus.
  // A read-only thread can still be opened without starting a reply.
  function actOrOpen(
    post: FeedThread,
    action: "react" | "reply",
    open: () => void,
  ) {
    void client.fetchQuery(roomQuery(post.channelId)).then((channel) => {
      const writable =
        !post.deletedAt &&
        !channel.archived &&
        (post.subChannel?.canPost ?? channel.canPost);
      if (writable && action === "react") {
        setSelected({ thread: post, operation: "react" });
        return;
      }
      if (writable) requestReplyFocus(post.id);
      open();
    }, open);
  }
  function toggleCheckbox(post: FeedThread, toggle: TaskCheckboxToggle) {
    if (togglingCheckboxIds.current.has(post.id)) return;
    togglingCheckboxIds.current.add(post.id);
    setTogglingCheckboxes(new Set(togglingCheckboxIds.current));
    setCheckboxError("");
    void togglePostTaskCheckbox({
      post,
      toggle,
      editThread: (input) =>
        p.command(c.editThread, {
          ...input,
          ...(isIPad() && {
            expectedPost: { isPrivate: post.isPrivate, body: post.body },
          }),
        }),
    })
      .then((changed) => {
        if (changed) return client.invalidateQueries({ queryKey: key(p) });
      })
      .catch((err: unknown) => {
        setCheckboxError(
          err instanceof Error ? err.message : "Couldn't update this thread.",
        );
        return client.invalidateQueries({ queryKey: key(p) });
      })
      .finally(() => {
        togglingCheckboxIds.current.delete(post.id);
        setTogglingCheckboxes(new Set(togglingCheckboxIds.current));
      });
  }
  function author(
    post: Pick<
      FeedThread,
      "authorId" | "githubAuthor" | "authorAgent" | "authorCloudAgent"
    >,
  ) {
    return postAuthor(post, people.data?.members, p.session.member);
  }
  const unique = new Map<string, FeedThread>();
  for (const page of feed.data?.pages ?? [])
    for (const post of page) unique.set(post.id, post);
  const prSummary = usePRReplySummaries(
    p,
    [
      ...new Set(
        [...unique.values()].flatMap((post) =>
          post.type === "pr" && post.parentThreadId && !post.deletedAt
            ? [post.parentThreadId]
            : [],
        ),
      ),
    ],
    true,
  );
  const feedSize =
    p.placement === "floating" || p.placement === "drawer"
      ? "floating"
      : p.placement === "split"
        ? "compact"
        : "standard";
  const rows: ReactNode[] = [];
  let previousDay = "";
  for (const post of unique.values()) {
    const savedState = displayPreferences(post).savedState;
    const finish = (value: boolean) =>
      updatePreference({ threadId: post.id, kind: "complete", value });
    const published = new Date(post.publishedAt ?? post.createdAt);
    const day = published.toDateString();
    // The first group has no divider above it, only day changes do (P-232 photo 18).
    if (kind === "sent" && previousDay && previousDay !== day)
      rows.push(
        <ConversationDay key={`date-${post.id}`} size={feedSize}>
          <DateDivider label={formatDateSeparator(published)} />
        </ConversationDay>,
      );
    previousDay = day;
    const location = {
      kind: "thread",
      id: post.id,
      title: isRecordingPlaceholder(post)
        ? "Thread"
        : firstLine(post.body) || "Thread",
    };
    const open = () => p.navigate(location, { element: "thread" });
    rows.push(
      <ThreadActionSurface
        {...p}
        key={post.id}
        thread={post}
        select={select}
        rowFocusable
        later={kind === "later" ? finish : undefined}
      >
        <FeedRow
          key={post.id}
          location={post.location}
          repliedTo={
            post.parentBodyPending ? (
              <AgentRootBodySkeleton compact />
            ) : (
              (post.parentFirstLine ?? undefined)
            )
          }
          onOpenLocation={() =>
            p.navigate(
              screenLocationForTarget(
                post.channelId,
                post.location,
                post.locationTarget,
              ),
              { element: "button" },
            )
          }
          onOpenParent={() => {
            if (post.parentThreadId)
              p.navigate(
                {
                  kind: "thread",
                  id: post.parentThreadId,
                  title: post.parentFirstLine ?? "Thread",
                },
                { element: "thread" },
              );
          }}
        >
          <ThreadRowWithPRSummary
            size={feedSize}
            summary={prSummary(post)}
            editor={
              editing === post.id && !post.deletedAt && !post.transcription ? (
                <>
                  <InlineThreadEdit
                    {...p}
                    thread={post}
                    projectId={post.projectId}
                    onDone={() => setEditing(null)}
                  />
                  <PostedThreadShare
                    {...p}
                    thread={post}
                    members={people.data?.members}
                  />
                </>
              ) : undefined
            }
            author={
              !post.deletedAt && post.agentPostKind === "answer"
                ? {
                    name: post.authorAgent || author(post).name,
                    isAgent: true,
                  }
                : author(post)
            }
            withAgent={agentBadge(post)}
            {...threadTimestamp(post, feedSize)}
            afterTimestamp={hasTranscriptReceipt(post) && <TranscriptBadge />}
            saved={!!savedState}
            status={post.isPrivate ? "private" : undefined}
            headerAction={
              isIPad() && !post.deletedAt ? (
                <div className="flex items-center gap-1">
                  {kind === "later" && (
                    <LaterCompletionButton
                      completed={savedState === "completed"}
                      onCompletedChange={finish}
                    />
                  )}
                  <ThreadMore author={author(post).name} />
                </div>
              ) : kind === "later" ? (
                <LaterCompletionButton
                  completed={savedState === "completed"}
                  onCompletedChange={finish}
                />
              ) : undefined
            }
            actions={
              <div className="flex items-center gap-2">
                <PostedThreadActions
                  thread={post}
                  members={people.data?.members}
                  viewer={p.session.member}
                  reactions={reactions(post)}
                  showLinks={!!post.projectId}
                  unreadReplies={post.unread}
                  onAction={(action) => {
                    if (action === "reply" || action === "react")
                      actOrOpen(post, action, open);
                    else if (action === "share")
                      setSelected({ thread: post, operation: action });
                    else
                      p.navigate(
                        { ...location, issuesRequestId: createUuid() },
                        { element: "thread" },
                      );
                  }}
                />
                {(!isIPad() || post.deletedAt) && <ThreadMore />}
              </div>
            }
            openLink={
              <ThreadBodyLink
                element="thread"
                location={location}
                className={threadRowGutter}
              >
                <span className="sr-only">Open thread</span>
              </ThreadBodyLink>
            }
            attachments={
              recordingRoot(post) && post.transcription?.status !== "ready" ? (
                <RecordingProgress p={p} row={post} />
              ) : post.isIssue && !post.deletedAt ? (
                <ProjectThreadIssue p={p} threadId={post.id} />
              ) : undefined
            }
          >
            {!isRecordingPlaceholder(post) && (
              <>
                {post.row_anchor &&
                  post.locationTarget?.kind === "table" &&
                  (() => {
                    const target = post.locationTarget;
                    const anchor = post.row_anchor;
                    const rowDeleted =
                      post.row_deleted === true || target.exists === false;
                    return (
                      <RowThreadLabel
                        table={target.table}
                        primaryKey={formatRowAnchorKey(anchor)}
                        rowDeleted={rowDeleted}
                        onOpenRow={
                          !rowDeleted
                            ? () => {
                                const scope = tableRowCommentScope(
                                  p.session,
                                  target.databaseSlug,
                                  target.schema,
                                  target.table,
                                );
                                if (!jumpToTableRow(scope, anchor)) {
                                  rememberTableRowHighlight(scope, anchor);
                                  p.navigate(
                                    tableLocation(
                                      target.databaseSlug,
                                      target.schema,
                                      target.table,
                                    ),
                                    { element: "button" },
                                  );
                                }
                              }
                            : undefined
                        }
                      />
                    );
                  })()}
                <PostedConversationBody
                  {...p}
                  thread={post}
                  stored={post}
                  projectId={post.projectId}
                  members={people.data?.members}
                  onToggleTaskCheckbox={
                    canTogglePostCheckboxes(
                      post,
                      p.session.member.id,
                      canPostInChannel(post.channelId),
                    )
                      ? (toggle) => toggleCheckbox(post, toggle)
                      : undefined
                  }
                  taskCheckboxesDisabled={togglingCheckboxes.has(post.id)}
                />
              </>
            )}
          </ThreadRowWithPRSummary>
        </FeedRow>
      </ThreadActionSurface>,
    );
  }
  if (feed.hasNextPage)
    rows.push(
      <Button
        key="more"
        variant="ghost"
        disabled={feed.isFetchingNextPage}
        onClick={() => void feed.fetchNextPage()}
      >
        Load more
      </Button>,
    );
  const content: FeedScreenContent = feed.error
    ? { state: "error", onRetry: () => void feed.refetch() }
    : feed.isPending
      ? { state: "loading" }
      : {
          state: "ready",
          rows,
          count: kind === "threads" ? summary.data?.threads : saved.data?.count,
        };
  const header = (
    <FrameHeader>
      <FeedTabHeader
        layout={frameLayouts(p.placement ?? "main").header}
        kind={kind}
      />
    </FrameHeader>
  );
  return (
    <div ref={feedContainer} className="relative flex h-full min-h-0 flex-col">
      <MeetingReader p={p}>
        {checkboxError && <p role="alert">{checkboxError}</p>}
        {kind === "threads" ? (
          <FeedScreen
            kind="threads"
            size={feedSize}
            section={unread ? "unread" : "all"}
            onSectionChange={(v) => setUnread(v === "unread")}
            header={header}
            content={content}
          />
        ) : kind === "later" ? (
          <FeedScreen
            kind="later"
            size={feedSize}
            section={completed ? "completed" : "saved"}
            onSectionChange={(v) => setCompleted(v === "completed")}
            header={header}
            content={content}
          />
        ) : (
          <FeedScreen
            kind="sent"
            size={feedSize}
            header={header}
            filtered={privateOnly || !!channelId}
            filters={
              <SentFilters
                channels={channels.isSuccess ? channels.data : []}
                channelId={channelId}
                privateOnly={privateOnly}
                onChannelChange={setChannelId}
                onPrivateOnlyChange={setPrivateOnly}
                error={
                  channels.isError && (
                    <LoadErrorLine
                      message="Couldn't load channels."
                      error={channels.error}
                      onRetry={() => void channels.refetch()}
                    />
                  )
                }
              />
            }
            content={content}
          />
        )}
        {selected && room.data && (
          <ThreadMenu
            {...p}
            selected={selected}
            channel={room.data}
            parentPrivate={false}
            onClose={() => setSelected(null)}
          />
        )}
      </MeetingReader>
    </div>
  );
}
