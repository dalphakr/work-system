import { PatchDiff } from "@pierre/diffs/react";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  MarkdownFileProvider,
  MarkdownView,
  useMarkdownFiles,
} from "@work-system/markdown";
import { firstLine } from "@work-system/markdown/first-line";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { gitCommitSha } from "@work-system/protocol/git-ref";
import {
  pullCommands as c,
  grantCommands,
  type PullRequest,
  privateReviewCommands,
  projectCommands,
  pullFileFolders,
  relativeFilePath,
  reviewDetails,
  reviewerGroup,
} from "@work-system/protocol/projects";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { ProfilePopoverContent } from "@work-system/ui/patterns/member/profile-popover";
import {
  DiffCommentThread,
  DiffFile,
  DiffSection,
  type DiffView,
  diffOptions,
  diffThemeStyle,
} from "@work-system/ui/patterns/pr/diff";
import type { PullRequestSection } from "@work-system/ui/patterns/pr/index";
import { PRPost } from "@work-system/ui/patterns/pr/pr-post";
import {
  type ReviewerCandidate,
  ReviewerPopoverContent,
} from "@work-system/ui/patterns/pr/reviewer-popover";
import {
  SummaryGroup,
  SummarySection,
} from "@work-system/ui/patterns/pr/summary";
import { ThreadFileList } from "@work-system/ui/patterns/thread/thread-file-list";
import { threadPaddingX } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { ThreadScreen } from "@work-system/ui/screens/thread/thread-screen";
import {
  CopyIcon,
  ExternalLinkIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  PencilIcon,
  RotateCwIcon,
  Share2Icon,
  X,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import { failureText, notifyFailure } from "../../action-failure";
import { CommandError, refusedInput } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform";
import { LoadErrorEmpty, LoadErrorLine } from "../../load-error";
import { readStorageJson, removeStorage, writeStorage } from "../../storage.ts";
import { createUuid } from "../../uuid";
import { useDiffView } from "../account/diff-view";
import { copyAccountText } from "../account/invitations";
import { key as conversationKey } from "../conversations/data";
import { memberMentionResolver } from "../conversations/markdown-helpers";
import type { PostedDropdownSelection } from "../conversations/posted-query-markdown";
import { PostedReactionButtons } from "../conversations/posted-thread-actions";
import { acceptsRowShortcut } from "../conversations/row-shortcuts";
import {
  ThreadMenu,
  type Selected as ThreadMenuSelected,
} from "../conversations/thread-menu";
import {
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
} from "../local/client";
import { fileLoc } from "../local/file-navigation";
import { useFileTypes } from "../local/file-view-choice";
import { useLinkFolder } from "../local/link-folder-required";
import { useCatalog } from "../plugins/catalog-data";
import { threadTimestamp } from "../timestamps";
import {
  ChangePreviewPair,
  type ChangeVersion,
  changePreviewPlugin,
} from "./change-preview";
import { projectKey, useAction, useData } from "./data";
import { dataMergeBlock, dataStatusBlock } from "./data-apply";
import { draftDataComment, PendingDataComment } from "./data-review-comments";
import { DataUpdateActivity } from "./data-update-activity";
import { useDataVersionAction } from "./data-version-actions";
import { DataPullThread } from "./device-pull-detail";
import { projectAuthor } from "./github-author";
import { PrivatePullData } from "./private-pull-data";
import { PrivateReviewRow } from "./private-review";
import { ResolveConflictsButton } from "./pull-conflicts";
import {
  ApplyPullData,
  MixedPullDataDiff,
  PullDataChanges,
  usePullData,
} from "./pull-data";
import { PullDatabaseSummary } from "./pull-database-summary";
import { pullFolderAction } from "./pull-folder";
import { useLocalPullPatches, withLocalPatches } from "./pull-local-patches";
import { requestedPeople } from "./requested-reviewers";
import {
  inlineReviewReplyLabel,
  ReviewActivity,
  ReviewCommentActions,
  reviewTime,
} from "./review-activity";
import { ReviewComposer } from "./review-composer";
import { DataDiffNote, reviewDataNotes } from "./review-data-context";
import { type DraftAnchor, draftPosition, useReviewDiff } from "./review-diff";
import {
  InlineReviewBody,
  ReviewFileBody,
  ReviewParentPosts,
} from "./review-file-body";
import { reviewHunk, reviewLine } from "./review-hunk";
import { latestReviewResults, pullState, submittedPeople } from "./review-list";
import { ReviewMenu, ReviewPostMenu } from "./review-menu";
import { DirectMerge, useMerging } from "./review-merge";
import { PullShares } from "./shares";
import { TabletReview, useTabletOnline } from "./tablet-review";
import { useDataDiffJump } from "./use-data-diff-jump";

export { Reviews } from "./review-list";

const reviewDraft = c.review.input
  .pick({ id: true, body: true, verdict: true, comments: true, headSha: true })
  .extend({
    isPrivate: z.boolean(),
    dataNotes: z.array(draftDataComment).optional(),
    reviewedVersion: z.number().int().positive().optional(),
    reviewedHead: gitCommitSha.optional(),
    comments: z.array(
      c.review.input.shape.comments.unwrap().element.extend({
        id: z.uuid().optional(),
        headSha: z.string().optional(),
        diffPosition: z.number().int().positive().optional(),
      }),
    ),
  })
  .partial();
function readDraft(key: string) {
  return reviewDraft.safeParse(readStorageJson(key)).data ?? {};
}
export function PullDetail(p: ScreenProps) {
  const storageKey = JSON.stringify([
    "review-draft",
    p.session.workspace.id,
    p.session.member.id,
    p.location.id,
  ]);
  const members = useData(p, accountCommands.listMembers, {
    includeDeactivated: true,
  });
  const markdownFiles = useMarkdownFiles();
  const resolveMemberMention = useMemo(
    () => memberMentionResolver(members.data?.members, p.session.member),
    [members.data?.members, p.session.member],
  );
  return (
    <MarkdownFileProvider value={{ ...markdownFiles, resolveMemberMention }}>
      <PullReview key={storageKey} {...p} storageKey={storageKey} />
    </MarkdownFileProvider>
  );
}
const syncMaxAge = 15 * 60_000;

function syncRefetchInterval(pull: PullRequest | undefined) {
  if (!pull || pull.state === "merged") return false;
  const deadline = Date.parse(pull.lastSyncedAt) + syncMaxAge;
  if (!Number.isFinite(deadline)) return false;
  const remaining = deadline - Date.now();
  return remaining > 0 ? remaining : 60_000;
}

function PullReview(p: ScreenProps & { storageKey: string }) {
  const online = useTabletOnline(isIPad());
  // PullReview is keyed by workspace, member and PR; checks may unmount its Markdown child.
  const client = useQueryClient();
  const [dropdownSelection] = useState<PostedDropdownSelection>(() => ({
    values: new Map(),
  }));
  const [draft] = useState(() => readDraft(p.storageKey));
  const [dataTarget, selectDataTarget] = useState("");
  const [dataError, setDataError] = useState("");
  const notices = useFrameToastManager();
  const reviewRowRequest = useRef(0);
  const [postDialog, setPostDialog] = useState<ThreadMenuSelected | null>(null);
  const [showAllFiles, setShowAllFiles] = useState(false);
  const autoRefreshedPull = useRef<string | null>(null);
  const formId = useId();
  const preference = useDiffView(p);
  const pullId = p.location.id ?? "";
  useEffect(
    () => () => {
      reviewRowRequest.current += 1;
    },
    [pullId],
  );
  const t = useData(p, conversationCommands.getThread, { threadId: pullId });
  const publicGitHubPull =
    t.isSuccess &&
    t.data.thread.type === "pr" &&
    !t.data.thread.deletedAt &&
    !t.data.standaloneDataPull &&
    !t.data.thread.isPrivate;
  const q = useData(
    p,
    c.get,
    { pullId },
    publicGitHubPull,
    syncRefetchInterval,
  );
  // The files command checks the same thread and project access as get and
  // reads its own GitHub snapshot. Its input does not depend on get's checks.
  const fileQuery = useData(
    p,
    c.files,
    { pullId, includeFolderEntries: true },
    publicGitHubPull &&
      (!!t.data.thread.publishedAt || q.isSuccess) &&
      !q.isError,
  );
  const dataVersionAction = useDataVersionAction(p, pullId, setDataError);
  const { clearPartialFailure, partialVersion } = dataVersionAction;
  const threadAccessLost =
    (t.error instanceof CommandError && [403, 404].includes(t.error.status)) ||
    (t.isSuccess &&
      !t.isFetching &&
      (t.data.thread.type !== "pr" || !!t.data.thread.deletedAt));
  useEffect(() => {
    if (threadAccessLost && partialVersion !== undefined) clearPartialFailure();
  }, [threadAccessLost, partialVersion, clearPartialFailure]);
  const fileTypes = useFileTypes(p.session, q.data?.projectId ?? "");
  const catalog = useCatalog(p.session);
  const merging = useMerging(p, pullId, q.data?.state === "open");
  const dataSummary = usePullData(
    p,
    pullId,
    q.data?.dataVersion,
    q.data?.state === "open" ||
      q.data?.state === "draft" ||
      q.data?.state === "files_merged",
  );
  const mentioned = useData(
    p,
    conversationCommands.listFiles,
    { threadId: pullId },
    !!t.data,
  );
  const channel = useData(
    p,
    conversationCommands.getChannel,
    { channelId: t.data?.thread.channelId ?? "" },
    !!t.data?.thread.channelId,
  );
  const replies = useData(p, conversationCommands.listReplies, {
      threadId: pullId,
    }),
    members = useData(p, accountCommands.listMembers, {
      includeDeactivated: true,
    }),
    shares = useData(p, conversationCommands.listShares, { threadId: pullId });
  const project = useData(
    p,
    projectCommands.get,
    { projectId: q.data?.projectId ?? "" },
    !!q.data?.projectId,
  );
  const localFolder = useLinkFolder(p.session, q.data?.projectId ?? "", () => {
    if (!q.data?.projectId) return;
    void client.invalidateQueries({
      queryKey: [...projectKey(p), "review-folder", q.data.projectId],
    });
    void client.invalidateQueries({
      queryKey: [...projectKey(p), "home-folder", q.data.projectId],
    });
  });
  const localFolderStatus = useQuery({
    queryKey: [...projectKey(p), "review-folder", q.data?.projectId ?? ""],
    enabled: hasProjectRuntime() && !!q.data?.projectId && !!project.data?.role,
    retry: false,
    queryFn: async (): Promise<"linked" | "unlinked" | "missing"> => {
      try {
        await localCommand("local.getStatus", {
          projectId: q.data?.projectId ?? "",
        });
        return "linked";
      } catch (error) {
        if (error instanceof LocalCommandError) {
          if (error.code === "not_connected") return "unlinked";
          if (error.code === "folder_missing") return "missing";
        }
        throw error;
      }
    },
  });
  const onLinkLocalFolder =
    hasProjectRuntime() &&
    project.data?.role &&
    (localFolderStatus.data === "unlinked" ||
      localFolderStatus.data === "missing")
      ? localFolder.link
      : undefined;
  const publicPullProject =
    t.data?.thread.publishedAt && !t.data.thread.isPrivate && !project.isError
      ? project.data
      : undefined;
  const repositoryAccess = useData(
    p,
    grantCommands.repository,
    { projectId: publicPullProject?.id ?? "" },
    !!publicPullProject,
  );
  const inaccessibleRepository =
    repositoryAccess.data?.accessible === false
      ? publicPullProject?.repository
      : undefined;
  const [section, setSection] = useState<PullRequestSection>("comments"),
    [active, setActive] = useState<{ path: string; threadId?: string }>(),
    [body, setBody] = useState(draft.body ?? ""),
    [isPrivate, setIsPrivate] = useState(draft.isPrivate ?? false),
    [verdict, setVerdict] = useState<"comment" | "approve" | "request_changes">(
      draft.verdict ?? "comment",
    );
  const [dataNotes, setDataNotes] = useState(draft.dataNotes ?? []);
  const [reviewed, setReviewed] = useState(() => {
    if (draft.reviewedHead && draft.reviewedVersion)
      return { head: draft.reviewedHead, version: draft.reviewedVersion };
    return undefined;
  });
  const [anchor, setAnchor] = useState<
      (DraftAnchor & { id: string; editing?: number }) | null
    >(null),
    [note, setNote] = useState(""),
    [lines, setLines] = useState(() =>
      (draft.comments ?? []).map((line) => ({
        ...line,
        id: line.id ?? createUuid(),
        headSha: line.headSha ?? draft.headSha,
      })),
    ),
    [reviewId, setReviewId] = useState(() => draft.id ?? createUuid());
  useEffect(() => {
    if (
      body ||
      lines.length ||
      dataNotes.length ||
      verdict !== "comment" ||
      isPrivate
    )
      writeStorage(
        p.storageKey,
        JSON.stringify({
          id: reviewId,
          body,
          verdict,
          isPrivate,
          comments: lines,
          dataNotes,
          headSha: lines[0]?.headSha,
          reviewedHead: reviewed?.head,
          reviewedVersion: reviewed?.version,
        }),
      );
    else removeStorage(p.storageKey);
  }, [
    body,
    lines,
    dataNotes,
    verdict,
    isPrivate,
    reviewId,
    reviewed,
    p.storageKey,
  ]);
  const extendedTimeline = useData(
    p,
    reviewDetails.timeline,
    {
      pullId,
      ...(q.data?.dataVersion && {
        includeDataComments: true,
        includeDataContext: true,
      }),
    },
    !!q.data,
  );
  const unsupportedComments =
    !!q.data?.dataVersion &&
    extendedTimeline.error instanceof CommandError &&
    extendedTimeline.error.status === 400 &&
    extendedTimeline.error.code === "invalid_input" &&
    /^Unrecognized keys?: "includeDataComments"(?:, "includeDataContext")?$/.test(
      refusedInput(extendedTimeline.error),
    );
  const legacyTimeline = useData(
    p,
    reviewDetails.timeline,
    { pullId },
    unsupportedComments,
  );
  const timeline = unsupportedComments ? legacyTimeline : extendedTimeline;
  const canReadReviews =
    !!project.data?.role && project.data.access === "granted";
  const privateReviews = useData(
    p,
    privateReviewCommands.list,
    { pullId },
    canReadReviews,
  );
  const unavailable = [q.error, fileQuery.error, t.error, project.error].some(
    (e) => e instanceof CommandError && [401, 403, 404].includes(e.status),
  );
  const liveFiles =
    unavailable || !publicGitHubPull || !q.isSuccess
      ? undefined
      : fileQuery.data;
  const comments = timeline.isError ? undefined : timeline.data?.comments;
  const diff = useReviewDiff(
    section === "diff" || anchor !== null || lines.length > 0,
    liveFiles,
    comments,
  );
  const shownFiles = section === "diff" ? diff.files : liveFiles;
  const localPatches = useLocalPullPatches(
    p,
    q.data?.projectId,
    shownFiles,
    localFolderStatus.data === "linked",
  );
  const summary = useData(
    p,
    reviewDetails.summary,
    { pullId },
    section === "summary" && !!q.data,
  );
  const [expansion, setExpansion] = useState<Record<string, boolean>>({});
  const [diffLine, setDiffLine] = useState<{
    path: string;
    head: string;
    line: number;
    side: "LEFT" | "RIGHT";
  }>();
  useEffect(() => {
    if (section === "diff" && active && !active.threadId)
      document
        .getElementById(`${formId}-${active.path}`)
        ?.scrollIntoView({ block: "nearest" });
  }, [active, section, formId]);
  const scrollToComment = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    // Pierre can mount the annotation before its line has a visible slot.
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.height === 0) return;
      observer.disconnect();
      element.scrollIntoView({ block: "center" });
      setActive(undefined);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const commentRef = (id: string) =>
    section === "diff" && active?.threadId === id ? scrollToComment : undefined;
  function focusDiffPatch(path: string) {
    document
      .getElementById(`${formId}-patch-${path}`)
      ?.focus({ preventScroll: true });
  }
  const focusInlineComment = useCallback(
    (input: HTMLTextAreaElement | null) => {
      if (!input) return;
      // The diff attaches its annotation slot in a layout effect. A textarea
      // mounted before that slot is visible cannot take focus yet.
      const frame = requestAnimationFrame(() => {
        input.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    },
    [],
  );
  function cancelInline() {
    if (section === "diff" && writingAt) focusDiffPatch(writingAt.path);
    setAnchor(null);
    setNote("");
  }
  const memberById = (id: string) =>
    members.data?.members.find((m) => m.id === id);
  const pendingAuthor = memberById(p.session.member.id);
  function person(id: string) {
    const member = memberById(id);
    return { name: member?.name ?? id, avatarSrc: member?.avatar ?? undefined };
  }
  const dataJump = useDataDiffJump(section === "diff");
  const action = useAction(p);
  const stateKey = [...projectKey(p), "pull-state", pullId];
  const stateChanging =
    useIsMutating({ mutationKey: stateKey, exact: true }) > 0;
  const stateChange = useMutation({
    mutationKey: stateKey,
    mutationFn: (next: z.input<typeof c.change.input>["action"]) =>
      p.command(c.change, { pullId, action: next }),
    onSuccess: () => client.invalidateQueries({ queryKey: projectKey(p) }),
  });
  const joinKey = [
    ...conversationKey(p),
    "review-channel-join",
    channel.data?.id,
  ];
  const joining = useIsMutating({ mutationKey: joinKey, exact: true }) > 0;
  const join = useMutation({
    mutationKey: joinKey,
    mutationFn: (channelId: string) =>
      p.command(conversationCommands.joinChannel, { channelId }),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: projectKey(p) }),
        client.invalidateQueries({ queryKey: conversationKey(p) }),
      ]),
  });
  const refreshRequest = useRef<{
    pullId: string;
    promise: Promise<unknown>;
  }>(undefined);
  const { command } = p;
  const refreshPull = useCallback(
    (id: string) => {
      if (refreshRequest.current?.pullId === id)
        return refreshRequest.current.promise;
      const promise = command(c.refresh, { pullId: id }).finally(() => {
        if (refreshRequest.current?.promise === promise)
          refreshRequest.current = undefined;
      });
      refreshRequest.current = { pullId: id, promise };
      return promise;
    },
    [command],
  );
  const refreshKey = [...projectKey(p), "pull-refresh", pullId];
  const refresh = useMutation({
    mutationKey: refreshKey,
    mutationFn: () => refreshPull(pullId),
    onSuccess: () => client.invalidateQueries({ queryKey: projectKey(p) }),
  });
  const isDataOnlyPull =
    t.isSuccess &&
    (t.data.standaloneDataPull ||
      (q.error instanceof CommandError && q.error.status === 404)) &&
    t.data.thread.type === "pr" &&
    !t.data.thread.isPrivate &&
    !t.data.thread.deletedAt;
  const pullReadRef = useRef<{
    pullId: string;
    replyId: string | null;
    keys: string[];
  }>(undefined);
  const pullDetailKeys = t.data?.detailNoticeKeys;
  const pullReplies = replies.data?.threads;
  const canMarkPullRead =
    t.isSuccess &&
    !t.isFetching &&
    t.data.thread.type === "pr" &&
    !t.data.thread.deletedAt &&
    replies.isSuccess &&
    !replies.isFetching &&
    (q.isSuccess || isDataOnlyPull);
  useEffect(() => {
    if (!canMarkPullRead) return;
    const keys = pullDetailKeys ?? [];
    const lastVisibleReplyId =
      section === "comments" ? (pullReplies?.at(-1)?.id ?? null) : null;
    if (!keys.length && !lastVisibleReplyId) return;
    const mark = () => {
      if (document.visibilityState !== "visible") return;
      const prior = pullReadRef.current;
      if (
        prior?.pullId === pullId &&
        prior.replyId === lastVisibleReplyId &&
        keys.every((k) => prior.keys.includes(k))
      )
        return;
      const next = { pullId, replyId: lastVisibleReplyId, keys };
      pullReadRef.current = next;
      void p
        .command(conversationCommands.readThread, {
          threadId: pullId,
          lastVisibleReplyId,
          detailNoticeKeys: keys,
        })
        .then(
          () => client.invalidateQueries({ queryKey: conversationKey(p) }),
          () => {
            if (pullReadRef.current === next) pullReadRef.current = undefined;
          },
        );
    };
    mark();
    window.addEventListener("focus", mark);
    document.addEventListener("visibilitychange", mark);
    return () => {
      window.removeEventListener("focus", mark);
      document.removeEventListener("visibilitychange", mark);
    };
  }, [
    canMarkPullRead,
    isDataOnlyPull,
    section,
    pullId,
    pullDetailKeys,
    pullReplies,
    p.command,
    p.session,
    client,
  ]);
  // The frame waits for the matching row in its own pane. Its list can
  // mount later than listReplies, e.g. after loading a GitHub timeline.
  const targetActivityId = p.location.activityId;
  const targetReplyId = p.location.replyId;
  useEffect(() => {
    if (targetReplyId || targetActivityId) setSection("comments");
  }, [targetReplyId, targetActivityId, p.revealMark]);
  const lastSync = Date.parse(q.data?.lastSyncedAt ?? "");
  const syncStale =
    q.data?.state !== "merged" &&
    !!publicPullProject &&
    !publicPullProject.archived &&
    !inaccessibleRepository &&
    q.dataUpdatedAt - lastSync >= syncMaxAge;
  // 03 GH-08: refresh PR state from GitHub when opening a PR thread (unless already stale >15m).
  const initialPullId = q.data?.threadId;
  const initialLastSynced = q.data?.lastSyncedAt;
  useEffect(() => {
    if (!initialPullId || autoRefreshedPull.current === initialPullId) return;
    // Decide once when opening the PR. A manual refresh must not rearm it.
    autoRefreshedPull.current = initialPullId;
    if (
      initialLastSynced &&
      Date.now() - Date.parse(initialLastSynced) >= syncMaxAge
    )
      return;
    void refreshPull(initialPullId).catch(() => {});
  }, [initialPullId, initialLastSynced, refreshPull]);
  if (
    t.data?.thread.isPrivate &&
    t.data.thread.type === "pr" &&
    !t.data.thread.deletedAt &&
    !t.isError
  )
    return <PrivatePullData p={p} threadId={pullId} />;
  if (isDataOnlyPull)
    return (
      <DataPullThread
        checkingAccess={t.isFetching}
        section={section}
        setSection={setSection}
        onAddReaction={() =>
          setPostDialog({ thread: t.data.thread, operation: "react" })
        }
        onSelectPost={setPostDialog}
        reactionDialog={
          postDialog &&
          channel.data && (
            <ThreadMenu
              {...p}
              selected={postDialog}
              channel={channel.data}
              parentPrivate={false}
              onClose={() => {
                setPostDialog(null);
                if (postDialog.operation !== "react") void t.refetch();
              }}
            />
          )
        }
        dropdownSelection={dropdownSelection}
        key={JSON.stringify([
          p.session.workspace.id,
          p.session.member.id,
          pullId,
        ])}
        p={p}
        pullId={pullId}
        thread={t.data.thread}
        parents={t.data.ancestors}
        person={person}
        membersLoadState={
          members.isError ? "error" : members.isPending ? "loading" : undefined
        }
        onRetryMembers={
          members.isError ? () => void members.refetch() : undefined
        }
        selected={dataTarget}
        select={selectDataTarget}
        failure={dataError}
        setFailure={setDataError}
        versionAction={dataVersionAction}
      />
    );
  if (q.error || t.error)
    return (
      <LoadErrorEmpty
        message="Couldn't load this pull request."
        error={q.error ?? t.error}
        onRetry={() => {
          void q.refetch();
          void t.refetch();
        }}
      />
    );
  if (!q.data)
    return (
      <p className="p-4" role="status">
        Loading pull request…
      </p>
    );
  const pr = q.data,
    version = shownFiles,
    files = withLocalPatches(version?.files ?? [], localPatches),
    head = version?.headSha ?? pr.headSha,
    filesMerged = pr.state === "files_merged",
    open = pr.state === "open" || pr.state === "draft",
    writable =
      !!project.data?.role &&
      !project.data.archived &&
      project.data.access === "granted";
  const reviewChannel = channel.isSuccess ? channel.data : undefined;
  const canWriteReview = writable && !!reviewChannel?.canPost;
  const reviewSize = p.placement === "main" ? "standard" : "compact";
  const canWriteFileReview = canWriteReview && open && !filesMerged;
  const joinReviewChannel =
    writable &&
    reviewChannel?.type === "project" &&
    !reviewChannel.joined &&
    !reviewChannel.archived
      ? reviewChannel.id
      : undefined;
  const filesByPath = new Map(files.map((file) => [file.filename, file]));
  function memberProfile(id: string) {
    const member = members.isSuccess ? memberById(id) : undefined;
    if (!member) return;
    const isSelf = id === p.session.member.id;
    return (
      <ProfilePopoverContent
        member={{ ...member, avatarUrl: member.avatar ?? undefined }}
        isSelf={isSelf}
        onAction={(choice) => {
          if (choice === "copy-email") {
            void copyAccountText(member.email, "Email copied");
          } else if (choice === "edit-profile" && isSelf) {
            window.dispatchEvent(
              new CustomEvent("work-system:open-settings", {
                detail: { section: "profile" },
              }),
            );
          } else if (choice === "message" && !isSelf && member.active) {
            action.mutate(async () => {
              const dm = await p.command(conversationCommands.openDirect, {
                memberId: id,
              });
              p.navigate({ kind: "channel", id: dm.id, title: dm.name });
            });
          }
        }}
      />
    );
  }
  const name = (id: string) => person(id).name;
  const openThread = (id: string) =>
    p.navigate({ kind: "thread", id }, { target: "drawer" });
  function openReviewAction(
    id: string,
    operation: "react" | "share",
    anchor?: Element,
  ) {
    if (!reviewChannel || (operation === "react" && !canWriteReview)) return;
    const request = ++reviewRowRequest.current;
    void p.command(conversationCommands.getThread, { threadId: id }).then(
      ({ thread }) => {
        if (request !== reviewRowRequest.current) return;
        if (
          thread.deletedAt ||
          (operation === "share" &&
            (thread.isPrivate || thread.dataReviewDiscussion))
        )
          return;
        setPostDialog({ thread, operation, anchor });
      },
      (error) => {
        if (request === reviewRowRequest.current)
          notifyFailure(notices, "Couldn't open this comment.", error);
      },
    );
  }
  const mixedHeads = lines.some((line) => line.headSha !== head);
  const mixedHeadInput =
    "diffPosition" in c.review.input.shape.comments.unwrap().element.shape;
  const pendingPositions = lines.map((line) => draftPosition(line, version));
  const writingAt = anchor && draftPosition(anchor, version);
  function refreshDiff() {
    const next = liveFiles;
    if (!next || !diff.newCommits) return;
    if (anchor && !draftPosition(anchor, next)) {
      if (note.trim()) {
        const { editing, ...origin } = anchor;
        const item = {
          ...origin,
          headSha: origin.headSha,
          body: note,
        };
        setLines((previous) =>
          editing === undefined
            ? [...previous, item]
            : previous.map((line, i) => (i === editing ? item : line)),
        );
      }
      setAnchor(null);
      setNote("");
    }
    diff.refresh();
  }
  function writeInline(
    path: string,
    line: number,
    side: "LEFT" | "RIGHT",
    editing?: number,
  ) {
    if (!canWriteFileReview) return false;
    const origin = editing === undefined ? undefined : lines[editing];
    if (origin) setAnchor({ ...origin, editing });
    else {
      const point = reviewLine(filesByPath.get(path)?.patch ?? "", side, line);
      if (!point) return false;
      setAnchor({ ...point, side, path, headSha: head, id: createUuid() });
    }
    setNote(editing === undefined ? "" : (lines[editing]?.body ?? ""));
    return true;
  }

  function diffKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!acceptsRowShortcut(event.nativeEvent) || event.shiftKey) return;
    const container = event.currentTarget;
    if (!(event.target instanceof Element) || !container.contains(event.target))
      return;
    const file = event.target.closest<HTMLElement>("[data-review-diff-file]");
    const key = event.key.toLowerCase();
    if (key === "c") {
      const patch = event.target.closest<HTMLElement>(
        "[data-review-diff-patch]",
      );
      if (
        !anchor &&
        diffLine &&
        diffLine.head === head &&
        patch?.dataset.reviewDiffPatch === diffLine.path &&
        writeInline(diffLine.path, diffLine.line, diffLine.side)
      )
        event.preventDefault();
      return;
    }
    if (key !== "j" && key !== "k") return;
    const entries = Array.from(
      container.querySelectorAll<HTMLElement>("[data-review-diff-file]"),
    );
    const index = file ? entries.indexOf(file) : -1;
    const next =
      entries[
        index < 0
          ? key === "j"
            ? 0
            : entries.length - 1
          : index + (key === "j" ? 1 : -1)
      ];
    if (!next) return;
    event.preventDefault();
    setDiffLine(undefined);
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "start" });
  }

  function patchFor(
    path: string,
    diffStyle: DiffView,
    range?: { startLine: number; endLine: number },
    keyboardReview = false,
  ) {
    const f = filesByPath.get(path);
    if (!f?.patch) return null;
    const patch = range
      ? f.patch
          .split(/(?=^@@ )/m)
          .filter((hunk) => {
            const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(hunk);
            if (!match) return false;
            const first = Number(match[1]),
              last = first + Number(match[2] ?? 1) - 1;
            return first <= range.endLine && last >= range.startLine;
          })
          .join("")
      : f.patch;
    if (!patch) return null;
    const published = (comments ?? []).flatMap((item) => {
      const position = diff.position(item, head);
      return position?.path === path
        ? [
            {
              ...item,
              path: position.path,
              line: position.line,
              side: position.side,
            },
          ]
        : [];
    });
    const pending = lines.flatMap((item, index) => {
      const position = pendingPositions[index];
      return position?.path === path ? [{ ...item, ...position, index }] : [];
    });
    const writing =
      anchor && writingAt?.path === path
        ? { ...anchor, ...writingAt }
        : undefined;
    const positions = new Map<
      string,
      { lineNumber: number; side: "additions" | "deletions" }
    >();
    for (const item of [
      ...published,
      ...pending,
      ...(writing ? [writing] : []),
    ]) {
      const side = item.side === "LEFT" ? "deletions" : "additions";
      positions.set(`${side}-${item.line}`, { lineNumber: item.line, side });
    }
    const write = (line: number, side: "LEFT" | "RIGHT", editing?: number) =>
      writeInline(path, line, side, editing);
    const selection =
      keyboardReview && diffLine?.path === path && diffLine.head === head
        ? diffLine
        : undefined;
    const selectSide = selection?.side === "LEFT" ? "deletions" : "additions";
    return (
      <PatchDiff
        patch={`--- a/${f.previous_filename ?? path}\n+++ b/${path}\n${patch}\n`}
        style={diffThemeStyle}
        selectedLines={
          selection
            ? { start: selection.line, end: selection.line, side: selectSide }
            : keyboardReview
              ? null
              : undefined
        }
        options={{
          ...diffOptions,
          diffStyle,
          enableGutterUtility: canWriteFileReview,
          onGutterUtilityClick: (range) =>
            write(
              range.end,
              (range.endSide ?? range.side) === "deletions" ? "LEFT" : "RIGHT",
            ),
          onLineClick: (event) => {
            const side =
              event.annotationSide === "deletions" ? "LEFT" : "RIGHT";
            if (!keyboardReview) {
              write(event.lineNumber, side);
              return;
            }
            if (!reviewLine(f.patch ?? "", side, event.lineNumber)) return;
            setDiffLine({ path, head, line: event.lineNumber, side });
            focusDiffPatch(path);
          },
        }}
        lineAnnotations={[...positions.values()]}
        renderAnnotation={({ lineNumber, side }) => {
          const coordinate = side === "deletions" ? "LEFT" : "RIGHT";
          const here = (item: { line: number; side: string }) =>
            item.line === lineNumber && item.side === coordinate;
          return (
            <DiffCommentThread>
              {published.filter(here).map((item) => {
                const review = timeline.data?.reviews.find(
                  (r) => r.threadId === item.reviewId,
                );
                return (
                  <div key={item.threadId} ref={commentRef(item.threadId)}>
                    <ThreadRow
                      size="compact"
                      author={
                        item.authorId !== undefined
                          ? projectAuthor(
                              { ...item, authorId: item.authorId },
                              person,
                            )
                          : review
                            ? projectAuthor(review, person)
                            : { name: "Reviewer" }
                      }
                      {...(review
                        ? reviewTime(item.createdAt ?? review.createdAt)
                        : { timestamp: "" })}
                      actions={
                        <ReviewCommentActions
                          id={item.threadId}
                          replyCount={item.replyCount}
                          replyLabel={inlineReviewReplyLabel(
                            item.path,
                            item.line,
                            item.replyCount,
                          )}
                          canReact={canWriteReview}
                          openThread={openThread}
                          onAction={openReviewAction}
                        />
                      }
                    >
                      <InlineReviewBody
                        {...p}
                        projectId={pr.projectId}
                        comment={item}
                      />
                    </ThreadRow>
                  </div>
                );
              })}
              {pending
                .filter(here)
                .filter((item) => item.index !== writing?.editing)
                .map((item) => (
                  <div key={item.id} ref={commentRef(item.id)}>
                    <ThreadRow
                      size="compact"
                      author={{
                        name: pendingAuthor?.name ?? p.session.member.name,
                        avatarSrc: pendingAuthor?.avatar ?? undefined,
                      }}
                      timestamp=""
                      headerAction={
                        <>
                          <Badge variant="outline">Pending</Badge>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              write(item.line, item.side, item.index)
                            }
                          >
                            Edit
                          </Button>
                        </>
                      }
                    >
                      <MarkdownView source={item.body} />
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setLines(lines.filter((_, i) => i !== item.index));
                          setAnchor(null);
                        }}
                      >
                        Remove
                      </Button>
                    </ThreadRow>
                  </div>
                ))}
              {canWriteFileReview && writing && here(writing) && (
                <form
                  ref={commentRef(writing.id)}
                  className="grid gap-2 p-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!canWriteFileReview || !note.trim() || !anchor) return;
                    const { editing, ...origin } = anchor;
                    const item = {
                      ...origin,
                      headSha: origin.headSha,
                      body: note.trim(),
                    };
                    setLines(
                      editing === undefined
                        ? [...lines, item]
                        : lines.map((previous, i) =>
                            i === editing ? item : previous,
                          ),
                    );
                    if (keyboardReview) focusDiffPatch(path);
                    setAnchor(null);
                    setNote("");
                  }}
                >
                  <Textarea
                    ref={focusInlineComment}
                    required
                    aria-label={`Inline comment on ${path} line ${lineNumber}`}
                    placeholder="Inline comment"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    onKeyDown={(event) => {
                      if (
                        event.nativeEvent.isComposing ||
                        event.nativeEvent.keyCode === 229
                      )
                        return;
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        cancelInline();
                      } else if (
                        event.key === "Enter" &&
                        (event.metaKey || event.ctrlKey) &&
                        !event.shiftKey &&
                        !event.altKey
                      ) {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!event.repeat)
                          event.currentTarget.form?.requestSubmit();
                      }
                    }}
                  />
                  <div className="flex gap-2">
                    <Button type="submit" size="sm" disabled={!note.trim()}>
                      {writing.editing === undefined
                        ? "Add to review"
                        : "Save comment"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={cancelInline}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              )}
            </DiffCommentThread>
          );
        }}
      />
    );
  }
  const rawChangedFiles = files.map((f) => ({
    path: f.filename,
    additions: f.additions,
    deletions: f.deletions,
    lineCountsAvailable: f.isBinary !== true,
  }));
  const folders =
      version?.folderEntries && fileTypes.data
        ? pullFileFolders(
            version.files,
            fileTypes.data.types,
            version.folderEntries,
          )
        : (version?.folders ?? []),
    folderByLeaf = new Map(
      folders.flatMap((folder) =>
        folder.paths.map((path) => [path, folder] as const),
      ),
    );
  const grouped = new Map<
    string,
    {
      path: string;
      additions: number;
      deletions: number;
      entries: typeof rawChangedFiles;
    }
  >();
  for (const file of rawChangedFiles) {
    const path = folderByLeaf.get(file.path)?.path ?? file.path;
    const group = grouped.get(path) ?? {
      path,
      additions: 0,
      deletions: 0,
      entries: [],
    };
    if (file.lineCountsAvailable) {
      group.additions += file.additions;
      group.deletions += file.deletions;
    }
    group.entries.push(file);
    grouped.set(path, group);
  }
  function fileMenu(path: string, presentAtHead: boolean) {
    if (
      !version ||
      !fileQuery.isSuccess ||
      !project.isSuccess ||
      !t.isSuccess ||
      inaccessibleRepository
    )
      return;
    const ref = version.headSha;
    const canOpen =
      presentAtHead &&
      gitCommitSha.safeParse(ref).success &&
      relativeFilePath.safeParse(path).success;
    return {
      revision: ref,
      onOpenFile: canOpen
        ? () =>
            p.navigate(
              fileLoc(pr.projectId, path, {
                ref,
                refOrigin: { kind: "pull", pullId: pr.threadId },
              }),
              { element: "file" },
            )
        : undefined,
      onCopyPath: () => action.mutate(() => copyText(path)),
    };
  }
  const changedFiles = [...grouped.values()].map(({ entries, ...file }) => {
    const folder = folders.find((row) => row.path === file.path);
    const status = filesByPath.get(file.path)?.status;
    return {
      ...file,
      lineCountsAvailable: entries.some((entry) => entry.lineCountsAvailable),
      containedFiles: folder
        ? entries.map((child) => {
            const status = filesByPath.get(child.path)?.status;
            return {
              ...child,
              menu: fileMenu(
                child.path,
                status !== undefined && status !== "removed",
              ),
            };
          })
        : undefined,
      menu: folder?.presentAtHead
        ? undefined
        : fileMenu(
            file.path,
            !folder && status !== undefined && status !== "removed",
          ),
      openIn:
        folder && version
          ? pullFolderAction(
              p.navigate,
              pr.projectId,
              pr.threadId,
              version.headSha,
              folder,
              fileTypes.data?.types.some(
                (type) => type.pluginId === folder.type.pluginId && type.dev,
              )
                ? "dev"
                : "installed",
            )
          : undefined,
    };
  });
  const isExpanded = (path: string) => {
    if (expansion[path] !== undefined) return expansion[path];
    if (
      folders.some((folder) => folder.path === path) ||
      (/\.svg$/i.test(path) && !!changePreview(path))
    )
      return false;
    // 03 PT-07: files with >400 changed lines and deleted files start collapsed.
    const meta = filesByPath.get(path);
    if (
      meta &&
      (meta.status === "removed" || meta.additions + meta.deletions > 400)
    )
      return false;
    return true;
  };
  /**
   * Before and After of a custom file or of a plain file its default File
   * previews (07 CF-16, CF-22). Before is the merge base, After the head.
   */
  function changePreview(path: string) {
    if (!version) return;
    const folder = folders.find((row) => row.path === path);
    const kind: "file" | "folder" = folder ? "folder" : "file";
    const name = path.split("/").at(-1) ?? "";
    const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    const type = fileTypes.data?.types.find(
      (row) =>
        row.kind === kind &&
        row.extension === extension &&
        (folder ? row.pluginId === folder.type.pluginId : row.isDefault),
    );
    const leaves = (folder?.paths ?? [path]).map((leaf) =>
      filesByPath.get(leaf),
    );
    const plugin = changePreviewPlugin(
      catalog.rows,
      type,
      path,
      kind,
      !folder && !!leaves[0]?.isBinary,
    );
    const added = leaves.every((leaf) => leaf?.status === "added");
    const removed = leaves.every((leaf) => leaf?.status === "removed");
    const mergeBase = version.mergeBaseSha;
    if (!plugin || (!added && !mergeBase)) return;
    // A renamed custom file keeps its original folder when every inner file moved with it.
    const origins = new Set(
      (folder?.paths ?? [path]).map((leaf) => {
        const previous = filesByPath.get(leaf)?.previous_filename;
        const rest = leaf.slice(path.length);
        return previous?.endsWith(rest)
          ? previous.slice(0, previous.length - rest.length)
          : path;
      }),
    );
    const [origin] = origins;
    const before: ChangeVersion | undefined =
      added || !mergeBase
        ? undefined
        : {
            path: origins.size === 1 && origin ? origin : path,
            ref: mergeBase,
            refOrigin: { kind: "project" },
          };
    const after: ChangeVersion | undefined = removed
      ? undefined
      : {
          path,
          ref: version.headSha,
          refOrigin: { kind: "pull", pullId: pr.threadId },
        };
    return { kind, plugin, before, after };
  }
  function openFileDiff(path: string, threadId?: string) {
    const outer = folderByLeaf.get(path)?.path ?? path;
    setExpansion((prev) => ({ ...prev, [outer]: true, [path]: true }));
    setActive({ path, threadId });
    setSection("diff");
  }
  const results = latestReviewResults(timeline.data?.reviews ?? []);
  const requestedLogins = new Set(
    pr.reviewers.map((login) => login.toLowerCase()),
  );
  const candidates: ReviewerCandidate[] = (project.data?.members ?? [])
    .filter((m) => m.githubLogin && m.userId !== pr.authorId)
    .map((m) => ({
      id: m.userId,
      ...person(m.userId),
      requested: requestedLogins.has(m.githubLogin?.toLowerCase() ?? ""),
      review: results.get(m.userId),
    }));
  const shownReviewers = reviewerGroup(
    submittedPeople(timeline.data?.reviews ?? [], person),
    timeline.data?.reviews ?? [],
    requestedPeople(pr, project.data?.members ?? [], person),
  );
  const isAuthor = pr.authorId === p.session.member.id;
  const publicCommentOnlyReason =
    !open && !filesMerged
      ? "Only comments are available on a closed or merged pull request"
      : isAuthor
        ? "You can't approve or request changes on your own pull request"
        : undefined;
  const privateCommentOnlyReason =
    publicCommentOnlyReason ??
    (filesMerged
      ? "Submit a public review to approve the remaining data changes"
      : undefined);
  const commentOnlyReason = isPrivate
    ? privateCommentOnlyReason
    : publicCommentOnlyReason;
  const submittedVerdict = commentOnlyReason ? "comment" : verdict;
  const visiblePrivate =
    canReadReviews &&
    !unavailable &&
    !(
      privateReviews.error instanceof CommandError &&
      [401, 403, 404].includes(privateReviews.error.status)
    )
      ? (privateReviews.data?.reviews ?? [])
      : [];
  const currentSummary =
    dataSummary.isSuccess &&
    dataSummary.fetchStatus === "idle" &&
    !unavailable &&
    dataSummary.data.dataVersion === pr.dataVersion
      ? dataSummary.data
      : undefined;
  const readableData = new Set(
    currentSummary?.databases.flatMap((db) =>
      db.access === "visible" ? [db.rdbId] : [],
    ),
  );
  function openDataTarget(id: string, noteId?: string) {
    setActive(undefined);
    dataJump.request(id, noteId);
    setDataError("");
    setSection("diff");
  }
  const saved =
    currentSummary &&
    timeline.isSuccess &&
    timeline.fetchStatus === "idle" &&
    replies.isSuccess &&
    replies.fetchStatus === "idle" &&
    q.fetchStatus === "idle"
      ? timeline.data
      : undefined;
  const savedNotes = reviewDataNotes(
    pullId,
    currentSummary,
    saved?.dataComments,
    { replies: replies.data?.threads, reviews: saved?.reviews, person },
  );
  const reviewNotes = new Map<string, ReactNode[]>();
  function addReviewNote(id: string, node: ReactNode) {
    const notes = reviewNotes.get(id);
    if (notes) notes.push(node);
    else reviewNotes.set(id, [node]);
  }
  for (const [i, { comment: note, targetId, byline }] of savedNotes.entries()) {
    if (targetId)
      addReviewNote(
        note.data_anchor.changeId,
        <DataDiffNote
          key={note.threadId ?? note.reviewId + ":" + i}
          comment={note}
          byline={byline}
        />,
      );
  }
  for (const note of dataNotes) {
    if (
      canWriteReview &&
      !action.isPending &&
      readableData.has(note.rdb) &&
      note.version === pr.dataVersion &&
      note.head === head
    )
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
  }
  const currentNotes = dataNotes.every(
    (note) =>
      !isPrivate &&
      readableData.has(note.rdb) &&
      note.head === head &&
      note.version === pr.dataVersion,
  );
  const currentData =
    !isPrivate &&
    !unavailable &&
    pr.dataVersion &&
    dataSummary.isSuccess &&
    !dataSummary.isFetching &&
    dataSummary.data.dataVersion === pr.dataVersion
      ? dataSummary.data
      : undefined;
  const summarySections = summary.data?.sections ?? [];
  const fileSections = summarySections.filter((section) => !section.rdbId);
  const fileGroupCount = fileSections.length;
  const summaryGroupCount =
    fileGroupCount +
    (currentData?.databases.filter((db) => db.access === "visible").length ??
      0);
  const mixedVerdict =
    !!pr.dataVersion &&
    !isPrivate &&
    (submittedVerdict !== "comment" || dataNotes.length > 0);
  const currentReview =
    !mixedVerdict ||
    (dataSummary.isSuccess &&
      !dataSummary.isFetching &&
      reviewed?.head === head &&
      reviewed?.version === pr.dataVersion &&
      dataSummary.data.dataVersion === pr.dataVersion);
  function chooseVerdict(next: typeof verdict) {
    setVerdict(next);
    setReviewed(
      pr.dataVersion && head ? { head, version: pr.dataVersion } : undefined,
    );
  }
  const canSubmit =
    online &&
    currentReview &&
    currentNotes &&
    canWriteReview &&
    !!head &&
    !diff.newCommits &&
    (!filesMerged || isPrivate || lines.length === 0) &&
    (!mixedHeads || (mixedHeadInput && lines.every((line) => line.headSha))) &&
    !action.isPending &&
    (!!body.trim() ||
      !!lines.length ||
      dataNotes.length > 0 ||
      submittedVerdict === "approve");
  const submit = () => {
    if (!canSubmit || !head) return;
    action.mutate(async () => {
      const input = {
        pullId,
        id: reviewId,
        body,
        verdict: submittedVerdict,
        ...(pr.dataVersion &&
          !isPrivate && {
            expectedDataVersion: mixedVerdict
              ? reviewed?.version
              : pr.dataVersion,
          }),
        headSha: head,
        comments: lines,
        ...(dataNotes.length && {
          dataComments: dataNotes.map(({ data_anchor, body }) => ({
            data_anchor,
            body,
          })),
        }),
      };
      if (isPrivate)
        await p.command(privateReviewCommands.save, {
          ...input,
          dataComments: dataNotes.length
            ? dataNotes.map(({ id, data_anchor, body }) => ({
                id,
                data_anchor,
                body,
              }))
            : undefined,
          expectedDataVersion: pr.dataVersion || undefined,
          expectedVersion: 0,
        });
      else {
        try {
          await p.command(c.review, input);
        } catch (error) {
          if (
            error instanceof CommandError &&
            error.code === "review_already_submitted"
          )
            setReviewId(createUuid());
          if (
            error instanceof CommandError &&
            [403, 404, 409].includes(error.status)
          )
            await Promise.all([
              q.refetch(),
              channel.refetch(),
              dataSummary.refetch(),
            ]);
          throw error;
        }
      }
      setReviewId(createUuid());
      setLines([]);
      setDataNotes([]);
      setBody("");
      setVerdict("comment");
      setIsPrivate(false);
      setSection("comments");
    });
  };
  const changeState = (next: z.input<typeof c.change.input>["action"]) => {
    if (!client.isMutating({ mutationKey: stateKey, exact: true }))
      stateChange.mutate(next);
  };
  const headerStateAction =
    pr.state === "draft"
      ? "ready"
      : pr.state === "closed"
        ? "reopen"
        : undefined;
  const refreshFromGitHub = () => {
    if (!client.isMutating({ mutationKey: refreshKey, exact: true }))
      refresh.mutate();
  };
  const refreshError = refresh.submittedAt >= lastSync ? refresh.error : null;
  const menu = [
    ...(t.data && reviewChannel
      ? [
          {
            label: "Share",
            icon: <Share2Icon aria-hidden />,
            run: () =>
              setPostDialog({ thread: t.data.thread, operation: "share" }),
          },
          ...(writable && t.data.thread.authorId === p.session.member.id
            ? [
                {
                  label: "Edit",
                  icon: <PencilIcon aria-hidden />,
                  run: () =>
                    setPostDialog({
                      thread: t.data.thread,
                      operation: "edit",
                    }),
                },
              ]
            : []),
        ]
      : []),
    {
      label: "Open in GitHub",
      icon: <ExternalLinkIcon aria-hidden />,
      run: () => window.open(pr.url, "_blank", "noopener,noreferrer"),
    },
    {
      label: "Refresh from GitHub",
      icon: <RotateCwIcon aria-hidden />,
      run: refreshFromGitHub,
    },
    ...(writable && open
      ? [
          {
            label:
              pr.state === "draft" ? "Ready for review" : "Convert to draft",
            icon:
              pr.state === "draft" ? (
                <GitPullRequestIcon aria-hidden />
              ) : (
                <GitPullRequestDraftIcon aria-hidden />
              ),
            disabled: stateChanging,
            run: () => changeState(pr.state === "draft" ? "ready" : "draft"),
          },
        ]
      : []),
    ...(writable && pr.state !== "merged" && pr.state !== "files_merged"
      ? [
          {
            label: open ? "Close pull request" : "Reopen pull request",
            icon: open ? (
              <GitPullRequestClosedIcon aria-hidden />
            ) : (
              <GitPullRequestIcon aria-hidden />
            ),
            disabled: stateChanging,
            run: () => changeState(open ? "close" : "reopen"),
          },
        ]
      : []),
    ...(writable
      ? [
          {
            label: "Regenerate summary",
            icon: <RotateCwIcon aria-hidden />,
            run: () =>
              action.mutate(() =>
                p.command(reviewDetails.summary, {
                  pullId,
                  regenerate: true,
                }),
              ),
          },
        ]
      : []),
    {
      label: "Copy branch name",
      icon: <CopyIcon aria-hidden />,
      run: () => action.mutate(() => copyText(pr.headBranch)),
    },
  ];
  return (
    <ThreadScreen
      className="flex-1 overflow-clip"
      composer={
        <div className="flex max-h-[50%] min-w-0 shrink-0 flex-col">
          {joinReviewChannel ? (
            <div className="flex flex-wrap items-center gap-3 p-4">
              <p>Join this channel to submit a review.</p>
              <Button
                aria-busy={joining || undefined}
                disabled={joining}
                onClick={() => {
                  if (!client.isMutating({ mutationKey: joinKey, exact: true }))
                    join.mutate(joinReviewChannel);
                }}
              >
                {joining && <Spinner aria-hidden />}
                {joining ? "Joining channel…" : "Join channel"}
              </Button>
              {join.error && (
                <p role="alert" className="basis-full text-sm text-destructive">
                  {failureText("Couldn't join the channel.", join.error)}
                </p>
              )}
            </div>
          ) : writable && !canWriteReview ? (
            channel.error ? (
              <LoadErrorLine
                className="p-4"
                message="Couldn't check channel access."
                error={channel.error}
                onRetry={() => void channel.refetch()}
              />
            ) : (
              <p role="status" className="p-4">
                {channel.isPending
                  ? "Checking channel access…"
                  : "This conversation is read-only."}
              </p>
            )
          ) : null}
          {canWriteReview && (
            <ReviewComposer
              inlineComments={
                (lines.length > 0 || dataNotes.length > 0) && (
                  <section
                    className="grid max-h-28 gap-1 overflow-y-auto pb-2"
                    aria-label="Inline comments"
                  >
                    <span className="text-sm font-medium">
                      {lines.length + dataNotes.length} inline{" "}
                      {lines.length + dataNotes.length === 1
                        ? "comment"
                        : "comments"}
                    </span>
                    {filesMerged && !isPrivate && lines.length > 0 && (
                      <p role="status">
                        Remove file comments before sending. The files have
                        already been merged.
                      </p>
                    )}
                    {lines.map((line, index) => {
                      const position = draftPosition(line, diff.files);
                      const label = `${position?.path ?? line.path}:${position?.line ?? line.line}`;
                      return (
                        <div
                          key={line.id}
                          className="flex min-w-0 items-center gap-2"
                        >
                          <Button
                            size="xs"
                            variant="link"
                            disabled={!position}
                            onClick={() =>
                              position && openFileDiff(position.path, line.id)
                            }
                          >
                            {label}
                          </Button>
                          {!position && (
                            <Badge variant="outline">Outdated</Badge>
                          )}
                          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
                            {firstLine(line.body)}
                          </span>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Remove comment on ${label}`}
                            onClick={() => {
                              setAnchor(null);
                              setLines(lines.filter((_, i) => i !== index));
                            }}
                          >
                            <X />
                          </Button>
                        </div>
                      );
                    })}
                    {dataNotes.map((note) => (
                      <div key={note.id} className="flex items-center gap-2">
                        {readableData.has(note.rdb) ? (
                          <>
                            <div className="min-w-0 flex-1">
                              {"column" in note.data_anchor && (
                                <p
                                  className="truncate text-xs font-medium text-muted-foreground"
                                  title={note.data_anchor.column}
                                >
                                  {note.data_anchor.column}
                                </p>
                              )}
                              <p className="truncate">
                                {note.location && note.location + " · "}
                                {firstLine(note.body)}
                              </p>
                            </div>
                            {(note.version !== pr.dataVersion ||
                              note.head !== head) && (
                              <Badge variant="amber">Outdated</Badge>
                            )}
                          </>
                        ) : (
                          <span>Hidden data comment</span>
                        )}
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Remove data comment"
                          onClick={() =>
                            setDataNotes(
                              dataNotes.filter((n) => n.id !== note.id),
                            )
                          }
                        >
                          <X />
                        </Button>
                      </div>
                    ))}
                    {mixedHeads && !mixedHeadInput && (
                      <p role="alert">
                        This server can't submit comments from an earlier
                        commit.
                      </p>
                    )}
                  </section>
                )
              }
              p={p}
              body={body}
              onChange={setBody}
              isPrivate={isPrivate}
              onPrivateChange={setIsPrivate}
              verdict={submittedVerdict}
              onVerdict={chooseVerdict}
              commentOnlyReason={commentOnlyReason}
              canSubmit={canSubmit}
              pending={action.isPending}
              onSubmit={submit}
              channelId={t.data?.thread.channelId}
            />
          )}
          {action.error && (
            <p role="alert" className="px-6">
              {action.error.message}
            </p>
          )}
        </div>
      }
      header={
        <ReviewMenu
          p={p}
          body={t.data?.thread.body}
          state={pr.state}
          review={
            isIPad() &&
            canWriteReview && (
              <TabletReview
                key={reviewId}
                subtitle={
                  "#" + pr.number + " · " + firstLine(t.data?.thread.body ?? "")
                }
                body={body}
                onChange={setBody}
                verdict={submittedVerdict}
                onVerdict={chooseVerdict}
                commentOnlyReason={commentOnlyReason}
                isPrivate={isPrivate}
                count={lines.length + dataNotes.length}
                pending={action.isPending}
                canSubmit={canSubmit}
                onSubmit={submit}
                error={
                  action.error?.message ??
                  (!currentNotes || !currentReview
                    ? "Changes updated. Review the latest version before submitting."
                    : undefined)
                }
              />
            )
          }
          isPrivate={t.data?.thread.isPrivate ?? false}
          project={project.data}
          channel={channel.data}
          actions={menu}
        />
      }
      parents={
        <ReviewParentPosts
          p={p}
          person={person}
          parents={t.data?.ancestors ?? []}
          projectId={pr.projectId}
          issueId={pr.issueId}
          size={reviewSize}
          canReact={!!reviewChannel?.canPost}
          onSelect={setPostDialog}
        />
      }
      rootPost={
        <ReviewPostMenu actions={menu}>
          <PRPost
            size={reviewSize}
            author={projectAuthor(t.data?.thread ?? pr, person)}
            {...(t.data ? threadTimestamp(t.data.thread) : { timestamp: "" })}
            state={
              merging
                ? "merging"
                : pullState(
                    pr,
                    results,
                    dataSummary.isFetching || dataSummary.error
                      ? undefined
                      : dataStatusBlock(dataSummary.data, pr.dataVersion),
                  )
            }
            baseBranch={pr.baseBranch}
            dataApply={filesMerged}
            stateDetail={
              filesMerged
                ? dataMergeBlock(
                    dataSummary.isFetching || dataSummary.error
                      ? undefined
                      : dataSummary.data,
                    pr.dataVersion,
                  )
                : undefined
            }
            reactions={
              t.data && (
                <PostedReactionButtons
                  p={p}
                  thread={t.data.thread}
                  disabled={!canWriteReview}
                />
              )
            }
            onAddReaction={
              t.data && reviewChannel && canWriteReview
                ? () =>
                    setPostDialog({ thread: t.data.thread, operation: "react" })
                : undefined
            }
            repositoryAccessNotice={
              inaccessibleRepository
                ? {
                    repository: inaccessibleRepository,
                    onOpenWorkspaceSettings: () =>
                      window.dispatchEvent(
                        new CustomEvent("work-system:open-settings", {
                          detail: { section: "workspace-github" },
                        }),
                      ),
                  }
                : undefined
            }
            syncNotice={
              <>
                {stateChanging ? (
                  <p
                    role="status"
                    className="mt-2 flex items-center gap-2 text-sm text-muted-foreground"
                  >
                    <Spinner aria-hidden />
                    Changing pull request state…
                  </p>
                ) : (
                  stateChange.error && (
                    <p role="alert" className="mt-2 text-sm text-destructive">
                      {failureText(
                        "Couldn't change the pull request state.",
                        stateChange.error,
                      )}
                    </p>
                  )
                )}
                {refresh.isPending ? (
                  <p
                    role="status"
                    className="mt-2 flex items-center gap-2 text-sm text-muted-foreground"
                  >
                    <Spinner aria-hidden />
                    Refreshing from GitHub…
                  </p>
                ) : (
                  (syncStale || refreshError) && (
                    <div
                      role="alert"
                      className="mt-2 flex items-start gap-2 text-sm text-muted-foreground"
                    >
                      <p className="min-w-0 flex-1 self-center wrap-anywhere">
                        {failureText(
                          syncStale
                            ? "Couldn't sync with GitHub."
                            : "Couldn't refresh from GitHub.",
                          refreshError,
                        )}
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={refreshFromGitHub}
                      >
                        <RotateCwIcon data-icon="inline-start" />
                        Try again
                      </Button>
                    </div>
                  )
                )}
              </>
            }
            dataChanges={
              (!showAllFiles && changedFiles.length > 20) || pr.dataVersion ? (
                <>
                  {!showAllFiles && changedFiles.length > 20 && (
                    <div className="pt-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setShowAllFiles(true)}
                      >
                        Show all {changedFiles.length} files
                      </Button>
                    </div>
                  )}
                  {pr.dataVersion ? (
                    <PullDataChanges
                      key={pr.threadId}
                      connection={p}
                      pullId={pr.threadId}
                      version={pr.dataVersion}
                      summary={dataSummary}
                      onTargetSelect={openDataTarget}
                    />
                  ) : null}
                </>
              ) : undefined
            }
            reviewers={shownReviewers}
            reviewerPicker={
              open && writable ? (
                <ReviewerPopoverContent
                  candidates={candidates}
                  loadState={
                    members.isError
                      ? "error"
                      : members.isPending
                        ? "loading"
                        : undefined
                  }
                  onRetry={
                    members.isError ? () => void members.refetch() : undefined
                  }
                  onToggleReviewer={(memberId) =>
                    action.mutate(() =>
                      p.command(c.reviewers, {
                        pullId,
                        memberId,
                        remove: !!candidates.find((c) => c.id === memberId)
                          ?.requested,
                      }),
                    )
                  }
                  onRequestAgain={(memberId) =>
                    action.mutate(() =>
                      p.command(c.reviewers, { pullId, memberId }),
                    )
                  }
                />
              ) : undefined
            }
            files={
              !showAllFiles && changedFiles.length > 20
                ? changedFiles.slice(0, 20)
                : changedFiles
            }
            mergeButton={
              <>
                {(pr.state === "open" || pr.state === "draft") &&
                  pr.mergeability === "dirty" && (
                    <ResolveConflictsButton p={p} pr={pr} writable={writable} />
                  )}
                {pr.state === "files_merged" ? (
                  <ApplyPullData
                    connection={p}
                    writable={!!project.data?.role && !project.data.archived}
                    headSha={pr.headSha}
                    pullId={pullId}
                    version={pr.dataVersion}
                    summary={dataSummary}
                  />
                ) : headerStateAction ? (
                  <Button
                    variant="outline"
                    aria-busy={stateChanging || undefined}
                    disabled={!writable || action.isPending || stateChanging}
                    onClick={() => changeState(headerStateAction)}
                  >
                    {headerStateAction === "ready"
                      ? "Ready for review"
                      : "Reopen pull request"}
                  </Button>
                ) : (
                  pr.state === "open" && (
                    <DirectMerge
                      inaccessibleRepository={inaccessibleRepository}
                      dataBlocked={dataMergeBlock(
                        dataSummary.isFetching || dataSummary.error
                          ? undefined
                          : dataSummary.data,
                        pr.dataVersion,
                      )}
                      p={p}
                      pr={pr}
                      writable={writable}
                      headSha={head}
                      merging={merging}
                    />
                  )
                )}
              </>
            }
            section={section}
            onSectionChange={setSection}
            sectionCounts={{
              comments:
                t.data?.thread.replyCount ?? replies.data?.threads.length ?? 0,
              summary: summaryGroupCount,
              diff: changedFiles.length,
              shares: t.data?.thread.shareCount ?? 0,
              files: mentioned.data?.files.length ?? 0,
            }}
            onFileSelect={(path) => {
              openFileDiff(path);
            }}
          >
            {t.data && (
              <ReviewFileBody
                {...p}
                projectId={pr.projectId}
                thread={t.data.thread}
              />
            )}
          </PRPost>
        </ReviewPostMenu>
      }
    >
      {section === "summary" && (
        <SummarySection
          size={reviewSize}
          view={preference.view}
          state={
            summary.error
              ? "failed"
              : !summary.data
                ? "generating"
                : (summary.data.state ??
                  (summary.data.headSha !== pr.headSha ? "updating" : "ready"))
          }
          onRetry={() =>
            writable
              ? action.mutate(() =>
                  p.command(reviewDetails.summary, {
                    pullId,
                    regenerate: true,
                  }),
                )
              : void summary.refetch()
          }
        >
          {(style) =>
            fileSections.map((group, index) => (
              <SummaryGroup
                key={group.title}
                index={index + 1}
                total={summaryGroupCount}
                title={group.title}
                description={<MarkdownView source={group.description} />}
              >
                {group.changes.map((change) => {
                  const file = rawChangedFiles.find(
                    (f) => f.path === change.path,
                  );
                  return file ? (
                    <DiffFile
                      key={change.path + change.startLine}
                      file={file}
                      githubUrl={`${pr.url}/files`}
                      onLinkLocalFolder={onLinkLocalFolder}
                      isBinary={filesByPath.get(file.path)?.isBinary}
                      lines={{ start: change.startLine, end: change.endLine }}
                      defaultOpen={false}
                      onOpenFile={(path) => {
                        openFileDiff(path);
                      }}
                    >
                      {patchFor(change.path, style, change)}
                    </DiffFile>
                  ) : null;
                })}
              </SummaryGroup>
            ))
          }
        </SummarySection>
      )}
      {section === "summary" && currentData ? (
        <div className={threadPaddingX[reviewSize]}>
          <PullDatabaseSummary
            summary={currentData}
            fileGroupCount={fileGroupCount}
            total={summaryGroupCount}
            sections={summarySections}
          />
        </div>
      ) : null}
      {section === "comments" && currentData && currentData.dataVersion > 1 ? (
        <DataUpdateActivity
          p={p}
          pullId={pullId}
          summary={currentData}
          person={person}
          activityId={targetActivityId}
        />
      ) : null}
      {section === "files" &&
        (mentioned.isError ? (
          <ThreadFileList
            status="error"
            onRetry={() => void mentioned.refetch()}
          />
        ) : mentioned.data ? (
          <ThreadFileList
            status="ready"
            files={mentioned.data.files}
            onOpenFile={({ projectId, path }) => {
              if (!projectId) return;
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
        ) : (
          <ThreadFileList status="loading" />
        ))}
      {section === "shares" && t.data && (
        <PullShares p={p} post={t.data.thread} name={name} />
      )}
      {section === "comments" &&
        (timeline.isError || replies.isError ? (
          <Empty role="alert">
            <EmptyHeader>
              <EmptyTitle>Couldn't load comments</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void replies.refetch();
                  void timeline.refetch();
                }}
              >
                <RotateCwIcon data-icon="inline-start" />
                Try again
              </Button>
            </EmptyContent>
          </Empty>
        ) : timeline.data && replies.data ? (
          <ReviewActivity
            size={reviewSize}
            canAct={canWriteReview}
            onAction={openReviewAction}
            fileScope={{
              session: p.session,
              navigate: p.navigate,
              command: p.command,
              projectId: pr.projectId,
            }}
            timeline={timeline.data}
            reviewData={{
              notes: savedNotes,
              hidden: saved?.hiddenDataComments,
              select: openDataTarget,
            }}
            threads={replies.data.threads}
            privateReviews={visiblePrivate
              .filter(
                (review) =>
                  !timeline.data?.reviews.some(
                    (row) => row.threadId === review.id,
                  ),
              )
              .map((review) => ({
                id: review.id,
                at: review.createdAt,
                row: (
                  <PrivateReviewRow
                    key={review.id}
                    p={p}
                    size={reviewSize}
                    review={
                      readableData.has(p.session.workspace.id) &&
                      !privateReviews.isFetching
                        ? review
                        : { ...review, dataComments: undefined }
                    }
                    writable={canWriteReview}
                    channel={
                      channel.data
                        ? `# ${channel.data.name}`
                        : "this pull request"
                    }
                    commentOnlyReason={privateCommentOnlyReason}
                  />
                ),
              }))}
            person={person}
            memberProfile={memberProfile}
            findMember={(login) => {
              const member = project.data?.members.find(
                (m) => m.githubLogin?.toLowerCase() === login.toLowerCase(),
              );
              return member ? person(member.userId) : undefined;
            }}
            head={pr.headSha}
            hunkFor={(comment) =>
              comment.headSha === head
                ? reviewHunk(
                    filesByPath.get(comment.path)?.patch ?? "",
                    comment.side,
                    comment.line,
                  )
                : ""
            }
            openFile={openFileDiff}
            openThread={openThread}
          />
        ) : (
          <Skeleton aria-label="Loading comments" className="m-4 h-10" />
        ))}
      {mixedVerdict &&
        reviewed &&
        (reviewed.head !== head || reviewed.version !== pr.dataVersion) && (
          <p role="status">
            The pull request changed. Review the current diff and choose your
            verdict again.
          </p>
        )}
      {section === "diff" && preference.error && (
        <p role="alert" className="px-6 text-sm text-destructive">
          {preference.error.message}
        </p>
      )}
      {section === "diff" && localFolder.error && (
        <p role="alert" className="px-6 text-sm text-destructive">
          {localFolder.error}
        </p>
      )}
      {section === "diff" && (
        /* biome-ignore lint/a11y/useSemanticElements: Groups existing controls for shortcuts without applying fieldset form layout. */
        <div role="group" aria-label="File diffs" onKeyDown={diffKeyDown}>
          <DiffSection
            size={reviewSize}
            view={preference.view}
            onViewChange={preference.setView}
            files={changedFiles}
            newCommits={diff.newCommits}
            onRefresh={refreshDiff}
            state={
              fileQuery.error && !diff.files
                ? "error"
                : fileQuery.isPending
                  ? "loading"
                  : files.length
                    ? "ready"
                    : "empty"
            }
            onRetry={() => void fileQuery.refetch()}
            allCollapsed={
              !!changedFiles.length &&
              changedFiles.every((f) => !isExpanded(f.path))
            }
            onToggleAll={() => {
              const expand = changedFiles.every((f) => !isExpanded(f.path));
              setExpansion(
                Object.fromEntries(changedFiles.map((f) => [f.path, expand])),
              );
            }}
          >
            {(style) =>
              changedFiles.map((file) => {
                const folder = folders.find((f) => f.path === file.path);
                const pair = changePreview(file.path);
                const preview = pair && version && (
                  <ChangePreviewPair
                    key={[
                      pair.plugin.pluginId,
                      version.mergeBaseSha,
                      version.headSha,
                    ].join(":")}
                    session={p.session}
                    navigate={p.navigate}
                    projectId={pr.projectId}
                    {...pair}
                  />
                );
                // A plain file without a text diff shows its pair in place of the diff (CF-22).
                const replacesDiff =
                  !!preview && !folder && !/\.svg$/i.test(file.path);
                return (
                  <div
                    id={`${formId}-${file.path}`}
                    key={file.path}
                    data-review-diff-file={file.path}
                    tabIndex={-1}
                    className="rounded-lg focus-visible:outline-ring"
                  >
                    <DiffFile
                      file={file}
                      githubUrl={`${pr.url}/files`}
                      onLinkLocalFolder={onLinkLocalFolder}
                      isBinary={
                        replacesDiff
                          ? undefined
                          : filesByPath.get(file.path)?.isBinary
                      }
                      preview={replacesDiff ? undefined : preview}
                      open={isExpanded(file.path)}
                      onOpenChange={(open) =>
                        setExpansion((prev) => ({ ...prev, [file.path]: open }))
                      }
                    >
                      {replacesDiff ? (
                        preview
                      ) : folder ? (
                        <div className="grid gap-2">
                          {file.containedFiles?.map((child) => (
                            <div
                              key={child.path}
                              id={`${formId}-${child.path}`}
                            >
                              <DiffFile
                                file={child}
                                githubUrl={`${pr.url}/files`}
                                onLinkLocalFolder={onLinkLocalFolder}
                                isBinary={filesByPath.get(child.path)?.isBinary}
                                open={expansion[child.path] ?? true}
                                onOpenChange={(open) =>
                                  setExpansion((prev) => ({
                                    ...prev,
                                    [child.path]: open,
                                  }))
                                }
                              >
                                <div
                                  id={`${formId}-patch-${child.path}`}
                                  data-review-diff-patch={child.path}
                                  tabIndex={-1}
                                >
                                  {patchFor(child.path, style, undefined, true)}
                                </div>
                              </DiffFile>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div
                          id={`${formId}-patch-${file.path}`}
                          data-review-diff-patch={file.path}
                          tabIndex={-1}
                        >
                          {patchFor(file.path, style, undefined, true)}
                        </div>
                      )}
                    </DiffFile>
                  </div>
                );
              })
            }
          </DiffSection>
        </div>
      )}
      {section === "diff" && pr.dataVersion ? (
        <>
          <MixedPullDataDiff
            connection={p}
            pullId={pullId}
            version={pr.dataVersion}
            reviewNotes={reviewNotes}
            jump={dataJump.jump}
            head={head}
            onDataComment={
              canWriteReview &&
              open &&
              !isPrivate &&
              !unsupportedComments &&
              head &&
              !action.isPending
                ? (rdb, data_anchor, body, location) => {
                    const version = pr.dataVersion;
                    if (!version || !readableData.has(rdb)) return;
                    setDataNotes((notes) => [
                      ...notes,
                      {
                        id: createUuid(),
                        rdb,
                        head,
                        version,
                        data_anchor,
                        body,
                        location,
                      },
                    ]);
                    setReviewed({ head, version });
                  }
                : undefined
            }
            summary={dataSummary}
            setFailure={setDataError}
          />
          {dataError && <p role="alert">{dataError}</p>}
        </>
      ) : null}
      {postDialog &&
        reviewChannel &&
        (postDialog.operation !== "react" || canWriteReview) && (
          <ThreadMenu
            {...p}
            key={`${postDialog.thread.id}:${postDialog.operation}`}
            selected={postDialog}
            channel={reviewChannel}
            parentPrivate={false}
            onClose={() => {
              setPostDialog(null);
              if (postDialog.operation !== "react") {
                void t.refetch();
                void shares.refetch();
              }
            }}
          />
        )}
    </ThreadScreen>
  );
}
