import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownEditor } from "@work-system/editor";
import {
  dataPullUpload,
  isTargetExcluded,
  type TargetSelectionGraph,
  toggleExcludedTargetSelection,
} from "@work-system/protocol/device-data";
import {
  githubCommands,
  type Issue,
  issueCommands,
  type PullRequest,
  projectCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import {
  Composer,
  type ComposerProps,
  type ComposerPullRequestStep,
} from "@work-system/ui/patterns/composer/composer";
import type {
  ComposerComposeValue,
  ComposerCurrentIssue,
} from "@work-system/ui/patterns/composer/composer-context";
import { DataChangesPicker } from "@work-system/ui/patterns/structured-data/data-changes-picker";
import { RotateCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenLocation, ScreenProps } from "../../feature";
import { isIPad } from "../../ipad/platform";
import { LoadErrorLine } from "../../load-error";
import { readStorageJson, removeStorage, writeStorage } from "../../storage.ts";
import { useComposerFocus } from "../conversations/composer-focus";
import { ConversationFileMentions } from "../conversations/file-mentions";
import {
  connectProjectFolder,
  hasProjectRuntime,
  LocalCommandError,
  localRuntimeUnavailable,
} from "../local/client";
import {
  type AttachPullFilesAttempt,
  attachPullFilesAttempt,
  submitAttachPullFiles,
} from "./attach-pull-files";
import { customFileChange } from "./change-selection";
import { isRereading, projectKey, useData } from "./data";
import { dataRequestId } from "./data-apply";
import { submitDevicePull, useDevicePullTargets } from "./device-pull";
import { connectAccount, useGitHubPopup } from "./github-flow";
import { useGitHubConnected } from "./github-gate";
import {
  type MixedPullAttempt,
  mixedPullAttempt,
  submitMixedPull,
} from "./mixed-pull";
import { usePullDescription } from "./pull-description";
import { pullDescriptionData } from "./pull-description-data";
import {
  loadDraft,
  type PullDraft,
  type PullPhase,
  pullDraftKey,
  submitPull,
} from "./pull-draft";
import { pullSnapshot, usePullFiles } from "./pull-files";
import { useBranchSwitch } from "./switch-branch";
import { TabletPublication } from "./tablet-publication";
import { useTabletOnline } from "./tablet-review";

type Props = {
  p: ScreenProps;
  issue: Issue;
  parentPrivate: boolean;
  currentIssue?: ComposerCurrentIssue;
  onMode: (mode: ComposerComposeValue) => void;
} & Pick<ComposerProps, "sendKey" | "onSendKeyChange">;

function isNoCommits(error: unknown) {
  return (
    (error instanceof CommandError || error instanceof LocalCommandError) &&
    error.code === "no_commits"
  );
}

export function IssueDataPullEntry({
  p,
  issueId,
}: {
  p: ScreenProps;
  issueId: string;
}) {
  const issue = useData(p, issueCommands.get, { threadId: issueId });
  const [editing, setEditing] = useState(false);
  const device = useDevicePullTargets(p, issueId, issue.isSuccess);
  if (
    !issue.isSuccess ||
    issue.data.status === "completed" ||
    issue.data.status === "closed"
  )
    return null;
  if (editing)
    return (
      <ProjectPullComposer
        p={p}
        issue={issue.data}
        parentPrivate={!!issue.data.isPrivate}
        onMode={(mode) => setEditing(mode === "pr")}
      />
    );
  if (
    !device.isSuccess ||
    device.isFetching ||
    !device.data.some(({ targets }) => targets.length)
  )
    return null;
  return (
    <div className="px-4 pb-4">
      <Button variant="outline" onClick={() => setEditing(true)}>
        Open data PR composer
      </Button>
    </div>
  );
}

function composerSize(placement: ScreenProps["placement"]) {
  if (placement === "split") return "compact";
  if (placement === "floating" || placement === "drawer") return "floating";
  return "standard";
}

export function ProjectPullComposer(props: Props) {
  const { p, issue } = props;
  const freshIssue = useData(p, issueCommands.get, {
    threadId: issue.threadId,
  });
  const pulls = useData(p, pullCommands.list, {
    issueId: issue.threadId,
    includeDataPull: true,
  });
  // Loading and load errors stand where the composer goes, inside the same frame.
  const frame = cn(
    "border-t py-3",
    composerSize(p.placement) === "standard" ? "px-6" : "px-4",
  );
  if (pulls.error || freshIssue.error)
    return (
      <LoadErrorLine
        message="Couldn't load pull requests."
        error={freshIssue.error ?? pulls.error}
        onRetry={() => {
          void freshIssue.refetch();
          void pulls.refetch();
        }}
        className={frame}
      />
    );
  if (!pulls.data)
    return (
      <div className={frame}>
        <p role="status" className="text-sm text-muted-foreground">
          Loading pull requests…
        </p>
      </div>
    );
  const filePull = pulls.data.pulls.find(
    (pull) => pull.state === "draft" || pull.state === "open",
  );
  const dataPull = pulls.data.dataPull ?? undefined;
  const open = dataPull ?? filePull;
  const original = pullDraftKey(p, issue.threadId, null);
  const uploadKey = original + "/device-upload";
  const savedUpload = dataPullUpload.safeParse(readStorageJson(uploadKey)).data;
  const savedAttach = attachPullFilesAttempt.safeParse(
    readStorageJson(uploadKey + "/attach-files"),
  ).data;
  const retry =
    open &&
    loadDraft(original, { draft: true, isPrivate: false }).attempt?.id ===
      open.threadId;
  const key =
    mixedPullAttempt.safeParse(readStorageJson(uploadKey + "/mixed")).success ||
    savedUpload?.destination === "create_pull_request" ||
    retry
      ? original
      : pullDraftKey(
          p,
          issue.threadId,
          savedAttach?.pullId ?? open?.threadId ?? null,
        );
  return (
    <Editor
      {...props}
      issue={freshIssue.data ?? issue}
      filePull={filePull}
      dataPull={dataPull}
      uploadKey={uploadKey}
      storageKey={key}
      key={key}
    />
  );
}

function Editor({
  p,
  issue,
  parentPrivate,
  currentIssue,
  onMode,
  sendKey,
  onSendKeyChange,
  filePull,
  dataPull,
  storageKey,
  uploadKey,
}: Props & {
  filePull?: PullRequest;
  dataPull?: Pick<PullRequest, "threadId" | "state" | "dataVersion">;
  storageKey: string;
  uploadKey: string;
}) {
  const open = dataPull ?? filePull;
  const focus = useComposerFocus();
  const tablet = isIPad();
  const online = useTabletOnline(tablet);
  const [menuFocused, setMenuFocused] = useState(false);

  // Selecting the PR type replaces the previously focused tab and mounts a new editor.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (document.hasFocus() && document.activeElement === document.body) {
        focus.container.current
          ?.querySelector<HTMLElement>('[contenteditable="true"]')
          ?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focus.container]);

  const [draft, setDraft] = useState(() =>
    loadDraft(storageKey, {
      draft: open ? open.state === "draft" : true,
      isPrivate: parentPrivate,
    }),
  );
  const [phase, setPhase] = useState<PullPhase>(),
    [expanded, setExpanded] = useState(true);
  const lastStep = useRef<PullPhase>("Opening pull request");
  const busy = useRef(false),
    cache = useQueryClient(),
    popup = useGitHubPopup();
  const team = useData(p, projectCommands.get, { projectId: issue.projectId }),
    account = useData(p, githubCommands.status, {});
  const { local, comparison, groups, listing, pending, error } = usePullFiles(
    p,
    issue,
  );
  const switching = useBranchSwitch(p, () => local.refetch()),
    connected = useGitHubConnected();
  const checkingGitHub = account.isPending || isRereading(account),
    linked = !!account.data?.login && !account.data.needsReconnect,
    current = !!issue.branch && local.data?.branch === issue.branch;
  const [retryUpload, setRetryUpload] = useState(
    () => dataPullUpload.safeParse(readStorageJson(uploadKey)).data,
  );
  const mixedKey = uploadKey + "/mixed";
  const [mixed, setMixed] = useState(
    () => mixedPullAttempt.safeParse(readStorageJson(mixedKey)).data,
  );
  const attachKey = uploadKey + "/attach-files";
  const [attachment, setAttachment] = useState(
    () => attachPullFilesAttempt.safeParse(readStorageJson(attachKey)).data,
  );
  function persistAttachment(next: AttachPullFilesAttempt) {
    if (!writeStorage(attachKey, JSON.stringify(next)))
      throw new Error("Couldn't save the selection for retry.");
    setAttachment(next);
  }
  const recovering = !!mixed || !!retryUpload || !!attachment;
  function persistMixed(next: MixedPullAttempt) {
    if (!writeStorage(mixedKey, JSON.stringify(next)))
      throw new Error("Couldn't save the selection for retry.");
    setMixed(next);
  }
  const device = useDevicePullTargets(
    p,
    issue.threadId,
    !!team.data?.role && !team.isError,
  );
  const sources =
    team.isSuccess &&
    team.data.role &&
    !team.data.archived &&
    device.isSuccess &&
    !device.isFetching
      ? device.data
      : [];
  const workspaceId = p.session.workspace.id;
  const workspaceSource = sources.find(
    ({ scope }) => scope.rdb === workspaceId,
  );
  const selectable = open
    ? sources.filter(({ scope }) => scope.rdb === workspaceId)
    : sources;
  const targets = selectable.flatMap(({ targets }) => targets);
  const selectionGraph: TargetSelectionGraph = {
    parents: new Map(
      selectable.flatMap(({ selectionGraph }) => [...selectionGraph.parents]),
    ),
    bundles: selectable.flatMap(({ selectionGraph }) => selectionGraph.bundles),
  };
  const selectedSources = selectable
    .map((source) => ({
      ...source,
      selectedTargets: source.targets.filter(
        ({ id }) =>
          !isTargetExcluded(id, draft.excludedData, source.selectionGraph),
      ),
    }))
    .filter(({ selectedTargets }) => selectedTargets.length);
  const targetIds = selectedSources.flatMap(({ selectedTargets }) =>
    selectedTargets.map(({ id }) => id),
  );
  const selectedWorkspace = selectedSources.find(
    ({ scope }) => scope.rdb === workspaceId,
  );
  const workspaceTargetIds =
    selectedWorkspace?.selectedTargets.map(({ id }) => id) ?? [];
  const includesExternal = selectedSources.some(
    ({ scope }) => scope.rdb !== workspaceId,
  );
  const retryDatabases = !retryUpload
    ? []
    : "rdb" in retryUpload
      ? [retryUpload.rdb]
      : retryUpload.selections.map(({ rdb }) => rdb);
  const retrySourcesAvailable = retryDatabases.every((rdb) =>
    sources.some(({ scope }) => scope.rdb === rdb),
  );
  const resumingFile = !!draft.attempt && !recovering;
  const dataMode = recovering || (!resumingFile && targetIds.length > 0);
  const priv = parentPrivate || (!open && draft.isPrivate);
  const selected = groups.filter((g) =>
    g.files.every((f) => !draft.excluded.includes(f.path)),
  );
  const paths = selected.flatMap((g) => g.files.map((f) => f.path));
  const allPaths = groups.flatMap((g) => g.files.map((f) => f.path));
  const snapshot = useQuery({
    queryKey: [
      ...projectKey(p),
      "pull-composer-diffs",
      issue.threadId,
      issue.branch,
      allPaths,
    ],
    enabled: current && !pending,
    retry: false,
    refetchInterval: 15000,
    queryFn: () => pullSnapshot(p, issue, allPaths),
  });
  const stats = new Map(snapshot.data?.diffs.map((f) => [f.path, f]));
  const latestDraft = useRef(draft);
  function persist(value: PullDraft) {
    latestDraft.current = value;
    writeStorage(storageKey, JSON.stringify(value));
    setDraft(value);
  }
  function edit(patch: Partial<PullDraft>) {
    if (!busy.current && !recovering)
      persist({ ...latestDraft.current, ...patch, attempt: null });
  }
  function selectRows(next: string[]) {
    generation.cancel();
    const selectedRows = new Set(next);
    edit({
      excluded: groups
        .filter((g) => !selectedRows.has(g.path))
        .flatMap((g) => g.files.map((f) => f.path)),
    });
  }
  const changeRows = groups.map((g) => {
    let additions = 0,
      deletions = 0;
    for (const f of g.files) {
      const v = stats.get(f.path);
      if (v) {
        additions += v.additions;
        deletions += v.deletions;
      }
    }
    return {
      path: g.path,
      additions,
      deletions,
      status: g.type
        ? customFileChange(g.path, g.files, listing).status
        : (g.files[0]?.status ?? "modified"),
    };
  });
  const commitMessages = comparison.data?.aheadCommitMessages;
  const comparisonError = current
    ? (comparison.error?.message ?? comparison.data?.comparisonError)
    : undefined;
  const compared = Array.isArray(commitMessages) && !comparison.isError;
  const hasChanges =
    !!draft.attempt || !!paths.length || (!open && !!commitMessages?.length);
  const stateOnly =
    !!open && !paths.length && draft.draft !== (open.state === "draft");
  const needsComparison =
    !stateOnly && !draft.attempt?.pushed && !(priv && paths.length);
  const desktop = hasProjectRuntime(),
    missing =
      local.error instanceof LocalCommandError &&
      ["not_connected", "folder_missing"].includes(local.error.code);
  const blocked = !desktop
    ? localRuntimeUnavailable
    : checkingGitHub
      ? "Loading changes…"
      : !linked
        ? "Connect GitHub to open a pull request"
        : missing
          ? "Link a local folder to open a pull request"
          : (error?.message ??
            (pending
              ? "Loading changes…"
              : !current
                ? `Your changes are on ${local.data?.branch || "Detached HEAD"}. Set ${issue.identifier} as current issue to include them`
                : local.data?.conflicted
                  ? "Resolve merge conflicts in your editor first"
                  : undefined));
  const hasGitSelection =
    current && (paths.length > 0 || (!open && !!commitMessages?.length));
  const mixedCreation =
    !!mixed ||
    (!open &&
      !recovering &&
      !resumingFile &&
      hasGitSelection &&
      workspaceTargetIds.length > 0 &&
      !includesExternal);
  const attaching =
    !!attachment ||
    (!!dataPull &&
      !filePull &&
      !recovering &&
      !resumingFile &&
      current &&
      (paths.length > 0 || !!commitMessages?.length));
  const gitReady =
    !!team.data?.role &&
    !team.isError &&
    team.data.access === "granted" &&
    !team.data.archived;
  const attachmentBlocked =
    blocked ??
    (team.data?.access !== "granted"
      ? "Repository access is required to include files."
      : !compared
        ? (comparisonError ?? "Checking earlier commits…")
        : undefined);
  const dataBlocked = priv
    ? "Publish the Issue and pull request to upload data changes."
    : draft.sendToChannel && !mixedCreation
      ? "Turn off Send to channel to upload data changes."
      : draft.file_mentions?.length && !mixedCreation
        ? "File mentions cannot be included in this data upload."
        : mixedCreation
          ? blocked ||
            (team.data?.access !== "granted"
              ? "Repository access is required to include files."
              : !compared
                ? (comparisonError ?? "Checking earlier commits…")
                : undefined)
          : hasGitSelection
            ? "Upload file and data updates separately on this pull request."
            : filePull && !dataPull
              ? "This pull request cannot receive device data changes yet."
              : open &&
                  (draft.body.trim() ||
                    draft.draft !== (open.state === "draft"))
                ? "Upload data changes separately from a message or a status change."
                : undefined;
  const canUpload =
    !!team.data?.role &&
    !team.isError &&
    !team.data.archived &&
    !["completed", "closed"].includes(issue.status) &&
    !parentPrivate &&
    (mixed
      ? !!workspaceSource &&
        mixed.branch === issue.threadId &&
        mixed.projectId === issue.projectId &&
        mixed.rdb === p.session.workspace.id &&
        mixed.expectedWorkspaceId === p.session.workspace.id &&
        mixed.expectedMemberId === p.session.member.id &&
        issue.branch === mixed.fileBranch
      : retryUpload
        ? retryUpload.branch === issue.threadId &&
          retryUpload.expectedWorkspaceId === workspaceId &&
          retryUpload.expectedMemberId === p.session.member.id &&
          (!("rdb" in retryUpload) || retryUpload.rdb === workspaceId) &&
          retrySourcesAvailable
        : targetIds.length > 0 &&
          !dataBlocked &&
          (!!open || !!draft.body.trim()));
  const canAttach =
    gitReady &&
    !parentPrivate &&
    !["completed", "closed"].includes(issue.status) &&
    (attachment
      ? desktop &&
        attachment.projectId === issue.projectId &&
        attachment.issueId === issue.threadId &&
        attachment.expectedMemberId === p.session.member.id &&
        attachment.expectedWorkspaceId === p.session.workspace.id &&
        (attachment.headSha !== undefined ||
          (current && attachment.fileBranch === issue.branch && !blocked))
      : !!dataPull?.dataVersion &&
        !attachmentBlocked &&
        !device.isFetching &&
        (!paths.length || !!draft.body.trim()));
  const privateSelection =
    priv &&
    !open &&
    !recovering &&
    (draft.attempt?.dataTargets?.length || (!resumingFile && targetIds.length));
  const tabletStatusOnly =
    tablet &&
    dataPull &&
    stateOnly &&
    !recovering &&
    !draft.attempt &&
    !dataMode &&
    !attaching &&
    !device.isFetching &&
    !device.isError &&
    team.data?.role &&
    !team.isError &&
    !team.data.archived &&
    !["completed", "closed"].includes(issue.status);
  const desktopCanSend = privateSelection
    ? !!team.data?.role &&
      !team.data.archived &&
      !["completed", "closed"].includes(issue.status) &&
      !!draft.body.trim() &&
      (!hasGitSelection || (!blocked && gitReady))
    : attaching
      ? canAttach
      : dataMode
        ? canUpload
        : !dataPull &&
          !device.isFetching &&
          !blocked &&
          (!needsComparison || compared) &&
          !!team.data?.role &&
          team.data.access === "granted" &&
          !team.data.archived &&
          !["completed", "closed"].includes(issue.status) &&
          ((hasChanges && !!draft.body.trim()) || stateOnly);
  const canSend = online && (tabletStatusOnly || desktopCanSend);
  const send = useMutation({
    // Never queue a tablet publication to fire automatically on reconnect.
    networkMode: tablet ? "always" : "online",
    mutationFn: async () => {
      if (!canSend || busy.current || (tablet && navigator.onLine === false))
        return;
      busy.current = true;
      generation.cancel();
      try {
        let place: ScreenLocation;
        if (tabletStatusOnly && dataPull) {
          await p.command(pullCommands.change, {
            pullId: dataPull.threadId,
            action: draft.draft ? "draft" : "ready",
          });
          place = { kind: "pull-request", id: dataPull.threadId };
        } else if (privateSelection) {
          place = await submitPull(
            p,
            issue,
            undefined,
            { ...draft, isPrivate: true },
            paths,
            persist,
            setPhase,
            connected,
            { dataTargets: targetIds, files: hasGitSelection },
          );
        } else if (attaching) {
          let attempt = attachment;
          if (!attempt) {
            if (!dataPull?.dataVersion || !issue.branch)
              throw new Error("Open the current pull request and try again.");
            attempt = attachPullFilesAttempt.parse({
              issueId: issue.threadId,
              pullId: dataPull.threadId,
              expectedDataVersion: dataPull.dataVersion,
              attemptId: dataRequestId(),
              projectId: issue.projectId,
              expectedMemberId: p.session.member.id,
              expectedWorkspaceId: p.session.workspace.id,
              fileBranch: issue.branch,
              paths,
              commitMessage:
                draft.body.trim() || `${issue.identifier} ${issue.title}`,
              selection:
                workspaceSource && workspaceTargetIds.length
                  ? {
                      baseHash: workspaceSource.hash,
                      targetIds: workspaceTargetIds,
                    }
                  : undefined,
            });
            persistAttachment(attempt);
          }
          place = await submitAttachPullFiles(
            p,
            attempt,
            persistAttachment,
            (step) => {
              lastStep.current = step;
              setPhase(step);
            },
            connected,
          );
          removeStorage(attachKey);
          setAttachment(undefined);
        } else if (mixedCreation) {
          let attempt = mixed;
          if (!attempt) {
            if (!workspaceSource || !issue.branch || !workspaceTargetIds.length)
              throw new Error("Select file and data changes on this Issue.");
            attempt = mixedPullAttempt.parse({
              ...workspaceSource.scope,
              baseHash: workspaceSource.hash,
              targetIds: workspaceTargetIds,
              projectId: issue.projectId,
              attemptId: dataRequestId(),
              destination: "create_mixed_pull_request",
              fileBranch: issue.branch,
              paths,
              commitMessage: issue.identifier + " " + issue.title,
              body: draft.body,
              file_mentions: draft.file_mentions,
              draft: draft.draft,
              sendToChannel: draft.sendToChannel,
            });
            persistMixed(attempt);
          }
          place = await submitMixedPull(
            attempt,
            persistMixed,
            (step) => {
              lastStep.current = step;
              setPhase(step);
            },
            connected,
          );
          removeStorage(mixedKey);
          setMixed(undefined);
        } else if (dataMode) {
          let input = retryUpload;
          if (!input) {
            const checked = selectedSources[0];
            if (!checked) throw new Error("Select a data change.");
            const selection = ({
              scope,
              hash,
              selectedTargets,
            }: (typeof selectedSources)[number]) => ({
              rdb: scope.rdb,
              baseHash: hash,
              targetIds: selectedTargets.map(({ id }) => id),
            });
            const { branch, expectedWorkspaceId, expectedMemberId } =
              checked.scope;
            const identity = { branch, expectedWorkspaceId, expectedMemberId };
            input = dataPullUpload.parse(
              open
                ? {
                    ...identity,
                    ...selection(checked),
                    destination: "add_to_pull_request",
                    pullRequestId: open.threadId,
                    expectedDataVersion: open.dataVersion,
                  }
                : {
                    ...identity,
                    ...(includesExternal
                      ? { selections: selectedSources.map(selection) }
                      : selection(checked)),
                    destination: "create_pull_request",
                    body: draft.body,
                    draft: draft.draft,
                  },
            );
            if (!writeStorage(uploadKey, JSON.stringify(input)))
              throw new Error("Couldn't save the upload for retry.");
            setRetryUpload(input);
          }
          lastStep.current =
            input.destination === "create_pull_request"
              ? "Opening pull request"
              : "Updating pull request";
          setPhase(lastStep.current);
          place = await submitDevicePull(input);
          removeStorage(uploadKey);
          setRetryUpload(undefined);
        } else
          place = await submitPull(
            p,
            issue,
            filePull,
            { ...draft, isPrivate: priv },
            paths,
            persist,
            (step) => {
              lastStep.current = step;
              setPhase(step);
            },
            connected,
          );
        removeStorage(storageKey);
        removeStorage(storageKey + "/description");
        await cache.invalidateQueries({ queryKey: projectKey(p) });
        p.navigate(place);
      } catch (error) {
        if (isNoCommits(error) && !attaching && !mixed && !dataMode) {
          persist({ ...latestDraft.current, attempt: null });
          void local.refetch();
          void comparison.refetch();
        }
        throw error;
      } finally {
        busy.current = false;
        setPhase(undefined);
      }
    },
  });
  const canReselect =
    retryUpload ||
    (mixed &&
      send.error instanceof LocalCommandError &&
      [
        "conflict",
        "invalid_input",
        "wrong_branch",
        "pull_request_changed",
        "not_found",
        "too_many_changes",
      ].includes(send.error.code));
  const canDescribe =
    !open &&
    !!team.data?.role &&
    !team.isError &&
    !team.data.archived &&
    !["completed", "closed"].includes(issue.status) &&
    !device.isPending &&
    !device.isFetching &&
    !recovering &&
    !send.isPending &&
    !draft.attempt &&
    (!dataMode || (targetIds.length > 0 && !dataBlocked)) &&
    (hasGitSelection
      ? gitReady && !blocked && !!snapshot.data && !snapshot.isError && compared
      : dataMode);
  const generation = usePullDescription(
    storageKey,
    issue.threadId,
    canDescribe,
    draft.body,
    () => {
      const dataSelections = selectedSources
        .map(({ scope, visibility, changes, selectedTargets }) =>
          pullDescriptionData({
            rdbId: scope.rdb,
            visibility,
            changes,
            selectedTargetIds: selectedTargets.map(({ id }) => id),
          }),
        )
        .filter((selection) => selection !== undefined);
      return {
        issueId: issue.threadId,
        diffs: hasGitSelection
          ? (snapshot.data?.diffs ?? [])
              .filter((f) => paths.includes(f.path))
              .map(({ path, diff }) => ({ path, diff }))
          : [],
        commitMessages: hasGitSelection ? (commitMessages ?? []) : [],
        dataSelections: dataSelections.length ? dataSelections : undefined,
      };
    },
    (body) => edit({ body, file_mentions: undefined }),
  );
  function uiStep(step: PullPhase): ComposerPullRequestStep {
    return step === "Committing"
      ? "committing"
      : step === "Pushing"
        ? "pushing"
        : "opening-pull-request";
  }
  const noCommits = isNoCommits(send.error);
  const blockMessage = !online
    ? "Offline. Reconnect to submit your changes."
    : tabletStatusOnly
      ? undefined
      : noCommits && !hasChanges
        ? "No changes to include"
        : attaching
          ? attachment
            ? undefined
            : attachmentBlocked
          : dataMode
            ? undefined
            : (blocked ??
              (snapshot.isError
                ? snapshot.error.message
                : current && snapshot.isPending && groups.length
                  ? "Loading changes…"
                  : current && !compared && !groups.length
                    ? (comparisonError ?? "Checking earlier commits…")
                    : !hasChanges && !stateOnly && !groups.length
                      ? "No changes to include"
                      : undefined));
  const blockAction =
    desktop && !linked && !checkingGitHub && account.data
      ? {
          label: "Connect GitHub",
          onClick: () =>
            void popup.launch(async (w, signal) => {
              await connectAccount(p.command, w, signal);
              await account.refetch();
            }),
        }
      : linked && missing && team.data
        ? {
            label: "Link folder",
            onClick: () =>
              team.data &&
              void connectProjectFolder(
                team.data,
                "existing",
                false,
                connected,
              ).then(() => local.refetch()),
          }
        : linked && desktop && !pending && !error && !current && team.data
          ? {
              label: "Set as current issue",
              onClick: () =>
                team.data && switching.start(team.data, issue, false),
            }
          : undefined;
  function selectData(id: string, checked: boolean) {
    if (busy.current) return;
    generation.cancel();
    edit({
      excludedData: toggleExcludedTargetSelection(
        draft.excludedData,
        selectionGraph,
        id,
        checked,
      ),
    });
  }
  const placeholder = open ? "Commit message" : "Reply...";
  return (
    <>
      {tablet &&
        !recovering &&
        !resumingFile &&
        !draft.file_mentions?.length && (
          <TabletPublication
            subtitle={[
              issue.identifier,
              team.data?.name,
              filePull ? "#" + filePull.number : undefined,
            ]
              .filter(Boolean)
              .join(" · ")}
            update={!!open}
            privatePull={priv}
            sendToChannel={!open && draft.sendToChannel}
            draft={draft.draft}
            onDraft={attaching ? undefined : (value) => edit({ draft: value })}
            body={draft.body}
            onBody={(body) => {
              generation.cancel();
              edit({ body });
            }}
            files={changeRows.map((row) => row.path)}
            selected={selected.map((group) => group.path)}
            onFiles={selectRows}
            data={{
              targets,
              selected: targetIds,
              onSelectedChange: selectData,
            }}
            unpushed={current ? (local.data?.unpushed ?? 0) : 0}
            pending={send.isPending || generation.running}
            canSubmit={!!canSend}
            onSubmit={() => send.mutate()}
            error={
              send.error?.message ??
              (dataMode && !privateSelection && !attaching
                ? dataBlocked
                : !hasChanges && !stateOnly && !dataMode
                  ? "Select changes or change the pull request status."
                  : blockMessage)
            }
          />
        )}
      <Composer
        size={composerSize(p.placement)}
        ref={focus.container}
        state={focus.focused || menuFocused ? "focus" : "default"}
        onFocusCapture={(event) => focus.onFocus(event.target)}
        onBlurCapture={(event) => {
          // The current Issue and send options menus render outside the composer.
          const menu =
            event.relatedTarget instanceof Element
              ? event.relatedTarget.closest('[role="menu"]')
              : null;
          setMenuFocused(
            !!menu?.id &&
              !!event.currentTarget.querySelector(
                `[aria-controls="${CSS.escape(menu.id)}"]`,
              ),
          );
          focus.onBlur(event.relatedTarget);
        }}
        placeholder={generation.partial !== null ? "" : placeholder}
        contextBar={{
          context: "issue",
          compose: "pr",
          onComposeChange: (mode) => {
            if (!busy.current) {
              generation.cancel();
              onMode(mode);
            }
          },
          currentIssue,
          prStatus: attaching
            ? undefined
            : {
                value: draft.draft ? "draft" : "ready-for-review",
                onValueChange: (value) => {
                  if (!busy.current) edit({ draft: value === "draft" });
                },
              },
        }}
        sendKey={sendKey}
        onSendKeyChange={onSendKeyChange}
        showSendToChannel={!open}
        sendToChannel={draft.sendToChannel}
        onSendToChannelChange={(sendToChannel) => edit({ sendToChannel })}
        isPrivate={priv}
        privateDisabled={!!open || parentPrivate || send.isPending}
        onPrivateChange={(v) => edit({ isPrivate: v })}
        sendLabel={recovering ? "Retry upload" : undefined}
        notice={
          generation.error
            ? {
                message: generation.error,
                action: {
                  label: "Try again",
                  onClick: () => void generation.generate(),
                },
              }
            : popup.error
              ? { message: popup.error }
              : undefined
        }
        sendDisabled={!canSend || send.isPending}
        onSend={() => send.mutate()}
        pullRequest={{
          mode: open ? "update" : "create",
          onRegenerateDescription: canDescribe
            ? () => void generation.generate()
            : undefined,
          generatingDescription: generation.running,
          onStopGenerating: generation.cancel,
          changes: changeRows,
          selectedPaths: selected.map((g) => g.path),
          onSelectedPathsChange: selectRows,
          open: expanded,
          onOpenChange: setExpanded,
          unpushedCommits: local.data?.unpushed ?? undefined,
          blocked: blockMessage
            ? {
                message: blockMessage,
                action: dataMode && !attaching ? undefined : blockAction,
              }
            : undefined,
          sendingStep: phase ? uiStep(phase) : undefined,
          failure:
            send.error &&
            (!noCommits || hasChanges) &&
            (!retryUpload || retrySourcesAvailable)
              ? { step: uiStep(lastStep.current), message: send.error.message }
              : undefined,
          onOpenFile: (path) => {
            const group = groups.find((g) => g.path === path);
            if (group)
              p.navigate(
                {
                  kind: "project-change-diff",
                  id: JSON.stringify({
                    projectId: issue.projectId,
                    threadId: issue.threadId,
                    path,
                    paths: group.files.map((f) => f.path),
                  }),
                  title: path.split("/").at(-1),
                },
                { target: "drawer" },
              );
          },
        }}
        editor={
          <div
            onKeyDownCapture={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                (sendKey !== "mod-enter" || e.metaKey || e.ctrlKey) &&
                e.target instanceof Element &&
                e.target.closest("[contenteditable=true]") &&
                !e.target.closest("pre")
              ) {
                e.preventDefault();
                e.stopPropagation();
                if (canSend && !busy.current) send.mutate();
              }
            }}
          >
            {dataMode &&
              !privateSelection &&
              !attaching &&
              !recovering &&
              dataBlocked && <p role="status">{dataBlocked}</p>}
            {retryUpload && !retrySourcesAvailable && !device.isFetching && (
              <p role="status">
                Choose changes again to use the databases you can access.
              </p>
            )}
            {recovering && (
              <p role="status">
                {mixed || attachment?.selection
                  ? "Retry the saved file and data selection."
                  : attachment
                    ? "Retry the saved file selection."
                    : "Retry the saved data upload, or choose changes again."}
              </p>
            )}
            {resumingFile && !!targets.length && (
              <p role="status">
                Retrying the saved file selection. Device changes will stay on
                this device.
              </p>
            )}
            {!!targets.length && !resumingFile && !recovering && (
              <>
                {!changeRows.length && (
                  <p className="text-sm text-muted-foreground">
                    No file changes
                  </p>
                )}
                <DataChangesPicker
                  client="desktop"
                  className={cn(
                    "@container/pr-targets",
                    "@max-md/pr-targets:[&_[data-slot=data-target]]:grid @max-md/pr-targets:[&_[data-slot=data-target]]:grid-cols-[auto_minmax(0,1fr)] @max-md/pr-targets:[&_[data-slot=data-target]]:gap-y-1 @max-md/pr-targets:[&_[data-slot=data-target]]:px-1",
                    "@max-md/pr-targets:[&_[data-slot=item-content]]:col-start-2 @max-md/pr-targets:[&_[data-slot=item-content]]:row-start-1 @max-md/pr-targets:[&_[data-slot=item-content]]:grid @max-md/pr-targets:[&_[data-slot=item-content]]:gap-0",
                    "@max-md/pr-targets:[&_[data-slot=item-title]]:line-clamp-none @max-md/pr-targets:[&_[data-slot=item-title]]:w-auto @max-md/pr-targets:[&_[data-slot=item-title]]:wrap-anywhere",
                    "@max-md/pr-targets:[&_[data-slot=item-description]]:line-clamp-none! @max-md/pr-targets:[&_[data-slot=item-description]]:wrap-anywhere",
                    "@max-md/pr-targets:[&_[data-slot=item-media]]:size-4 @max-md/pr-targets:[&_[data-slot=item-actions]]:flex-wrap @max-md/pr-targets:[&_[data-slot=item-media]_[role=img]]:size-4",
                  )}
                  targets={targets}
                  selected={targetIds}
                  onSelectedChange={selectData}
                />
              </>
            )}
            <ConversationFileMentions
              {...p}
              projectId={issue.projectId}
              source={open ? "" : draft.body}
              preferLocalOriginal
            >
              <MarkdownEditor
                layout="message"
                value={generation.partial ?? draft.body}
                ariaLabel={placeholder}
                placeholder={generation.partial !== null ? "" : placeholder}
                fileMentions={
                  generation.partial === null ? draft.file_mentions : undefined
                }
                onChange={(body) => {
                  if (!busy.current) {
                    generation.cancel();
                    edit({ body });
                  }
                }}
                onFileMentionsChange={
                  open
                    ? undefined
                    : (body, file_mentions) => {
                        if (
                          !busy.current &&
                          !latestDraft.current.attempt &&
                          latestDraft.current.body === body &&
                          JSON.stringify(
                            latestDraft.current.file_mentions ?? [],
                          ) !== JSON.stringify(file_mentions)
                        ) {
                          edit({ body, file_mentions });
                        }
                      }
                }
              />
            </ConversationFileMentions>
          </div>
        }
      />

      {canReselect && !send.isPending && (
        <Button
          variant="outline"
          onClick={() => {
            removeStorage(uploadKey);
            if (mixed) {
              removeStorage(mixedKey);
              setMixed(undefined);
            }
            setRetryUpload(undefined);
            send.reset();
            void device.refetch();
          }}
        >
          Choose changes again
        </Button>
      )}
      {comparisonError && !blocked && !dataMode && (
        <div className="flex items-center gap-2 px-4" role="alert">
          {groups.length > 0 && <span>{comparisonError}</span>}
          <Button
            variant="outline"
            size="sm"
            disabled={comparison.isFetching}
            onClick={() => void comparison.refetch()}
          >
            <RotateCwIcon data-icon="inline-start" />
            Try again
          </Button>
        </div>
      )}
      {switching.dialog}
    </>
  );
}
