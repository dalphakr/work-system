import { useQueryClient } from "@tanstack/react-query";
import {
  type Issue,
  issueBranch,
  issueCommands,
  type Project,
} from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import {
  branchSwitchedToast,
  branchSwitchFailedToast,
} from "@work-system/ui/patterns/project/branch-switch-notices";
import {
  SwitchBranchDialog,
  type SwitchChangesChoice,
} from "@work-system/ui/patterns/project/switch-branch-dialog";
import { useState } from "react";
import { z } from "zod";
import { failureReason, notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import {
  connectProjectFolder,
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
  localRuntimeUnavailable,
} from "../local/client";
import {
  AgentSwitchAlertDialog,
  agentRunInProgress,
  projectAgentRuns,
  stopAndRetryProjectSwitch,
} from "./agent-switch-alert";
import { saveBeforeBranchSwitch } from "./branch-save";
import { type Connection, useAction } from "./data";
import { githubConnectionCancelled, useGitHubConnected } from "./github-gate";
import {
  checkIssueAccount,
  type IssueCheckout,
  issueCheckout,
} from "./issue-checkout";

const checkout = z.object({
  branch: z.string(),
  headSha: z.string().nullable().optional(),
  changes: z.array(z.object({ path: z.string(), status: z.string() })),
});
export const switched = z.object({
  warning: z.string().optional(),
  diverged: z.boolean().optional(),
});
type Notices = ReturnType<typeof useFrameToastManager>;
// BR-04 steps 6 and 8, BR-07: setting an Issue always confirms the switch,
// clearing it (BR-05) only reports a problem the member has to act on.
export function notifySwitched(
  notices: Notices,
  {
    target,
    branch,
    clear,
    result,
  }: {
    target: string;
    branch: string;
    clear: boolean;
    result: z.output<typeof switched>;
  },
) {
  const restoreFailed = !!result.warning;
  if (clear && !result.diverged && !restoreFailed) return;
  notices?.add(
    branchSwitchedToast({
      target,
      branch,
      diverged: result.diverged,
      restoreFailed,
    }),
  );
}
// A switch that failed outside the Dialog shows Git's text (LF-07, P-257).
export function notifySwitchFailed(
  notices: Notices,
  target: string,
  error: unknown,
) {
  if (githubConnectionCancelled(error)) return;
  const message = failureReason(error);
  if (message) notices?.add(branchSwitchFailedToast({ target, message }));
  else notifyFailure(notices, `Couldn't switch to ${target}.`, error);
}
type SwitchPlan = {
  issue: Issue;
  projectName: string;
  leaving: string;
  checkout: IssueCheckout;
  target: string;
  clear: boolean;
  files: { path: string; additions: number; deletions: number }[];
};
export function SwitchBranch({
  p,
  project,
  issue,
  current,
  writable,
  refresh,
}: {
  p: ScreenProps;
  project?: Project;
  issue: Issue;
  current: boolean;
  writable: boolean;
  refresh: () => Promise<unknown>;
}) {
  const switching = useBranchSwitch(p, refresh);
  return (
    <>
      <Button
        variant="outline"
        disabled={
          !hasProjectRuntime() ||
          !writable ||
          (!current && ["completed", "closed"].includes(issue.status)) ||
          switching.pending
        }
        title={!hasProjectRuntime() ? localRuntimeUnavailable : undefined}
        onClick={() => project && switching.start(project, issue, current)}
      >
        {current ? "Clear current issue" : "Set as current issue"}
      </Button>
      {switching.dialog}
    </>
  );
}
export function useBranchSwitch(
  p: Connection,
  refresh: () => Promise<unknown>,
) {
  const client = useQueryClient(),
    action = useAction(p),
    connected = useGitHubConnected(),
    frameNotices = useFrameToastManager(),
    // The Home sidebar sits outside every tab frame, so it shows its own notices.
    [ownNotices] = useState(createToastManager),
    notices = frameNotices ?? ownNotices,
    [plan, setPlan] = useState<SwitchPlan>(),
    [agentBlock, setAgentBlock] = useState<{
      plan: SwitchPlan;
      handling?: SwitchChangesChoice;
      count: number;
    }>(),
    [choice, setChoice] = useState<SwitchChangesChoice>("bring"),
    [conflict, setConflict] = useState(false),
    [failure, setFailure] = useState<string>();
  const saveOpenFiles = (projectId: string) =>
    saveBeforeBranchSwitch({
      workspaceId: p.session.workspace.id,
      memberId: p.session.member.id,
      projectId,
    });
  async function readLeavingBranch(next: SwitchPlan) {
    const snapshot = checkout.parse(
      await localCommand("local.getStatus", {
        projectId: next.issue.projectId,
        ...next.checkout,
      }),
    );
    if (snapshot.branch !== next.leaving)
      throw new LocalCommandError(
        "conflict",
        "Your checkout changed. Close this dialog and try again.",
      );
    return snapshot;
  }
  async function perform(next: SwitchPlan, handling?: SwitchChangesChoice) {
    checkIssueAccount(p.session, next.checkout);
    const { issue } = next;
    const projectId = issue.projectId;
    if (handling) {
      await saveOpenFiles(projectId);
      await readLeavingBranch(next);
    }
    const assigned = next.clear
      ? null
      : (await p.command(issueCommands.branch, { threadId: issue.threadId }))
          .branch;
    if (!next.clear && !assigned)
      throw new LocalCommandError("conflict", "No issue branch was assigned.");
    // Assigning the branch may have waited on GitHub while a file was edited.
    await saveOpenFiles(projectId);
    const snapshot = await readLeavingBranch(next);
    const reviewed = new Set(next.files.map((file) => file.path));
    if (snapshot.changes.some((file) => !reviewed.has(file.path))) {
      await confirmChanges(next, snapshot);
      return;
    }
    try {
      const result = switched.parse(
        await connected(() =>
          localCommand(
            next.clear ? "local.clearCurrentIssue" : "local.setCurrentIssue",
            {
              projectId,
              ...next.checkout,
              issueKey: issue.identifier,
              branch: assigned ?? undefined,
              changes: handling,
            },
          ),
        ),
      );
      setPlan(undefined);
      notifySwitched(notices, {
        target: next.clear ? next.target : issue.identifier,
        branch: next.target,
        clear: next.clear,
        result,
      });
      await refresh();
      await Promise.all([
        client.invalidateQueries({ queryKey: ["project-checkout"] }),
        client.invalidateQueries({ queryKey: ["composer-checkout"] }),
        client.invalidateQueries({ queryKey: ["composer-current"] }),
      ]);
    } catch (error) {
      const blocked = agentRunInProgress(error);
      if (blocked) {
        setAgentBlock({ plan: next, handling, count: blocked.count });
        return;
      }
      if (
        handling === "bring" &&
        error instanceof Error &&
        /conflict|overwritten|unmerged|would be lost/i.test(error.message)
      ) {
        setConflict(true);
        return;
      }
      throw error;
    }
  }
  async function prepare(project: Project, issue: Issue, clearOnly: boolean) {
    const projectId = project.id;
    if (issue.projectId !== projectId && issueCheckout(p.session))
      throw new LocalCommandError(
        "conflict",
        "Your project changed. Open the issue again.",
      );
    await saveOpenFiles(projectId);
    let status: z.output<typeof checkout>;
    try {
      status = checkout.parse(
        await localCommand("local.getStatus", {
          projectId,
          ...issueCheckout(p.session, project),
        }),
      );
    } catch (error) {
      if (
        !(error instanceof LocalCommandError && error.code === "not_connected")
      )
        throw error;
      if (!(await connectProjectFolder(project, "existing", false, connected)))
        return;
      status = checkout.parse(
        await localCommand("local.getStatus", {
          projectId,
          ...issueCheckout(p.session, project),
        }),
      );
    }
    const clear = !!issue.branch && issue.branch === status.branch;
    if (clearOnly && !clear)
      throw new LocalCommandError(
        "conflict",
        "Your current issue changed. Refresh and try again.",
      );
    const next: SwitchPlan = {
      issue,
      projectName: project.name,
      leaving: status.branch,
      checkout: issueCheckout(p.session, project, status),
      target: clear
        ? project.defaultBranch
        : (issue.branch ?? issueBranch(issue.identifier, issue.title)),
      clear,
      files: [],
    };
    setAgentBlock(undefined);
    setConflict(false);
    setFailure(undefined);
    if (!status.changes.length) {
      await perform(next);
      return;
    }
    // 03 BR-04: unfinished Agent runs stop the switch before the local-changes Dialog.
    const runs = await projectAgentRuns(projectId);
    if (runs) {
      setAgentBlock({ plan: next, count: runs });
      return;
    }
    await confirmChanges(next, status);
  }
  async function confirmChanges(
    next: SwitchPlan,
    status: z.output<typeof checkout>,
  ) {
    const projectId = next.issue.projectId;
    const files: SwitchPlan["files"] = [];
    setConflict(false);
    const leavingIssue = status.branch
      ? await p.command(issueCommands.forBranch, {
          projectId,
          branch: status.branch,
        })
      : null;
    setChoice(leavingIssue ? "leave" : "bring");
    for (const item of status.changes) {
      const { diff } = z.object({ diff: z.string() }).parse(
        await localCommand("local.getFileDiff", {
          ...next.checkout,
          projectId,
          path: item.path,
        }),
      );
      let additions = 0,
        deletions = 0,
        inHunk = false;
      for (const line of diff.split("\n")) {
        if (line.startsWith("@@ ")) inHunk = true;
        else if (inHunk && line.startsWith("+")) additions++;
        else if (inHunk && line.startsWith("-")) deletions++;
      }
      if (!inHunk && item.status === "added" && diff.startsWith("+")) {
        const lines = diff.split("\n");
        additions = lines.length - (lines.at(-1) === "+" ? 1 : 0);
      }
      files.push({ path: item.path, additions, deletions });
    }
    setPlan({ ...next, files });
  }
  const dialog = (
    <>
      {!frameNotices && <Toaster toastManager={ownNotices} />}
      {agentBlock && (
        <AgentSwitchAlertDialog
          open
          count={agentBlock.count}
          projectName={agentBlock.plan.projectName}
          stopping={action.isPending}
          onCancel={() => {
            setAgentBlock(undefined);
            setPlan(undefined);
          }}
          onConfirm={() => {
            if (action.isPending) return;
            const blocked = agentBlock;
            action.mutate(
              () =>
                stopAndRetryProjectSwitch(
                  blocked.plan.issue.projectId,
                  p.session,
                  () => setAgentBlock(undefined),
                  () => perform(blocked.plan, blocked.handling),
                ),
              {
                onError: (error) => {
                  if (githubConnectionCancelled(error)) return;
                  return plan
                    ? setFailure(failureReason(error) ?? "")
                    : notifySwitchFailed(
                        notices,
                        blocked.plan.clear
                          ? blocked.plan.target
                          : blocked.plan.issue.identifier,
                        error,
                      );
                },
              },
            );
          }}
        />
      )}
      {plan && !agentBlock && (
        <SwitchBranchDialog
          open
          target={plan.clear ? plan.target : plan.issue.identifier}
          targetBranch={plan.target}
          leavingBranch={plan.leaving || "Detached HEAD"}
          choice={choice}
          changedFiles={plan.files}
          switching={action.isPending}
          conflict={conflict}
          failure={failure}
          onChoiceChange={(c) => {
            setChoice(c);
            setConflict(false);
            setFailure(undefined);
          }}
          onSwitch={() => {
            setFailure(undefined);
            // Inside the open Dialog the failure stays next to the choice (LF-07).
            action.mutate(() => perform(plan, choice), {
              onError: (error) => {
                if (!githubConnectionCancelled(error))
                  setFailure(failureReason(error) ?? "");
              },
            });
          }}
          onOpenChange={(v) => {
            if (!v && !action.isPending) setPlan(undefined);
          }}
          onCancel={() => setPlan(undefined)}
        />
      )}
    </>
  );
  return {
    start: (project: Project, issue: Issue, clearOnly: boolean) =>
      action.mutate(() => prepare(project, issue, clearOnly), {
        // A failure before or without the Dialog is a toast (P-257, LF-07).
        onError: (error) =>
          notifySwitchFailed(
            notices,
            clearOnly ? project.defaultBranch : issue.identifier,
            error,
          ),
      }),
    pending: action.isPending,
    dialog,
  };
}
