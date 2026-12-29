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
import { z } from "zod";
import { isIPad } from "../../ipad/platform";
import { LocalCommandError, localCommand } from "../local/client";

type AccountSession = {
  workspace: { id: string };
  member: { id: string };
};

/** Returns the unfinished run count when switching branches was blocked by active agents (04 7-5). */
export function agentRunInProgress(error: unknown): { count: number } | null {
  if (
    error instanceof LocalCommandError &&
    error.code === "agent_run_in_progress"
  )
    return { count: error.count ?? 1 };
  return null;
}

/** Unfinished local Agent runs in a project. 03 BR-04 checks them before the local-changes Dialog. */
export async function projectAgentRuns(projectId: string) {
  // No Local Agents execute on iPad. Cloud runs do not lock its checkout.
  if (isIPad()) return 0;
  const { count } = z
    .object({ count: z.number() })
    .parse(await localCommand("local.agent.unfinishedRuns", { projectId }));
  return count;
}

/** Exact Alert Dialog prompt for 04 7-5. */
export function agentSwitchPrompt(count: number, projectName: string) {
  return `${count} agents are working in ${projectName}. Stop them and switch?`;
}

/** Stops all unfinished local Agent runs (active and queued) in a project before retrying a switch (04 7-5). */
export async function stopProjectAgents(
  projectId: string,
  session: AccountSession,
) {
  await localCommand("local.agent.stopProject", {
    projectId,
    expectedMemberId: session.member.id,
    expectedWorkspaceId: session.workspace.id,
  });
}

/** Stops unfinished project runs, closes the alert, and retries the branch switch (04 7-5). */
export async function stopAndRetryProjectSwitch(
  projectId: string,
  session: AccountSession,
  clearBlock: () => void,
  retry: () => Promise<void>,
) {
  try {
    await stopProjectAgents(projectId, session);
  } finally {
    clearBlock();
  }
  await retry();
}

export function AgentSwitchAlertBody({
  count,
  projectName,
  stopping,
  onCancel,
  onConfirm,
}: {
  count: number;
  projectName: string;
  stopping: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>
          {agentSwitchPrompt(count, projectName)}
        </AlertDialogTitle>
        <AlertDialogDescription>
          Any files they changed will stay in your working tree so you can bring
          or leave them before switching.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={stopping} onClick={onCancel}>
          Cancel
        </AlertDialogCancel>
        <AlertDialogAction
          variant="destructive"
          disabled={stopping}
          onClick={onConfirm}
        >
          Stop and switch
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}

export function AgentSwitchAlertDialog({
  open,
  count,
  projectName,
  stopping,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  count: number;
  projectName: string;
  stopping: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !stopping) onCancel();
      }}
    >
      <AlertDialogContent>
        <AgentSwitchAlertBody
          count={count}
          projectName={projectName}
          stopping={stopping}
          onCancel={onCancel}
          onConfirm={onConfirm}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}
