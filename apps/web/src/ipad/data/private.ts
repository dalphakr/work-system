import { pullCommands } from "@work-system/protocol/projects";
import { z } from "zod";
import { CommandError, callCommand } from "../../api.ts";
import { checkDatabase, checkSession, issue } from "./access.ts";
import { conflict, deviceChangeDigest, type Transaction } from "./journal.ts";

function selection(
  draft:
    | z.output<typeof pullCommands.createPrivate.input>
    | z.output<typeof pullCommands.privateDraft.output>,
) {
  const { issueId, branch, paths, data_targets } = draft;
  return deviceChangeDigest({
    issueId,
    branch,
    paths,
    data_targets,
    draft: draft.draft,
  });
}

export async function privatePullOrigin(tx: Transaction, input: unknown) {
  const { threadId, issueId } = z
    .object({ threadId: z.uuid(), issueId: z.uuid() })
    .parse(input);
  const origin = tx.db.origins.find(
    (o) => o.threadId === threadId && o.issueId === issueId,
  );
  if (!origin) return { local: false };
  const current = await issue(tx, issueId);
  if (origin.confirmed) {
    await tx.unchanged();
    return { local: true };
  }
  // The server may have saved a private draft just before this app closed.
  // Only an author-readable draft with this device's exact selection can
  // complete the pending origin. Never create or publish during recovery.
  const draft = await callCommand(
    pullCommands.privateDraft,
    { threadId },
    tx.signal,
  ).catch((error: unknown) => {
    if (error instanceof CommandError && [403, 404].includes(error.status))
      return;
    throw error;
  });
  if (
    !draft ||
    draft.projectId !== current.projectId ||
    draft.issueId !== issueId ||
    selection(draft) !== origin.selection
  )
    return { local: false };
  origin.confirmed = true;
  await tx.save();
  return { local: true };
}
export async function createPrivatePull(tx: Transaction, input: unknown) {
  // Parse away local identity fields. A private draft stores target IDs only.
  const draft = pullCommands.createPrivate.input.parse(input);
  const { id: threadId, issueId } = draft;
  const fingerprint = deviceChangeDigest(draft);
  const prior = tx.db.origins.find((o) => o.threadId === threadId);
  if (prior && (prior.issueId !== issueId || prior.fingerprint !== fingerprint))
    throw conflict("This request ID already identifies a different draft.");
  const targets = new Set(draft.data_targets);
  const databases = new Set<string>();
  for (const { branch, change } of tx.db.rows) {
    if (branch === issueId && targets.delete(change.targetId))
      databases.add(change.rdbId);
  }
  if (!prior?.confirmed && (targets.size || !databases.size))
    throw conflict("Choose changes recorded on this iPad.");
  for (const rdb of databases) await checkDatabase(tx, rdb);
  const info = await issue(tx, issueId);
  if ((draft.paths.length || draft.branch) && info.branch !== draft.branch)
    throw conflict("The Issue branch changed.");
  await checkSession(tx);
  if (!prior) {
    tx.db.origins.push({
      threadId,
      issueId,
      fingerprint,
      selection: selection(draft),
      confirmed: false,
    });
    await tx.save();
  } else await tx.unchanged();
  const result = await callCommand(
    pullCommands.createPrivate,
    draft,
    tx.signal,
  );
  if (result.threadId !== threadId)
    throw conflict("The server acknowledged another draft.");
  const fresh = await tx.reopen();
  const origin = fresh.db.origins.find(
    (o) =>
      o.threadId === threadId &&
      o.issueId === issueId &&
      o.fingerprint === fingerprint,
  );
  if (!origin) throw conflict();
  if (!origin.confirmed) {
    origin.confirmed = true;
    await fresh.save();
  }
  return result;
}
