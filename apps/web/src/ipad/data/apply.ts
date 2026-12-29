import { dataApply, getApplyReceipt } from "@work-system/protocol/data-apply";
import {
  deviceChangeScope,
  expandTargetSelection,
} from "@work-system/protocol/device-data";
import { z } from "zod";
import { requestCommand } from "../../api.ts";
import { LocalCommandError } from "../../features/local/client.ts";
import { checkDatabase, checkSession, conclusiveRefusal } from "./access.ts";
import { deviceChangeSnapshot } from "./changes.ts";
import {
  type Apply,
  clearAcceptedChanges,
  conflict,
  deviceChangeDigest,
  type Journal,
  sameValue,
  type Transaction,
} from "./journal.ts";

const retry = deviceChangeScope.extend({
  branch: z.literal("original"),
  requestId: z.uuidv7(),
});
const submission = z.union([
  retry.extend({
    baseHash: z.hash("sha256"),
    targetIds: z.array(z.uuidv7()).min(1).max(10000),
  }),
  retry,
]);
type Arguments = z.output<typeof submission>;
type Response = z.output<typeof dataApply.output>;

function prepare(db: Journal, args: Arguments): Apply {
  const { rdb, requestId } = args;
  const targetIds =
    "targetIds" in args ? [...new Set(args.targetIds)].sort() : undefined;
  const fingerprint =
    "baseHash" in args
      ? deviceChangeDigest({ rdb, baseHash: args.baseHash, targetIds })
      : undefined;
  const saved = db.applies.find((a) => a.requestId === requestId);
  if (saved?.rdb === rdb) {
    if (fingerprint && fingerprint !== saved.fingerprint)
      throw conflict(
        "This request ID already identifies a different selection.",
      );
    return saved;
  }
  if (saved || !fingerprint || !targetIds || !("baseHash" in args))
    throw new LocalCommandError("not_found", "Apply request not found.");
  const snapshot = deviceChangeSnapshot(db, args, true);
  if (snapshot.hash !== args.baseHash) throw conflict();
  const expanded = expandTargetSelection(snapshot.changes, targetIds);
  const changes = snapshot.changes.filter((c) => expanded.has(c.targetId));
  if (new Set(changes.map((c) => c.targetId)).size !== expanded.size)
    throw new LocalCommandError(
      "invalid_input",
      "Choose a target containing recorded changes.",
    );
  if (
    db.applies.some(
      (a) =>
        a.rdb === rdb &&
        a.state === "pending" &&
        a.targets.some((id) => expanded.has(id)),
    )
  )
    throw conflict("Retry the pending apply request for this selection first.");
  if (
    changes.some(
      (c) => c.op !== "insert" && "insertChangeId" in c && c.insertChangeId,
    )
  )
    throw conflict(
      "The original row for this edit could not be verified. Review the change before applying it.",
    );
  return {
    rdb,
    requestId,
    changes,
    targets: [...expanded].sort(),
    fingerprint,
    state: "pending",
    redelivered: false,
    conflicts: [],
  };
}

function verify(request: Apply, response: Response, memberId: string) {
  const sent = new Map(request.changes.map((c) => [c.id, c.version]));
  if (response.requestId !== request.requestId)
    throw conflict("The server returned a different apply request.");
  if (response.state === "conflicts") {
    if (response.conflicts.some((c) => !sent.has(c.id)))
      throw conflict(
        "The server returned conflicts for a different selection.",
      );
    return;
  }
  const { history, accepted } = response;
  if (
    history.rdbId !== request.rdb ||
    history.source !== "apply" ||
    history.actor.id !== memberId ||
    accepted.length !== sent.size ||
    new Set(accepted.map((c) => c.id)).size !== sent.size ||
    accepted.some((c) => sent.get(c.id) !== c.version)
  )
    throw conflict("The server did not acknowledge the submitted versions.");
}

