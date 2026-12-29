import type { QueryClient } from "@tanstack/react-query";
import {
  type Issue,
  issueCommands,
  projectCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { z } from "zod";
import { callCommand } from "../../api.ts";
import type { useFrameToastManager } from "../../frame-toast";
import { hasProjectRuntime, localCommand } from "../local/client.ts";

type Notices = ReturnType<typeof useFrameToastManager>;
type Target = { pullId: string; branch: string; headSha: string };
type Identity = { workspaceId: string; memberId: string };
const attempts = new WeakMap<QueryClient, Map<string, Promise<void>>>();

// The response and several notifications can arrive in either order.
// Applying the data later doesn't merge the files a second time.
export function cleanupMergedBranch(
  client: QueryClient,
  notices: Notices,
  identity: Identity,
  issue: Pick<Issue, "projectId" | "identifier" | "threadId" | "branch">,
  pull: Target,
  signal?: AbortSignal,
) {
  if (
    !hasProjectRuntime() ||
    signal?.aborted ||
    issue.branch !== pull.branch ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(pull.headSha)
  )
    return;
  const key = JSON.stringify([
    identity.workspaceId,
    identity.memberId,
    issue.projectId,
    issue.threadId,
    pull.pullId,
    pull.headSha,
  ]);
  const seen = attempts.get(client) ?? new Map<string, Promise<void>>();
  const existing = seen.get(key);
  if (existing) return existing;
  attempts.set(client, seen);
  const task = runCleanup(client, notices, identity, issue, pull, signal).catch(
    () => {
      // A later observation can recover a failed fetch or a missing local link.
      seen.delete(key);
    },
  );
  seen.set(key, task);
  if (seen.size > 512) seen.delete(seen.keys().next().value ?? "");
  return task;
}

async function runCleanup(
  client: QueryClient,
  notices: Notices,
  identity: Identity,
  issue: Pick<Issue, "projectId" | "identifier">,
  pull: Target,
  signal?: AbortSignal,
) {
  const res = z
    .object({ outcome: z.string(), message: z.string().optional() })
    .parse(
      await localCommand(
        "local.cleanupMerged",
        {
          projectId: issue.projectId,
          branch: pull.branch,
          headSha: pull.headSha,
          issueKey: issue.identifier,
          expectedMemberId: identity.memberId,
          expectedWorkspaceId: identity.workspaceId,
        },
        signal,
      ),
    );
  if (signal?.aborted) return;
  if (res.message) notices?.add({ type: "info", title: res.message });
  await Promise.all([
    client.invalidateQueries({ queryKey: ["project-checkout"] }),
    client.invalidateQueries({ queryKey: ["composer-checkout"] }),
  ]);
}
const update = z.object({
  threadId: z.string().min(1),
  issueId: z.string().min(1).optional(),
});
const finished = z.object({
  pullId: z.string().min(1),
  issueId: z.string().min(1),
});

// SY-02, MG-09.4. These events are also sent for edits and rollbacks.
// Authenticate every read in the active workspace. Never use a payload as a Git target.
export async function observeMerge(
  client: QueryClient,
  notices: Notices,
  identity: Identity,
  event: { type: string; payload: unknown },
  signal: AbortSignal,
) {
  if (!hasProjectRuntime() || signal.aborted) return;
  const ref =
    event.type === "projects.pull.updated"
      ? update.safeParse(event.payload).data
      : event.type === "projects.pull.mergeFinished"
        ? finished.safeParse(event.payload).data
        : undefined;
  if (!ref) return;
  const pullId = "pullId" in ref ? ref.pullId : ref.threadId;
  const pull = await callCommand(pullCommands.get, { pullId }, signal);
  if (
    signal.aborted ||
    pull.threadId !== pullId ||
    (ref.issueId && pull.issueId !== ref.issueId) ||
    (pull.state !== "merged" && pull.state !== "files_merged") ||
    pull.number <= 0 ||
    pull.headBranch === pull.baseBranch
  )
    return;
  const [issue, project] = await Promise.all([
    callCommand(issueCommands.get, { threadId: pull.issueId }, signal),
    callCommand(projectCommands.get, { projectId: pull.projectId }, signal),
  ]);
  if (
    signal.aborted ||
    issue.threadId !== pull.issueId ||
    issue.projectId !== pull.projectId ||
    project.id !== pull.projectId ||
    project.archived ||
    !project.role ||
    project.access !== "granted"
  )
    return;
  await cleanupMergedBranch(
    client,
    notices,
    identity,
    issue,
    { pullId, branch: pull.headBranch, headSha: pull.headSha },
    signal,
  );
}
