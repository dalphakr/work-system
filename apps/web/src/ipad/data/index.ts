import { z } from "zod";
import { CommandError } from "../../api.ts";
import { LocalCommandError } from "../../features/local/client.ts";
import { listBranches, listIdentity } from "./access.ts";
import { apply } from "./apply.ts";
import { discard, readChanges, record } from "./changes.ts";
import { inspectConflict } from "./conflicts.ts";
import { identity, JournalRevisionChanged, openJournal } from "./journal.ts";
import { move } from "./move.ts";
import { createPrivatePull, privatePullOrigin } from "./private.ts";
import { upload } from "./upload.ts";

async function execute(name: string, input: unknown, signal?: AbortSignal) {
  const id =
    name === "local.data.listBranches"
      ? await listIdentity(input, signal)
      : identity.parse(input);
  const tx = await openJournal(id, signal);
  switch (name) {
    case "local.data.listBranches":
    case "local.data.getChanges": {
      // A cell save can finish while a pane checks access. Refresh only these
      // read-only views once, with the original identity and fresh permissions.
      const read = (snapshot: typeof tx) =>
        name === "local.data.listBranches"
          ? listBranches(snapshot)
          : readChanges(snapshot, input);
      try {
        return await read(tx);
      } catch (error) {
        if (!(error instanceof JournalRevisionChanged)) throw error;
        return read(await tx.reopen());
      }
    }
    case "local.data.record":
      return record(tx, input);
    case "local.data.discard":
      return discard(tx, input);
    case "local.data.move":
      return move(tx, input);
    case "local.data.apply":
      return apply(tx, input, false);
    case "local.data.getApplyReceipt":
      return apply(tx, input, true);
    case "local.data.getApplyConflict":
      return inspectConflict(tx, input, false);
    case "local.data.resolveApplyConflict":
      return inspectConflict(tx, input, true);
    case "local.data.createPrivatePull":
      return createPrivatePull(tx, input);
    case "local.data.privatePullOrigin":
      return privatePullOrigin(tx, input);
    case "local.data.upload":
      return upload(tx, input);
    default:
      throw new LocalCommandError(
        "not_found",
        "This device has no such data operation.",
      );
  }
}

export async function tabletData(
  name: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  try {
    const result = await execute(name, structuredClone(input), signal);
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof LocalCommandError) throw error;
    if (error instanceof CommandError)
      throw new LocalCommandError(
        error.code,
        error.message,
        undefined,
        undefined,
        error.inputIssues,
      );
    if (error instanceof z.ZodError)
      throw new LocalCommandError(
        "invalid_input",
        "Check the selected changes and try again.",
      );
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new LocalCommandError(
      "runtime_unavailable",
      "Couldn't confirm the changes on this iPad. Try again.",
    );
  }
}
