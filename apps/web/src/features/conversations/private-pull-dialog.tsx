import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { issueCommands, pullCommands } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  MakePublicDialog,
  type MakePublicScope,
} from "@work-system/ui/patterns/thread/make-public-dialog";
import { useRef, useState } from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { LoadErrorEmpty } from "../../load-error";
import {
  hasProjectRuntime,
  localCommand,
  localRuntimeUnavailable,
} from "../local/client";
import { projectKey } from "../projects/data";
import { useGitHubConnected } from "../projects/github-gate";
import { usePrivatePullData } from "../projects/private-pull-data";
import { key } from "./data";

const parentPrivate = "Make the parent thread public first.";
const pushed = z.object({
  publicationId: z.hash("sha256"),
  sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
});
export function PrivatePullDialog(
  p: ScreenProps & {
    thread: ConversationThread;
    channelName: string;
    close: () => void;
  },
) {
  const [scope, setScope] = useState<MakePublicScope>("thread_only");
  const [includeWorkLogs, setIncludeWorkLogs] = useState(true);
  const [step, setStep] = useState("");
  const isAiThread = !!p.thread.agentPostKind || !!p.thread.authorAgent;
  const flight = useRef(false);
  const connected = useGitHubConnected();
  const cache = useQueryClient();
  const threadId = p.thread.id;
  const preview = useQuery({
    queryKey: [...key(p), "pull-publication", threadId],
    retry: false,
    queryFn: async ({ signal }) => {
      const [draft, view] = await Promise.all([
        p.command(pullCommands.privateDraft, { threadId }, signal),
        p.command(c.getThread, { threadId }, signal),
      ]);
      const parent = view.ancestors.at(-1);
      if (
        parent?.id !== draft.issueId ||
        view.ancestors.slice(0, -1).some((t) => t.isPrivate)
      )
        throw Error(parentPrivate);
      const issue = await p.command(
        issueCommands.get,
        { threadId: draft.issueId },
        signal,
      );
      return {
        draft,
        privateIssueId: parent.isPrivate ? issue.identifier : undefined,
        privateReplyCount: view.privateReplyCount,
      };
    },
  });
  const targets = preview.data?.draft.data_targets ?? [];
  const data = usePrivatePullData(
    p,
    threadId,
    preview.data?.draft.issueId ?? "",
    targets,
  );
  const publish = useMutation({
    mutationFn: async () => {
      if (!preview.data)
        throw Error("Reload the pull request before publishing.");
      const { draft } = preview.data;
      const identity = {
        threadId,
        projectId: draft.projectId,
        expectedMemberId: p.session.member.id,
        expectedWorkspaceId: p.session.workspace.id,
        dataTargets: targets,
        draft: draft.draft,
      };
      if (!hasProjectRuntime()) throw Error(localRuntimeUnavailable);
      if (targets.length && !data.complete)
        throw Error(
          data.origin.data
            ? "The selected changes are no longer available. Review the selection before publishing."
            : "Open this on the device with your local changes to see the data changes.",
        );
      let commit: z.output<typeof pushed> | undefined;
      if (draft.branch) {
        setStep("Prepare commit");
        await connected(() =>
          localCommand("local.preparePrivatePullCommit", {
            ...identity,
            branch: draft.branch,
            paths: draft.paths,
            message: draft.title,
          }),
        );
        setStep("Push branch");
        commit = pushed.parse(
          await connected(() =>
            localCommand("local.pushPrivatePullCommit", identity),
          ),
        );
      }
      setStep("Create pull request");
      if (targets.length) {
        return localCommand("local.data.upload", {
          destination: "publish_private_pull_request",
          projectId: draft.projectId,
          pullRequestId: threadId,
          expectedHeadSha: commit?.sha,
          publicationId: commit?.publicationId,
          expectedPaths: draft.paths,
          scope,
          draft: draft.draft,
          branch: draft.issueId,
          selections: data.selections,
          expectedMemberId: p.session.member.id,
          expectedWorkspaceId: p.session.workspace.id,
          includeWorkLogs:
            isAiThread && scope === "with_replies" ? includeWorkLogs : false,
        });
      }
      return p.command(c.publishThread, {
        threadId,
        expectedHeadSha: commit?.sha,
        publicationId: commit?.publicationId,
        expectedPaths: draft.paths,
        draft: draft.draft,
        scope,
        includeWorkLogs:
          isAiThread && scope === "with_replies" ? includeWorkLogs : false,
      });
    },
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({
          queryKey: key(p),
          predicate: (q) => q.queryKey[2] !== "pull-publication",
        }),
        cache.invalidateQueries({ queryKey: projectKey(p) }),
      ]);
      p.close();
    },
    onSettled: () => {
      flight.current = false;
    },
  });
  if (!preview.isSuccess)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) p.close();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create this pull request?</DialogTitle>
          </DialogHeader>
          <DialogBody>
            {preview.error ? (
              <LoadErrorEmpty
                message="Couldn't prepare this pull request."
                description={
                  preview.error.message === parentPrivate
                    ? parentPrivate
                    : undefined
                }
                error={preview.error}
                onRetry={() => void preview.refetch()}
              />
            ) : (
              <p role="status">Loading…</p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => p.close()}>
              Cancel
            </Button>
            <Button disabled>Create pull request</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  return (
    <MakePublicDialog
      open
      onOpenChange={(open) => {
        if (!open && !flight.current) p.close();
      }}
      location={p.channelName}
      privateReplyCount={preview.data.privateReplyCount}
      scope={scope}
      onScopeChange={setScope}
      agent={
        isAiThread
          ? {
              includeWorkLogs,
              onIncludeWorkLogsChange: setIncludeWorkLogs,
            }
          : undefined
      }
      target={{
        kind: "pull-request",
        branch: preview.data.draft.branch || preview.data.draft.title,
        tableCount: data.targets.filter((t) => t.kind === "table").length,
        fileCount: preview.data.draft.paths.length,
        privateIssueId: preview.data.privateIssueId,
      }}
      publishing={publish.isPending}
      error={
        publish.error ? { step, reason: publish.error.message } : undefined
      }
      onConfirm={() => {
        if (!flight.current) {
          flight.current = true;
          publish.mutate();
        }
      }}
    />
  );
}
