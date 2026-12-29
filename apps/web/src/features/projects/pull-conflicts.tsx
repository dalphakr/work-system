import { parseDiffFromFile } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  pullCommands as c,
  type PullRequest,
  projectCommands,
} from "@work-system/protocol/projects";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { diffOptions, diffThemeStyle } from "@work-system/ui/patterns/pr/diff";
import { GitMessage } from "@work-system/ui/patterns/project/branch-switch-notices";
import { DisabledHint } from "@work-system/ui/patterns/thread/thread-parts";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { GitMerge } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { z } from "zod";
import {
  failureReason,
  failureText,
  notifyFailure,
} from "../../action-failure";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { FrameHeader } from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import {
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
} from "../local/client";
import { useLinkFolder } from "../local/link-folder-required";
import { saveBeforeBranchSwitch } from "./branch-save";
import { projectKey, useData } from "./data";
import { githubConnectionCancelled, useGitHubConnected } from "./github-gate";
import { readProjectTextStream } from "./pull-description";

const targetSchema = c.prepareBaseMerge.output
  .omit({ baseBranch: true })
  .extend({
    expectedMemberId: z.uuid(),
  });
const mergeSchema = z
  .object({
    target: targetSchema,
    mergeId: z.uuid(),
    baseBranch: z.string(),
    files: z.array(z.string()),
    remaining: z.array(z.string()),
    pushed: z.boolean(),
    committed: z.boolean(),
    commit: z.string().optional(),
  })
  .nullable();
const status = z.object({
  branch: z.string().optional(),
  changes: z.array(z.unknown()).optional(),
});
const fileSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("unmerged"),
    revision: z.string(),
    ancestor: z.string().nullable(),
    issue: z.string().nullable(),
    base: z.string().nullable(),
    current: z.string(),
  }),
  z.object({ state: z.enum(["manual", "resolved"]) }),
]);

type Merge = NonNullable<z.infer<typeof mergeSchema>>;
type MergePull = Pick<
  PullRequest,
  "threadId" | "projectId" | "headSha" | "headBranch" | "baseBranch"
> & { title?: string };
const mergeKey = (p: ScreenProps, pullId: string) => [
  ...projectKey(p),
  "base-merge",
  pullId,
];

function useBaseMerge(p: ScreenProps, pr: MergePull | undefined) {
  const query = useQueryClient();
  const connected = useGitHubConnected();
  const pullId = pr?.threadId ?? "";
  const key = mergeKey(p, pullId);
  const member = p.session.member.id;
  const state = useQuery({
    queryKey: key,
    enabled: hasProjectRuntime() && Boolean(pr),
    retry: false,
    queryFn: async () =>
      mergeSchema.parse(
        await localCommand("local.getBaseMerge", {
          projectId: pr?.projectId,
          pullId,
          expectedMemberId: member,
        }),
      ),
  });
  const start = useMutation({
    mutationFn: async () => {
      if (!pr?.headSha) throw new Error("Refresh this pull request first.");
      const existing = await state.refetch({ throwOnError: true });
      if (existing.data && !existing.data.pushed) return;
      const { baseBranch: _, ...target } = await p.command(c.prepareBaseMerge, {
        pullId,
        expectedHeadSha: pr.headSha,
      });
      await saveBeforeBranchSwitch({
        workspaceId: p.session.workspace.id,
        memberId: member,
        projectId: target.projectId,
      });
      await connected(() =>
        localCommand("local.startBaseMerge", {
          ...target,
          expectedMemberId: member,
        }),
      );
      await query.invalidateQueries({ queryKey: key });
    },
  });
  return { state, start, key };
}

function missingLocalFolder(error: unknown) {
  return (
    error instanceof LocalCommandError &&
    ["not_connected", "folder_missing"].includes(error.code)
  );
}

function useConflictLocalStatus(
  p: ScreenProps,
  projectId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [...projectKey(p), "conflict-local-status", projectId],
    enabled: enabled && hasProjectRuntime(),
    queryFn: async () =>
      status.parse(
        await localCommand("local.getStatus", {
          projectId,
          expectedMemberId: p.session.member.id,
        }),
      ),
    retry: false,
    refetchInterval: 5000,
  });
}