function settle(db: Journal, request: Apply, response: Response) {
  if (response.state === "conflicts") {
    request.conflicts = response.conflicts.map((c) => c.id);
  } else {
    // A later edit to an in-flight insert was recorded as a separate delta.
    // Only its live acknowledged insert can supply the new server row witness.
    const ids = new Map(response.accepted.map((c) => [c.id, c]));
    const rows = db.rows.filter(
      (r) => r.branch === "original" && r.change.rdbId === request.rdb,
    );
    const originals = new Map(
      rows.flatMap(({ change }) => {
        const ack = ids.get(change.id);
        return change.op === "insert" &&
          ack?.version === change.version &&
          ack.originalRowId
          ? [[change.id, { change, originalRowId: ack.originalRowId }] as const]
          : [];
      }),
    );
    for (const row of rows) {
      const edit = row.change;
      if (
        (edit.op !== "update" && edit.op !== "delete") ||
        !edit.insertChangeId
      )
        continue;
      const original = originals.get(edit.insertChangeId);
      if (
        !original ||
        original.change.targetId !== edit.targetId ||
        original.change.relationOid !== edit.relationOid ||
        original.change.schemaName !== edit.schemaName ||
        original.change.tableName !== edit.tableName
      )
        continue;
      const { insertChangeId: _, ...fields } = edit;
      row.change = { ...fields, originalRowId: original.originalRowId };
    }
    clearAcceptedChanges(db, "original", request.changes);
  }
  request.state = response.state;
}

export async function apply(tx: Transaction, input: unknown, lookup: boolean) {
  const args = lookup ? retry.parse(input) : submission.parse(input);
  const request = prepare(tx.db, args);
  const { rdb, requestId } = request;
  const command = lookup ? getApplyReceipt : dataApply;
  const body = command.input.parse({
    rdb,
    requestId,
    dataChanges: request.changes,
  });
  const exists = tx.db.applies.includes(request);
  if (!lookup && request.state === "review_required")
    throw new LocalCommandError(
      "review_required",
      "Use an Issue branch to make this change.",
    );
  if (!lookup && request.state === "rejected")
    throw conflict("Review the changes before submitting a new request.");
  await checkDatabase(
    tx,
    rdb,
    !lookup && !exists,
    !exists ? "original" : undefined,
  );
  await checkSession(tx);
  if (!lookup && !exists) {
    tx.db.applies.push(request);
    await tx.save();
  } else if (!lookup && request.state === "pending" && !request.redelivered) {
    request.redelivered = true;
    await tx.save();
  } else await tx.unchanged();

  async function reopen() {
    const fresh = await tx.reopen();
    const saved = fresh.db.applies.find((a) => a.requestId === requestId);
    if (
      !saved ||
      saved.fingerprint !== request.fingerprint ||
      !sameValue(saved.changes, request.changes)
    )
      throw conflict();
    return { fresh, saved };
  }
  let result: unknown;
  try {
    result = await requestCommand(command.name, body, tx.signal);
  } catch (error) {
    if (
      !lookup &&
      request.state === "pending" &&
      conclusiveRefusal(error, request.redelivered)
    ) {
      const { fresh, saved } = await reopen();
      if (
        saved.state === "pending" &&
        conclusiveRefusal(error, saved.redelivered)
      ) {
        saved.state =
          error.code === "review_required" ? "review_required" : "rejected";
        await fresh.save();
      }
    }
    throw error;
  }
  const response = lookup
    ? getApplyReceipt.output.parse(result).receipt
    : dataApply.output.parse(result);
  const { fresh, saved } = await reopen();
  if (!response) return { receipt: null };
  verify(saved, response, tx.id.expectedMemberId);
  if (saved.state === "pending") {
    settle(fresh.db, saved, response);
    await fresh.save();
  } else if (saved.state !== response.state)
    throw conflict("The server returned a different apply result.");
  return lookup ? { receipt: response } : response;
}
