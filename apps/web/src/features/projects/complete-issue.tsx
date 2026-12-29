import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import {
  issueCommands as c,
  type Issue,
  pullCommands,
} from "@work-system/protocol/projects";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { MergeFailureMenuContent } from "@work-system/ui/patterns/issue/issue-menus";
import { mergeMethodLabel } from "@work-system/ui/patterns/pr/pr-types";
import { CompleteIssueDialogContent } from "@work-system/ui/screens/my-issues/complete-issue-dialog";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { createUuid } from "../../uuid";
import { projectKey, useAction } from "./data";
import { githubConnectionCancelled, useGitHubConnected } from "./github-gate";
import { useProjectEvents } from "./live";
import { preferredMergeMethod } from "./merge-method";
import { cleanupMergedBranch } from "./merged-branch";

type Pulls = z.output<typeof c.completion.output>["pulls"];
export type IssueEdits = Partial<
  Pick<Issue, "assigneeId" | "priority" | "status" | "dueDate" | "title">
>;
type FormSubmission = { fields: IssueEdits; onSaved: () => void };
type Attempt = {
  issue: Issue;
  pulls: Pulls;
  requestId: string;
  form?: FormSubmission;
};
type Failure = { attempt: Attempt; reason: string };
export function useIssueUpdate(
  p: Pick<ScreenProps, "command" | "session" | "navigate">,
  surface: "row" | "thread",
  watchMerges: boolean,
) {
  const client = useQueryClient();
  const action = useAction(p),
    toast = useFrameToastManager(),
    // A status change that updates a pull request needs the member's GitHub
    // account; without it the Connect GitHub Dialog opens first (03 ST-03, GH-07).
    connected = useGitHubConnected();
  const [pending, setPending] = useState<{
    attempt: Attempt;
    changed: boolean;
  } | null>(null);
  const [running, setRunning] = useState<Set<string>>(() => new Set());
  const [closing, setClosing] = useState<Set<string>>(() => new Set());
  const [failed, setFailed] = useState<Record<string, Failure>>({});
  // Merge start and end events refresh this. While Merging shows, a slow check
  // clears it if the end event was missed.
  useProjectEvents(p.session);
  const progress = useQuery({
    queryKey: [...projectKey(p), c.merging.name],
    queryFn: ({ signal }) => p.command(c.merging, {}, signal),
    enabled: watchMerges,
    retry: false,
    staleTime: 900,
    refetchInterval: (query) =>
      query.state.data?.threadIds.length ? 5000 : false,
  });
  const failures = Object.values(failed);
  const states = useQueries({
    queries: failures.map(({ attempt }) => {
      const input = { pullId: attempt.pulls[0]?.pullId ?? "" };
      return {
        queryKey: [...projectKey(p), pullCommands.get.name, input],
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          p.command(pullCommands.get, input, signal),
        retry: false,
      };
    }),
  });
  useEffect(() => {
    const obsolete = failures.filter(
      (_, i) => states[i]?.data && states[i]?.data?.state !== "open",
    );
    if (!obsolete.length) return;
    setFailed((prev) => {
      const next = { ...prev };
      for (const failure of obsolete)
        if (next[failure.attempt.issue.threadId] === failure)
          delete next[failure.attempt.issue.threadId];
      return next;
    });
  }, [failures, states]);
  function openPull(pullId: string) {
    p.navigate({ kind: "pull-request", id: pullId }, { element: "thread" });
  }
  async function prepare(
    issue: Issue,
    pulls: Pulls,
    changed = false,
    form?: FormSubmission,
  ) {
    const enriched = await Promise.all(
      pulls.map(async (pull) => {
        let databaseNames = pull.databaseNames;
        if (pull.expectedDataVersion && !databaseNames?.length) {
          try {
            const summary = await p.command(dataPullCommands.get, {
              pullRequestId: pull.pullId,
            });
            databaseNames = summary.databases.flatMap((db) =>
              db.access === "visible" ? [db.displayName] : [],
            );
          } catch {
            // Fall back to generic description when database names are unavailable.
          }
        }
        return {
          ...pull,
          databaseNames,
          method: pull.dataOnly
            ? undefined
            : preferredMergeMethod(
                p.session.workspace.id,
                issue.projectId,
                pull.methods ?? ["squash"],
              ),
        };
      }),
    );
    setPending({
      changed,
      attempt: {
        issue,
        requestId: createUuid(),
        pulls: enriched,
        form,
      },
    });
  }
  async function submit(attempt: Attempt) {
    const { issue, pulls, requestId } = attempt,
      id = issue.threadId;
    setRunning((prev) => new Set(prev).add(id));
    setFailed((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    try {
      const completed = await connected(() =>
        p.command(c.update, {
          threadId: id,
          ...(pulls.length ? { requestId } : {}),
          ...attempt.form?.fields,
          status: "completed",
          confirmMerges: pulls.map(
            ({ pullId, headSha, expectedDataVersion, method }) => ({
              pullId,
              headSha,
              expectedDataVersion,
              method,
            }),
          ),
        }),
      );
      if (
        completed.status === "completed" &&
        completed.threadId === id &&
        completed.projectId === issue.projectId
      ) {
        attempt.form?.onSaved();
        for (const pull of pulls) {
          if (!pull.dataOnly && pull.headSha)
            await cleanupMergedBranch(
              client,
              toast,
              {
                workspaceId: p.session.workspace.id,
                memberId: p.session.member.id,
              },
              completed,
              {
                pullId: pull.pullId,
                branch: pull.branch,
                headSha: pull.headSha,
              },
            );
        }
      }
    } catch (e) {
      if (githubConnectionCancelled(e)) return;
      if (
        e instanceof CommandError &&
        ["pull_request_changed", "merge_confirmation_required"].includes(e.code)
      ) {
        const latest = await p.command(c.completion, { threadId: id });
        await prepare(issue, latest.pulls, true, attempt.form);
        return;
      }
      const reason =
        e instanceof Error ? e.message : "Couldn't merge the pull request";
      const first = pulls[0];
      if (surface === "row")
        setFailed((prev) => ({ ...prev, [id]: { attempt, reason } }));
      else if (first && toast)
        toast.add({
          title: "Couldn't merge the pull request",
          description: reason,
          type: "error",
          actionProps: {
            children: "Open pull request",
            onClick: () => openPull(first.pullId),
          },
        });
      else throw e;
    } finally {
      setRunning((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }
  function update(issue: Issue, fields: IssueEdits, onSaved?: () => void) {
    action.mutate(async () => {
      if (fields.status === "completed" && issue.status !== "completed") {
        const { pulls } = await p.command(c.completion, {
          threadId: issue.threadId,
        });
        if (pulls.length) {
          await prepare(
            issue,
            pulls,
            false,
            onSaved ? { fields, onSaved } : undefined,
          );
          return;
        }
      }
      const isClosing = fields.status === "closed" && issue.status !== "closed";
      if (isClosing) setClosing((prev) => new Set(prev).add(issue.threadId));
      try {
        await connected(() =>
          p.command(c.update, { threadId: issue.threadId, ...fields }),
        );
        onSaved?.();
      } catch (e) {
        if (!githubConnectionCancelled(e)) throw e;
      } finally {
        if (isClosing)
          setClosing((prev) => {
            const next = new Set(prev);
            next.delete(issue.threadId);
            return next;
          });
      }
    });
  }
  function rowPending(id: string) {
    if (running.has(id) || progress.data?.threadIds.includes(id))
      return "merging" as const;
    if (closing.has(id)) return "closing" as const;
    if (failed[id]) return "merge-failed" as const;
    return undefined;
  }
  function failureMenu(id: string) {
    const failure = failed[id],
      first = failure?.attempt.pulls[0];
    if (!failure || !first) return null;
    return (
      <MergeFailureMenuContent
        reason={failure.reason}
        onRetry={() => action.mutate(() => submit(failure.attempt))}
        onOpenPullRequest={() => openPull(first.pullId)}
      />
    );
  }
  const first = pending?.attempt.pulls[0];
  const firstDataOnly = first?.dataOnly === true;
  const firstDatabaseNames = first?.databaseNames ?? [];
  const firstVerb =
    first?.method === "rebase"
      ? "rebases and merges"
      : first?.method === "merge"
        ? "merges"
        : "squashes and merges";
  const firstMergeLabel = firstDataOnly
    ? "Merge"
    : mergeMethodLabel[first?.method ?? "squash"];
  const firstMergeDescription = first
    ? firstDataOnly
      ? firstDatabaseNames.length
        ? `This applies the data changes of the linked pull request to ${firstDatabaseNames.join(", ")}`
        : "This applies the data changes of the linked pull request"
      : firstDatabaseNames.length
        ? `This ${firstVerb} the linked pull request into ${first.baseBranch}, applies its data changes to ${firstDatabaseNames.join(", ")}`
        : `This ${firstVerb} the linked pull request into ${first.baseBranch}`
    : "";
  const dialog = pending && (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
    >
      {first ? (
        <CompleteIssueDialogContent
          issueId={pending.attempt.issue.identifier}
          changed={pending.changed}
          pullRequest={first}
          dataOnly={firstDataOnly}
          mergeLabel={firstMergeLabel}
          mergeDescription={firstMergeDescription}
          onConfirm={() => {
            setPending(null);
            action.mutate(() => submit(pending.attempt));
          }}
        />
      ) : (
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Complete {pending.attempt.issue.identifier}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The pull request changed since you opened this. There is no open
              pull request to merge.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setPending(null);
                action.mutate(() => submit(pending.attempt));
              }}
            >
              Complete issue
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
  return { action, update, dialog, rowPending, failureMenu };
}