export function ResolveConflictsButton({
  p,
  pr,
  writable,
}: {
  p: ScreenProps;
  pr: MergePull;
  writable: boolean;
}) {
  const { state, start } = useBaseMerge(p, pr);
  const notices = useFrameToastManager();
  const local = useConflictLocalStatus(p, pr.projectId, writable);
  const needsFolder = hasProjectRuntime() && missingLocalFolder(local.error);
  const issueId = pr.title?.match(/^[A-Z][A-Z0-9]*-\d+/)?.[0];
  const currentBranch = local.data?.branch || pr.baseBranch;
  const reason = !writable
    ? "Write access to this project is unavailable."
    : !hasProjectRuntime()
      ? "Link a local folder to open a pull request"
      : needsFolder
        ? undefined
        : local.data?.branch !== pr.headBranch
          ? issueId
            ? `Your changes are on ${currentBranch}. Set ${issueId} as current issue to include them`
            : `Your changes are on ${currentBranch}. Set this issue as current issue to include them`
          : !state.data && (local.data?.changes?.length ?? 0) > 0
            ? "Commit or leave your local changes first"
            : undefined;
  return (
    <DisabledHint hint={reason}>
      <Button
        variant="outline"
        disabled={Boolean(reason) || start.isPending}
        aria-busy={start.isPending}
        onClick={() => {
          if (start.isPending || reason) return;
          if (needsFolder) {
            p.navigate(
              { kind: "pull-conflicts", id: pr.threadId },
              { target: "drawer" },
            );
            return;
          }
          start.mutate(undefined, {
            onSuccess: () =>
              p.navigate(
                { kind: "pull-conflicts", id: pr.threadId },
                { target: "drawer" },
              ),
            onError: (error) => {
              if (githubConnectionCancelled(error)) return;
              notifyFailure(
                notices,
                "Couldn't start resolving conflicts.",
                error,
              );
            },
          });
        }}
      >
        {start.isPending && <Spinner aria-hidden />}
        {start.isPending ? "Preparing conflicts…" : "Resolve conflicts"}
      </Button>
    </DisabledHint>
  );
}

