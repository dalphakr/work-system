import { accountCommands } from "@work-system/protocol/account";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import { SignOutDialogContent } from "@work-system/ui/patterns/account/account-menu";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { callCommand } from "../../api";
import type { Session } from "../../feature";
import { hasLocalRuntime, localCommand } from "./client";

const count = z.object({ count: z.number().int().nonnegative() });

/**
 * Opens an Alert Dialog outside the tab frames and resolves with the answer.
 * Escape and Cancel answer false.
 */
function askOnce(content: (answer: (yes: boolean) => void) => ReactNode) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  return new Promise<boolean>((resolve) => {
    let answered = false;
    function answer(yes: boolean) {
      if (answered) return;
      answered = true;
      queueMicrotask(() => {
        root.unmount();
        element.remove();
        resolve(yes);
      });
    }
    root.render(
      <AlertDialog open onOpenChange={(open) => !open && answer(false)}>
        {content(answer)}
      </AlertDialog>,
    );
  });
}

/**
 * Asks before quitting while this device runs agents, then stops them so
 * queued prompts are canceled with the running ones (04 3-11). Without a
 * local runtime, or when it can't answer, quitting goes ahead as before.
 */
export async function confirmQuitWithRunningAgents() {
  if (!hasLocalRuntime()) return true;
  const running = await localCommand("local.agent.unfinishedRuns", {})
    .then((value) => count.parse(value).count)
    .catch(() => 0);
  if (running === 0) return true;
  const quit = await askOnce((answer) => (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>
          {running === 1
            ? "Quit and stop 1 running agent?"
            : `Quit and stop ${running} running agents?`}
        </AlertDialogTitle>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <Button variant="destructive" onClick={() => answer(true)}>
          Quit
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  ));
  if (quit)
    // Shutting down the runtime interrupts the runs either way.
    await localCommand("local.agent.stopAll", {}).catch((error: unknown) =>
      console.error(error),
    );
  return quit;
}

/**
 * Asks before signing out while agent threads on this device aren't synced
 * yet. They stay on this device and sync after the next sign-in (04 13-9).
 */
export async function confirmSignOutWithUnsyncedAgents() {
  if (!hasLocalRuntime()) return true;
  const unsynced = await localCommand("local.agent.unsyncedThreads", {})
    .then((value) => count.parse(value).count)
    .catch(() => 0);
  if (unsynced === 0) return true;
  return askOnce((answer) => (
    <SignOutDialogContent
      unsyncedAgentThreads={unsynced}
      onSignOut={() => answer(true)}
    />
  ));
}

export async function signOutOfWorkspace(
  session: Session,
  onSignOut: () => void,
  command = callCommand,
) {
  if (!(await confirmSignOutWithUnsyncedAgents())) return;
  const scope = {
    expectedWorkspaceId: session.workspace.id,
    expectedMemberId: session.member.id,
  };
  const local = hasLocalRuntime();
  try {
    // A successful auth.signOut closes the gateway's sidecar and its cookie.
    // Finish local writes and erase this member's files while still bound.
    if (local)
      await localCommand("local.agent.cacheClear", {
        ...scope,
        redownload: false,
      });
    await command(accountCommands.signOut, {});
  } catch (error) {
    if (local)
      await localCommand(
        "local.agent.resumeCacheAfterFailedSignOut",
        scope,
      ).catch(() => {});
    throw error;
  }
  onSignOut();
}
