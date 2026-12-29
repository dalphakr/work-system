import { accountCommands } from "@work-system/protocol/account";
import { issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { z } from "zod";
import { CommandError, callCommand, requestCommand } from "../../api.ts";
import { LocalCommandError } from "../../features/local/client.ts";
import { listVisibleDatabases } from "../../features/structured-data/database-list.ts";
import { retainedThread } from "../../features/structured-data/issue-address.ts";
import {
  type Identity,
  identity,
  type Transaction,
  wrongAccount,
} from "./journal.ts";

const current = z.object({
  workspace: z.object({ id: z.string().min(1) }),
  member: z.object({ id: z.string().min(1), active: z.literal(true) }),
});
export async function session(signal?: AbortSignal): Promise<Identity> {
  const { workspace, member } = current.parse(
    await requestCommand(accountCommands.getSession.name, {}, signal),
  );
  return { expectedWorkspaceId: workspace.id, expectedMemberId: member.id };
}

// Commands without expected identity fields still run with the server's
// current session. Check it again before posting journal content.
export async function checkSession(tx: Transaction) {
  const bound = await session(tx.signal);
  if (
    bound.expectedWorkspaceId !== tx.id.expectedWorkspaceId ||
    bound.expectedMemberId !== tx.id.expectedMemberId
  )
    throw wrongAccount();
  tx.signal?.throwIfAborted();
}
export async function listIdentity(input: unknown, signal?: AbortSignal) {
  const expected = identity.partial().parse(input ?? {});
  if (expected.expectedMemberId && expected.expectedWorkspaceId)
    return identity.parse(expected);
  const id = await session(signal);
  if (
    (expected.expectedMemberId &&
      expected.expectedMemberId !== id.expectedMemberId) ||
    (expected.expectedWorkspaceId &&
      expected.expectedWorkspaceId !== id.expectedWorkspaceId)
  )
    throw wrongAccount();
  return id;
}
const denied = () =>
  new LocalCommandError(
    "forbidden",
    "You no longer have access to these changes.",
  );
export async function checkDatabase(
  tx: Transaction,
  rdb: string,
  write = false,
  branch?: string,
) {
  const db = await callCommand(rdbCommands.get, { rdbId: rdb }, tx.signal);
  if (
    db.id !== rdb ||
    !db.my_role ||
    db.status !== "available" ||
    (write && !db.can_write)
  )
    throw denied();
  if (write && branch === "original" && db.require_review)
    throw new LocalCommandError(
      "review_required",
      "Use an Issue branch to make this change.",
    );
}
export async function issue(tx: Transaction, branch: string) {
  const info = await callCommand(
    issueCommands.get,
    { threadId: branch },
    tx.signal,
  );
  if (info.threadId !== branch) throw denied();
  return info;
}
export async function checkSource(tx: Transaction, branch: string) {
  if (branch === "original") return;
  try {
    await issue(tx, branch);
  } catch (error) {
    // Removing the Issue designation keeps the thread's edits available
    // for discard or transfer, never for publication as an active Issue.
    if (!(error instanceof CommandError && error.status === 404)) throw error;
    if (
      !(await retainedThread(
        callCommand,
        branch,
        tx.signal ?? new AbortController().signal,
      ))
    )
      throw denied();
  }
}
export async function listBranches(tx: Transaction) {
  const groups = new Map<
    string,
    { rdbId: string; branch: string; changeCount: number; oldestAt: string }
  >();
  for (const { branch, change } of tx.db.rows) {
    const { rdbId, recordedAt } = change;
    const key = JSON.stringify([rdbId, branch]);
    const entry = groups.get(key) ?? {
      rdbId,
      branch,
      changeCount: 0,
      oldestAt: recordedAt,
    };
    entry.changeCount++;
    if (recordedAt < entry.oldestAt) entry.oldestAt = recordedAt;
    groups.set(key, entry);
  }
  if (!groups.size) return { branches: [] };
  const { rdbs } = await listVisibleDatabases((input) =>
    callCommand(rdbCommands.list, input, tx.signal),
  );
  const visible = new Set(
    rdbs.filter((r) => r.my_role && r.status === "available").map((r) => r.id),
  );
  const readable = new Map<string, boolean>();
  const branches = [];
  for (const entry of groups.values()) {
    if (!visible.has(entry.rdbId)) continue;
    if (!readable.has(entry.branch)) {
      try {
        await checkSource(tx, entry.branch);
        readable.set(entry.branch, true);
      } catch (error) {
        if (
          !(
            error instanceof CommandError && [403, 404].includes(error.status)
          ) &&
          !(error instanceof LocalCommandError && error.code === "forbidden")
        )
          throw error;
        readable.set(entry.branch, false);
      }
    }
    if (readable.get(entry.branch)) branches.push(entry);
  }
  await tx.unchanged();
  return {
    branches: branches.sort(
      (a, b) =>
        a.rdbId.localeCompare(b.rdbId) || a.branch.localeCompare(b.branch),
    ),
  };
}

export function conclusiveRefusal(
  error: unknown,
  redelivered: boolean,
): error is CommandError {
  return (
    error instanceof CommandError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![408, 429, 499].includes(error.status) &&
    error.code !== "http_error" &&
    (!redelivered || error.code === "invalid_input")
  );
}