export function PullConflicts(p: ScreenProps) {
  const pullId = p.location.id ?? "";
  const query = useQueryClient();
  const connected = useGitHubConnected();
  const pr = useQuery({
    queryKey: [...mergeKey(p, pullId), "pull"],
    queryFn: ({ signal }) => p.command(c.get, { pullId }, signal),
    retry: false,
  });
  const { state, start, key } = useBaseMerge(p, pr.data);
  const projectId = pr.data?.projectId ?? "";
  const project = useData(
    p,
    projectCommands.get,
    { projectId },
    !!projectId && hasProjectRuntime(),
  );
  const writable =
    project.isSuccess &&
    !!project.data.role &&
    !project.data.archived &&
    project.data.access === "granted";
  const folderStatus = useConflictLocalStatus(p, projectId, writable);
  const [recoveringFolder, setRecoveringFolder] = useState(false);
  const folder = useLinkFolder(p.session, projectId, () => {
    void folderStatus.refetch();
    void state.refetch();
  });
  const folderUnavailable =
    missingLocalFolder(state.error) || missingLocalFolder(folderStatus.error);
  const needsFolder = writable && folderUnavailable;
  const mayStart =
    !!pr.data &&
    writable &&
    folderStatus.isSuccess &&
    folderStatus.data.branch === pr.data.headBranch &&
    !folderStatus.data.changes?.length;

  const merge = state.data;
  const missing =
    pr.error instanceof CommandError && [403, 404].includes(pr.error.status);
  const unavailable =
    state.error instanceof LocalCommandError &&
    ["not_connected", "folder_missing", "forbidden", "wrong_account"].includes(
      state.error.code,
    );
  const returnToPull =
    pr.isSuccess &&
    (!hasProjectRuntime() ||
      (unavailable &&
        !needsFolder &&
        (!missingLocalFolder(state.error) || project.isFetched)) ||
      (state.isSuccess &&
        !merge &&
        !recoveringFolder &&
        !needsFolder &&
        (project.isFetched || !project.isEnabled) &&
        (!writable || folderStatus.isFetched)) ||
      Boolean(merge?.pushed && merge.commit === pr.data.headSha));
  const { dismissDrawer, reportNotFound } = p;
  useEffect(() => {
    if (missing) reportNotFound?.();
    else if (returnToPull) dismissDrawer?.();
  }, [dismissDrawer, missing, reportNotFound, returnToPull]);
  const action = useMutation({
    mutationFn: async (kind: "complete" | "cancel" | "refresh") => {
      if (!merge) return;
      const handle = { ...merge.target, mergeId: merge.mergeId };
      if (kind !== "refresh") {
        try {
          if (kind === "cancel")
            await localCommand("local.abortBaseMerge", handle);
          else
            await connected(() =>
              localCommand("local.completeBaseMerge", handle),
            );
        } finally {
          // A push can fail after Git has written the merge commit. Read the
          // receipt again so the Drawer can retry that commit and hide Cancel.
          await query.invalidateQueries({ queryKey: key });
        }
      }
      if (kind === "cancel") {
        p.dismissDrawer?.();
        return;
      }
      await p.command(c.refresh, { pullId });
      await query.invalidateQueries({ queryKey: projectKey(p) });
      p.dismissDrawer?.();
    },
  });
  const refreshFiles = () => query.invalidateQueries({ queryKey: key });
  const actionFailure = failureReason(action.error);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <FrameHeader>
        <TabHeader
          layout="drawer"
          path={[]}
          current={{ label: "Resolve conflicts", icon: <GitMerge /> }}
        />
      </FrameHeader>
      <div className="flex flex-col gap-4 p-4">
        {pr.isSuccess && !returnToPull && (
          <p className="font-mono text-xs break-all">
            <span className="sr-only">Merge </span>
            {pr.data.headBranch} <span aria-hidden>→</span>
            <span className="sr-only"> into </span> {pr.data.baseBranch}
          </p>
        )}
        {returnToPull ? null : needsFolder ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm">Link a local folder to resolve conflicts.</p>
            <Button
              onClick={() => {
                setRecoveringFolder(true);
                folder.link();
              }}
            >
              Link local folder
            </Button>
            {folder.error && (
              <p role="alert" className="text-sm text-destructive">
                {folder.error}
              </p>
            )}
          </div>
        ) : recoveringFolder && state.isSuccess && !merge ? (
          <div className="flex flex-col items-start gap-2">
            {folderStatus.isFetching && !folderStatus.isSuccess ? (
              <Skeleton className="h-12 w-full" />
            ) : !mayStart ? (
              <p className="text-sm wrap-anywhere">
                Switch to {pr.data?.headBranch} and commit or set aside local
                changes before resolving conflicts.
              </p>
            ) : (
              <Button
                disabled={start.isPending}
                aria-busy={start.isPending}
                onClick={() => start.mutate()}
              >
                {start.isPending && <Spinner aria-hidden />}
                Resolve conflicts
              </Button>
            )}
            {start.error && !githubConnectionCancelled(start.error) && (
              <p
                role="alert"
                className="text-sm wrap-anywhere text-destructive"
              >
                {failureText("Couldn't prepare conflicts.", start.error)}
              </p>
            )}
          </div>
        ) : folderUnavailable && project.isPending ? (
          <Skeleton className="h-12" />
        ) : pr.isError || state.isError ? (
          <div className="space-y-2">
            <p role="alert">
              {failureText("Couldn't load conflicts.", pr.error ?? state.error)}
            </p>
            <RetryButton
              pending={pr.isError ? pr.isFetching : state.isFetching}
              onClick={() => void (pr.isError ? pr.refetch() : state.refetch())}
            />
          </div>
        ) : pr.isPending || state.isPending ? (
          <Skeleton className="h-12" />
        ) : merge ? (
          <>
            <header className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 break-words text-sm">
                {merge.pushed
                  ? "Merge commit pushed."
                  : `${merge.remaining.length} ${merge.remaining.length === 1 ? "file conflicts" : "files conflict"} with ${merge.baseBranch}`}
              </p>
              <div className="flex flex-wrap gap-2">
                {merge.pushed ? (
                  <Button
                    variant="outline"
                    onClick={() =>
                      p.navigate(
                        { kind: "pull-request", id: pullId },
                        { target: "current" },
                      )
                    }
                  >
                    Open pull request
                  </Button>
                ) : (
                  <>
                    {!merge.committed && (
                      <Button
                        variant="outline"
                        disabled={action.isPending}
                        onClick={() => action.mutate("cancel")}
                      >
                        Cancel
                      </Button>
                    )}
                    <Button
                      disabled={merge.remaining.length > 0 || action.isPending}
                      onClick={() => action.mutate("complete")}
                    >
                      Complete merge
                    </Button>
                  </>
                )}
              </div>
            </header>
            {action.error && !githubConnectionCancelled(action.error) && (
              <div className="space-y-2">
                <div role="alert" className="space-y-1 text-sm">
                  <p>
                    {action.variables === "cancel"
                      ? "Couldn't cancel the merge."
                      : merge.pushed
                        ? "Couldn't refresh the pull request."
                        : "Couldn't complete the merge."}
                  </p>
                  {actionFailure && <GitMessage>{actionFailure}</GitMessage>}
                </div>
                {(merge.pushed || merge.committed) && (
                  <RetryButton
                    pending={action.isPending}
                    onClick={() =>
                      action.mutate(merge.pushed ? "refresh" : "complete")
                    }
                  />
                )}
              </div>
            )}
            {!merge.pushed &&
              merge.files.map((path) => (
                <ConflictFile
                  key={path}
                  merge={merge}
                  path={path}
                  refresh={refreshFiles}
                />
              ))}
            {!merge.pushed && merge.remaining.length > 0 && (
              <Button
                variant="outline"
                className="self-start"
                onClick={() => void refreshFiles()}
              >
                Refresh resolved files
              </Button>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

function ConflictFile({
  merge,
  path,
  refresh,
}: {
  merge: Merge;
  path: string;
  refresh: () => Promise<void>;
}) {
  const handle = { ...merge.target, mergeId: merge.mergeId, path };
  const unresolved = merge.remaining.includes(path);
  const suggestionErrorId = useId();
  const file = useQuery({
    queryKey: ["base-merge-file", handle],
    enabled: unresolved,
    queryFn: async () =>
      fileSchema.parse(await localCommand("local.readBaseMergeFile", handle)),
    retry: false,
    gcTime: 0,
  });
  const readable = file.data?.state === "unmerged" ? file.data : undefined;
  const [preview, setPreview] = useState("");
  const [editing, setEditing] = useState(false);
  const suggestion = useQuery({
    queryKey: ["base-merge-suggestion", handle, readable?.revision],
    enabled: unresolved && Boolean(readable) && !editing,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!readable) throw new Error("Open the file in your editor.");
      setPreview("");
      return readProjectTextStream(
        c.suggestResolution,
        {
          pullId: handle.pullId,
          expectedHeadSha: handle.expectedHeadSha,
          expectedBaseSha: handle.expectedBaseSha,
          path,
          ancestor: readable.ancestor,
          issue: readable.issue,
          base: readable.base,
        },
        signal,
        (text) => setPreview((previous) => previous + text),
      );
    },
  });
  const accept = useMutation({
    mutationFn: async (content: { value: string; revision: string }) => {
      await localCommand("local.writeResolution", {
        ...handle,
        content: content.value,
        revision: content.revision,
      });
      await refresh();
    },
  });
  const openEditor = useMutation({
    mutationFn: async () => {
      await localCommand("local.files.open", {
        projectId: handle.projectId,
        expectedMemberId: handle.expectedMemberId,
        path,
      });
      setEditing(true);
    },
  });
  const proposal =
    editing || !unresolved ? undefined : suggestion.data?.content;
  const diff =
    proposal !== undefined && readable
      ? parseDiffFromFile(
          readable.issue === null
            ? null
            : { name: path, contents: readable.issue },
          { name: path, contents: proposal },
        )
      : undefined;
  return (
    <section
      aria-label={path}
      aria-describedby={
        !editing && suggestion.isError ? suggestionErrorId : undefined
      }
      className="min-w-0 space-y-3 rounded-md border p-3"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 break-all text-sm font-medium">{path}</h2>
        {(!unresolved ||
          diff ||
          editing ||
          file.data?.state === "manual" ||
          suggestion.isError) && (
          <Badge variant="secondary">
            {!unresolved
              ? "Accepted"
              : diff
                ? "Suggested"
                : "Resolve in editor"}
          </Badge>
        )}
      </header>
      {unresolved && (
        <>
          {!editing && (file.isFetching || suggestion.isFetching) && (
            <div
              role="status"
              className="space-y-2 text-sm text-muted-foreground"
            >
              <p>Suggesting a resolution</p>
              {preview ? (
                <pre className="whitespace-pre-wrap break-all">{preview}</pre>
              ) : (
                <Skeleton className="h-12" />
              )}
            </div>
          )}
          {file.error && (
            <p role="alert">
              {failureText("Couldn't read this file.", file.error)}
            </p>
          )}
          {diff && (
            <FileDiff
              fileDiff={diff}
              style={diffThemeStyle}
              options={diffOptions}
            />
          )}
          {editing && (
            <p className="text-sm">
              Save and stage your changes in your editor, then refresh the
              resolved files.
            </p>
          )}
          {openEditor.error && (
            <p role="alert">
              {failureText("Couldn't open this file.", openEditor.error)}
            </p>
          )}
          {accept.error && (
            <p role="alert">
              {failureText("Couldn't accept this resolution.", accept.error)}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {proposal !== undefined && readable && (
              <Button
                size="sm"
                disabled={accept.isPending || openEditor.isPending}
                onClick={() =>
                  accept.mutate({
                    value: proposal,
                    revision: readable.revision,
                  })
                }
              >
                Accept
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={openEditor.isPending || accept.isPending}
              onClick={() => openEditor.mutate()}
            >
              {!editing && suggestion.isError
                ? "Resolve in editor"
                : "Edit in editor"}
            </Button>
          </div>
          {!editing && suggestion.error && (
            <p
              id={suggestionErrorId}
              role="alert"
              className="text-sm wrap-anywhere text-destructive"
            >
              {failureText("Couldn't suggest a resolution.", suggestion.error)}
            </p>
          )}
        </>
      )}
    </section>
  );
}
