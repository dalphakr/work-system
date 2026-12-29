import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Issue,
  issueBranch,
  issueCommands,
  projectCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import type { ComposerCurrentIssue } from "@work-system/ui/patterns/composer/composer-context";
import { CurrentIssueMenuContent } from "@work-system/ui/patterns/project/current-issue-menu";
import {
  SwitchBranchDialog,
  type SwitchChangesChoice,
} from "@work-system/ui/patterns/project/switch-branch-dialog";
import { useState } from "react";
import { z } from "zod";
import { failureReason } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform";
import {
  connectProjectFolder,
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
} from "../local/client";
import {
  AgentSwitchAlertDialog,
  agentRunInProgress,
  projectAgentRuns,
  stopAndRetryProjectSwitch,
} from "../projects/agent-switch-alert";
import { saveBeforeBranchSwitch } from "../projects/branch-save";
import { useData } from "../projects/data";
import {
  githubConnectionCancelled,
  useGitHubConnected,
} from "../projects/github-gate";
import {
  checkIssueAccount,
  type IssueCheckout,
  issueCheckout,
} from "../projects/issue-checkout";
import { issuePullStage } from "../projects/issue-pull-stage";
import {
  notifySwitched,
  notifySwitchFailed,
  switched,
} from "../projects/switch-branch";

const checkout = z.object({
  branch: z.string(),
  headSha: z.string().nullable().optional(),
  changes: z.array(z.object({ path: z.string(), status: z.string() })),
});
type Plan = {
  clear: boolean;
  issue: Issue;
  projectName: string;
  leaving: string;
  checkout: IssueCheckout;
  target: string;
  files: { path: string; additions: number; deletions: number }[];
};

