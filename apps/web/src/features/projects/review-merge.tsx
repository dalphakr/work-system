import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  pullCommands as c,
  issueCommands,
  type MergeMethod,
  type PullRequest,
} from "@work-system/protocol/projects";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import {
  MergeButton,
  MergeConfirmDialogContent,
  MergeFailure,
} from "@work-system/ui/patterns/pr/merge-button";
import { useState } from "react";
import type { z } from "zod";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { hasProjectRuntime } from "../local/client";
import { projectKey, retryBusyDataCommand } from "./data";
import { useProjectEvents } from "./live";
import { preferredMergeMethod, saveMergeMethod } from "./merge-method";
import { cleanupMergedBranch } from "./merged-branch";

const mutationKey = (p: ScreenProps, pullId: string) => [
  ...projectKey(p),
  c.merge.name,
  pullId,
];
export function useMerging(p: ScreenProps, pullId: string, open: boolean) {
  // Merge start and end events refresh this. While Merging shows, a slow check
  // clears it if the end event was missed.
  useProjectEvents(p.session);
  const local = useIsMutating({ mutationKey: mutationKey(p, pullId) });
  const progress = useQuery({
    queryKey: [...projectKey(p), c.mergeStatus.name, pullId],
    queryFn: ({ signal }) => p.command(c.mergeStatus, { pullId }, signal),
    enabled: open,
    refetchInterval: (query) => (query.state.data?.merging ? 5000 : false),
    retry: false,
  });
  return open && (local > 0 || progress.data?.merging === true);
}

type Options = z.output<typeof c.mergeOptions.output>;
type Confirmation = {
  method: MergeMethod;
  headSha: string;
  dataVersion: number;
  requesters: Options["requesters"];
};

const changedPull =
  "The pull request changed. Review the new changes before merging";

function mergeBlockReason(pr: PullRequest, headSha: string, options?: Options) {
  if (options) {
    if (
      options.headSha !== headSha ||
      pr.headSha !== headSha ||
      options.dataVersion !== (pr.dataVersion ?? 0)
    )
      return changedPull;
    if (options.mergeAllowed === false)
      return options.mergeBlockReason ?? "This pull request can't be merged.";
    if (options.mergeAllowed === true) return;
  }
  // Older servers only report the REST mergeable state.
  switch (pr.mergeability) {
    case "dirty":
      return `Conflicts with ${pr.baseBranch}`;
    case "unstable":
      return "Checks are failing";
    case "blocked":
    case "behind":
      return "Blocked by branch protection";
  }
}

type DirectMergeProps = {
  p: ScreenProps;
  pr: PullRequest;
  headSha: string;
  writable: boolean;
  merging: boolean;
  dataBlocked?: string;
  inaccessibleRepository?: string;
};

export function DirectMerge(props: DirectMergeProps) {
  // Discard confirmations and outstanding previews when installation access changes.
  return <MergeControls key={props.inaccessibleRepository ?? ""} {...props} />;
}