export function useComposerIssue(
  p: ScreenProps,
  projectId: string | null,
  parentId?: string,
) {
  const cache = useQueryClient(),
    desktop = hasProjectRuntime(),
    connected = useGitHubConnected(),
    notices = useFrameToastManager();
  const account = [p.session.workspace.id, p.session.member.id];
  const project = useData(
    p,
    projectCommands.get,
    { projectId: projectId ?? "" },
    !!projectId,
  );
  const status = useQuery({
    queryKey: ["composer-checkout", ...account, projectId],
    queryFn: () =>
      localCommand("local.getStatus", {
        projectId,
        ...issueCheckout(p.session, project.data),
      }).then((s) => checkout.parse(s)),
    enabled: desktop && !!projectId,
    retry: false,
    refetchInterval: desktop && projectId ? 5000 : false,
  });
  const issue = useData(
    p,
    issueCommands.get,
    { threadId: parentId ?? "" },
    !!projectId && !!parentId,
  );
  const current = useQuery({
    queryKey: ["composer-current", ...account, projectId, status.data?.branch],
    queryFn: ({ signal }) =>
      projectId && status.data
        ? p.command(
            issueCommands.forBranch,
            { projectId, branch: status.data.branch },
            signal,
          )
        : null,
    enabled:
      !!projectId &&
      !!status.data &&
      status.data.branch !== project.data?.defaultBranch,
  });
  const pr = useQuery({
    queryKey: ["composer-current-pr", ...account, current.data?.threadId],
    queryFn: () =>
      p.command(pullCommands.list, { issueId: current.data?.threadId ?? "" }),
    enabled: !!current.data,
  });
  const [plan, setPlan] = useState<Plan | null>(null),
    [agentBlock, setAgentBlock] = useState<{
      plan: Plan;
      handling?: SwitchChangesChoice;
      count: number;
    } | null>(null),
    [choice, setChoice] = useState<SwitchChangesChoice>("bring"),
    [conflict, setConflict] = useState(false),
    [failure, setFailure] = useState<string>();
  async function refresh() {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["project-checkout"] }),
      cache.invalidateQueries({
        queryKey: ["projects", ...account, "home-folder", projectId],
      }),
      cache.invalidateQueries({
        queryKey: ["composer-checkout", ...account, projectId],
      }),
      cache.invalidateQueries({
        queryKey: ["composer-current", ...account, projectId],
      }),
    ]);
  }
  function saveEditors(id: string) {
    return saveBeforeBranchSwitch({
      workspaceId: p.session.workspace.id,
      memberId: p.session.member.id,
      projectId: id,
    });
  }
  async function confirmChanges(
    next: Plan,
    changes: z.infer<typeof checkout>["changes"],
  ) {
    const files: Plan["files"] = [];
    for (const file of changes) {
      const { diff } = z.object({ diff: z.string() }).parse(
        await localCommand("local.getFileDiff", {
          ...next.checkout,
          projectId,
          path: file.path,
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
      if (file.status === "added" && !inHunk && diff.startsWith("+"))
        additions = diff
          .split("\n")
          .filter((line) => line !== "+" && line.startsWith("+")).length;
      files.push({ path: file.path, additions, deletions });
    }
    setChoice(current.data ? "leave" : "bring");
    setConflict(false);
    setPlan({ ...next, files });
  }
  async function execute(next: Plan, handling?: SwitchChangesChoice) {
    checkIssueAccount(p.session, next.checkout);
    if (next.issue.projectId !== projectId)
      throw new LocalCommandError(
        "conflict",
        "Your project changed. Open the menu again.",
      );
    async function checkBranch() {
      const snap = checkout.parse(
        await localCommand("local.getStatus", { projectId, ...next.checkout }),
      );
      if (snap.branch !== next.leaving)
        throw new LocalCommandError(
          "conflict",
          "Your branch changed. Open the menu again.",
        );
      return snap;
    }
    if (handling) {
      await saveEditors(projectId);
      await checkBranch();
    }
    const assigned = next.clear
      ? null
      : await p.command(issueCommands.branch, {
          threadId: next.issue.threadId,
        });
    if (!next.clear && !assigned?.branch)
      throw new LocalCommandError("conflict", "No issue branch was assigned.");
    // Files can change while the confirmation is open or the server assigns a branch.
    await saveEditors(projectId);
    const snap = await checkBranch();
    const reviewed = new Set(next.files.map((file) => file.path));
    if (snap.changes.some((file) => !reviewed.has(file.path))) {
      await confirmChanges(next, snap.changes);
      return;
    }
    let result: z.infer<typeof switched>;
    try {
      result = switched.parse(
        await connected(() =>
          localCommand(
            next.clear ? "local.clearCurrentIssue" : "local.setCurrentIssue",
            {
              projectId,
              ...next.checkout,
              issueKey: next.issue.identifier,
              branch: assigned?.branch ?? undefined,
              changes: handling,
            },
          ),
        ),
      );
    } catch (e) {
      const blocked = agentRunInProgress(e);
      if (blocked) {
        setAgentBlock({ plan: next, handling, count: blocked.count });
        return;
      }
      if (
        handling === "bring" &&
        e instanceof Error &&
        /conflict|overwritten|unmerged|would be lost/i.test(e.message)
      )
        setConflict(true);
      throw e;
    }
    setPlan(null);
    setConflict(false);
    notifySwitched(notices, {
      target: next.clear ? next.target : next.issue.identifier,
      branch: next.target,
      clear: next.clear,
      result,
    });
    await refresh();
  }
  const select = useMutation({
    ...(isIPad() && { networkMode: "always" as const }),
    mutationFn: async ({
      item,
      clear,
      confirm,
      stopAgents,
    }: {
      item: Issue;
      clear: boolean;
      confirm?: boolean;
      stopAgents?: boolean;
    }) => {
      if (stopAgents && agentBlock) {
        const blocked = agentBlock;
        await stopAndRetryProjectSwitch(
          blocked.plan.issue.projectId,
          p.session,
          () => setAgentBlock(null),
          () => execute(blocked.plan, blocked.handling),
        );
        return;
      }
      if (confirm && plan) {
        await execute(plan, choice);
        return;
      }
      if (!projectId || !project.data?.role || project.data.archived)
        throw new LocalCommandError(
          "forbidden",
          "Join this active project first.",
        );
      setAgentBlock(null);
      setFailure(undefined);
      await saveEditors(projectId);
      const snap = checkout.parse(
        await localCommand("local.getStatus", {
          projectId,
          ...issueCheckout(p.session, project.data),
        }),
      );
      if (
        isIPad() &&
        (item.projectId !== projectId || (clear && item.branch !== snap.branch))
      )
        throw new LocalCommandError(
          "conflict",
          "Your current issue changed. Open the menu again.",
        );
      const next: Plan = {
        checkout: issueCheckout(p.session, project.data, snap),
        issue: item,
        projectName: project.data.name,
        clear,
        leaving: snap.branch,
        target: clear
          ? project.data.defaultBranch
          : (item.branch ?? issueBranch(item.identifier, item.title)),
        files: [],
      };
      if (snap.changes.length) {
        // 03 BR-04: unfinished Agent runs stop the switch before the local-changes Dialog.
        const runs = await projectAgentRuns(projectId);
        if (runs) {
          setAgentBlock({ plan: next, count: runs });
          return;
        }
        await confirmChanges(next, snap.changes);
        return;
      }
      await execute(next);
    },
    // Inside the open Dialog the failure stays next to the choice, otherwise
    // it is a toast (P-257, LF-07).
    onError: (error, { item, clear }) => {
      if (githubConnectionCancelled(error)) return;
      if (plan) setFailure(failureReason(error) ?? "");
      else
        notifySwitchFailed(
          notices,
          clear
            ? (project.data?.defaultBranch ?? "the default branch")
            : item.identifier,
          error,
        );
    },
  });
  const connect = useMutation({
    mutationFn: async () => {
      if (
        project.data &&
        (await connectProjectFolder(project.data, "existing", false, connected))
      )
        await refresh();
    },
  });
  const linked = !(
    status.error instanceof LocalCommandError &&
    status.error.code === "not_connected"
  );
  const currentIssue: ComposerCurrentIssue | undefined = !projectId
    ? undefined
    : !desktop
      ? { runtimeDisconnected: true }
      : !linked
        ? { onClick: () => connect.mutate() }
        : {
            id: current.data?.identifier,
            branch: current.data?.identifier
              ? undefined
              : status.data?.branch?.trim() || undefined,
            prStage:
              issuePullStage(pr.data?.pulls, current.data?.status) === "open"
                ? "open"
                : "draft",
            menu: (
              <CurrentIssueMenuContent
                threadIssueId={
                  project.data?.role &&
                  !project.data.archived &&
                  issue.data?.status !== "completed" &&
                  issue.data?.status !== "closed"
                    ? issue.data?.identifier
                    : undefined
                }
                currentIssueId={current.data?.identifier}
                onSetCurrentIssue={() => {
                  if (issue.data)
                    select.mutate({ item: issue.data, clear: false });
                }}
                onOpenCurrentIssue={() => {
                  if (current.data)
                    p.navigate({
                      kind: "issue",
                      id: current.data.threadId,
                      title: current.data.identifier,
                    });
                }}
                onClearCurrentIssue={() => {
                  if (current.data)
                    select.mutate({ item: current.data, clear: true });
                }}
              />
            ),
          };
  const branchMismatch =
    issue.data &&
    linked &&
    desktop &&
    current.data?.threadId !== issue.data.threadId &&
    project.data?.role &&
    !project.data.archived &&
    issue.data.status !== "completed" &&
    issue.data.status !== "closed"
      ? {
          ancestorIssueId: issue.data.identifier,
          currentIssueId: current.data?.identifier,
          branch:
            status.data?.branch ?? project.data.defaultBranch ?? undefined,
          onSwitch: () => {
            if (issue.data) select.mutate({ item: issue.data, clear: false });
          },
        }
      : undefined;
  return {
    currentIssue,
    issue: issue.data,
    projectName: project.data?.name,
    localFolderMissing: !!projectId && desktop && !linked,
    onLinkFolder: () => connect.mutate(),
    branchMismatch,
    dialog: agentBlock ? (
      <AgentSwitchAlertDialog
        open
        count={agentBlock.count}
        projectName={agentBlock.plan.projectName}
        stopping={select.isPending}
        onCancel={() => {
          setAgentBlock(null);
          setPlan(null);
        }}
        onConfirm={() => {
          if (select.isPending) return;
          select.mutate({
            item: agentBlock.plan.issue,
            clear: agentBlock.plan.clear,
            stopAgents: true,
          });
        }}
      />
    ) : plan ? (
      <SwitchBranchDialog
        open
        leavingBranch={plan.leaving || "Detached HEAD"}
        target={plan.clear ? plan.target : plan.issue.identifier}
        targetBranch={plan.target}
        choice={choice}
        changedFiles={plan.files}
        conflict={conflict}
        failure={failure}
        switching={select.isPending}
        onChoiceChange={(v) => {
          setChoice(v);
          setConflict(false);
          setFailure(undefined);
        }}
        onCancel={() => setPlan(null)}
        onOpenChange={(open) => {
          if (!open && !select.isPending) setPlan(null);
        }}
        onSwitch={() => {
          setFailure(undefined);
          select.mutate({ item: plan.issue, clear: plan.clear, confirm: true });
        }}
      />
    ) : null,
    error: connect.error,
  };
}