function MergeControls({
  p,
  pr,
  headSha,
  writable,
  merging,
  dataBlocked,
  inaccessibleRepository,
}: DirectMergeProps) {
  const client = useQueryClient();
  const notices = useFrameToastManager();
  const pullId = pr.threadId;
  useProjectEvents(p.session);
  const query = useQuery({
    queryKey: [...projectKey(p), c.mergeOptions.name, { pullId }],
    queryFn: ({ signal }) => p.command(c.mergeOptions, { pullId }, signal),
    enabled: writable && !inaccessibleRepository,
    retry: retryBusyDataCommand,
  });
  const [selection, setSelection] = useState<MergeMethod>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const workspaceId = p.session.workspace.id;
  const methods = query.data?.methods ?? [];
  const method =
    selection && methods.includes(selection)
      ? selection
      : preferredMergeMethod(workspaceId, pr.projectId, methods);
  const version = pr.dataVersion ?? 0;
  const reason = inaccessibleRepository
    ? `GitHub can't access ${inaccessibleRepository}`
    : !writable
      ? "You don't have permission to merge"
      : (dataBlocked ??
        (query.isFetchedAfterMount
          ? undefined
          : "Checking merge permissions…") ??
        query.error?.message ??
        mergeBlockReason(pr, headSha, query.data) ??
        (method ? undefined : "Merge methods are unavailable"));

  const merge = useMutation({
    mutationKey: mutationKey(p, pullId),
    mutationFn: async (plan: Confirmation) =>
      p.command(c.merge, {
        pullId,
        headSha: plan.headSha,
        expectedDataVersion: plan.dataVersion || undefined,
        method: plan.method,
        confirmedRequesters: plan.requesters.map((r) => r.id),
      }),
    onSuccess: async (merged, plan) => {
      if (
        merged.state !== "merged" ||
        merged.threadId !== pullId ||
        merged.projectId !== pr.projectId ||
        merged.headSha !== plan.headSha ||
        merged.issueId !== pr.issueId ||
        !hasProjectRuntime()
      )
        return;
      // PR titles are editable. Only the linked issue supplies the display key.
      const issue = await p
        .command(issueCommands.get, { threadId: merged.issueId })
        .catch(() => undefined);
      if (
        issue &&
        issue.threadId === merged.issueId &&
        issue.projectId === merged.projectId
      )
        await cleanupMergedBranch(
          client,
          notices,
          {
            workspaceId: p.session.workspace.id,
            memberId: p.session.member.id,
          },
          issue,
          { pullId, branch: merged.headBranch, headSha: plan.headSha },
        );
    },
    onError: async (error) => {
      if (
        error instanceof CommandError &&
        error.code === "pull_request_changed"
      )
        await p.command(c.refresh, { pullId });
    },
    onSettled: () => client.invalidateQueries({ queryKey: projectKey(p) }),
  });
  const preview = useMutation({
    mutationFn: async (selected: MergeMethod) => {
      const { data: latest } = await query.refetch({ throwOnError: true });
      if (!latest) throw new Error("Merge methods are unavailable");
      if (latest.headSha !== headSha || latest.dataVersion !== version) {
        await p.command(c.refresh, { pullId });
        await client.invalidateQueries({ queryKey: projectKey(p) });
        throw new Error(changedPull);
      }
      const blocked = mergeBlockReason(pr, headSha, latest);
      if (blocked) throw new Error(blocked);
      if (!latest.methods.includes(selected))
        throw new Error("The repository does not allow this merge method.");
      return {
        method: selected,
        headSha,
        dataVersion: version,
        requesters: latest.requesters,
      };
    },
  });
  const start = () => {
    if (!reason && method && !merging && !preview.isPending) {
      merge.reset();
      preview.mutate(method, {
        onSuccess: (plan) => {
          if (plan.requesters.length) setConfirmation(plan);
          else merge.mutate(plan);
        },
      });
    }
  };
  const failure =
    preview.error ??
    merge.error ??
    (!inaccessibleRepository && query.isFetchedAfterMount
      ? query.error
      : undefined);
  const dialog =
    confirmation &&
    confirmation.headSha === headSha &&
    confirmation.dataVersion === version &&
    confirmation.method === method &&
    !reason &&
    !merging
      ? confirmation
      : undefined;
  return (
    <div className="grid gap-2">
      <MergeButton
        method={method ?? "squash"}
        methods={methods}
        onMethodChange={(next) => {
          setSelection(next);
          saveMergeMethod(workspaceId, pr.projectId, next);
        }}
        disabledReason={reason}
        pending={merging || preview.isPending}
        onMerge={start}
      />
      {failure && (
        <MergeFailure
          reason={failure.message}
          retrying={query.isFetching || preview.isPending || merging}
          onRetry={query.error ? () => void query.refetch() : start}
        />
      )}
      <AlertDialog
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open) setConfirmation(undefined);
        }}
      >
        {dialog && (
          <MergeConfirmDialogContent
            method={dialog.method}
            requesters={dialog.requesters.map((r) => r.name)}
            onConfirm={() => {
              setConfirmation(undefined);
              merge.mutate(dialog);
            }}
          />
        )}
      </AlertDialog>
    </div>
  );
}
