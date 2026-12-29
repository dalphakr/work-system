import {
  getApplyConflict,
  rowConflictDetail,
} from "@work-system/protocol/data-apply";
import { dataChange } from "@work-system/protocol/data-pulls";
import { deviceChangeScope } from "@work-system/protocol/device-data";
import { z } from "zod";

import { CommandError, refusedInput, requestCommand } from "../../api.ts";
import { checkDatabase, checkSession } from "./access.ts";
import { conflict, sameValue, type Transaction } from "./journal.ts";

const readInput = deviceChangeScope.extend({
  branch: z.literal("original"),
  requestId: z.uuidv7().optional(),
  changeId: z.uuid(),
  version: z.int().positive(),
});
const resolveInput = readInput.extend({
  choice: rowConflictDetail.shape.choices.element,
  stamp: getApplyConflict.output.shape.stamp,
});

const stale = () =>
  conflict(
    "This conflict is out of date. Reopen it to review the current values.",
  );
export async function inspectConflict(
  tx: Transaction,
  input: unknown,
  resolve: boolean,
) {
  const resolution = resolve ? resolveInput.parse(input) : undefined;
  const args = resolution ?? readInput.parse(input);
  const { db } = tx;
  const row = db.rows.find(
    (r) =>
      r.branch === "original" &&
      r.change.id === args.changeId &&
      r.change.rdbId === args.rdb,
  );
  if (!row || row.change.version !== args.version) throw stale();
  const c = row.change;
  const request = db.applies.findLast(
    (a) =>
      a.state === "conflicts" &&
      a.rdb === args.rdb &&
      a.conflicts.includes(c.id) &&
      a.changes.some((item) => item.id === c.id && item.version === c.version),
  );
  if (
    !request ||
    (args.requestId && args.requestId !== request.requestId) ||
    !sameValue(
      request.changes.find((item) => item.id === c.id),
      c,
    )
  )
    throw stale();
  await checkDatabase(tx, args.rdb);
  await checkSession(tx);
  const original = getApplyConflict.input.parse({
    rdb: args.rdb,
    requestId: request.requestId,
    dataChanges: request.changes,
    changeId: c.id,
  });
  const send = (body: unknown) =>
    requestCommand(getApplyConflict.name, body, tx.signal);
  const view = getApplyConflict.output.parse(
    await send({ ...original, includeKeyConflict: true }).catch(
      async (error: unknown) => {
        if (
          !(
            error instanceof CommandError &&
            error.status === 400 &&
            error.code === "invalid_input" &&
            refusedInput(error) === 'Unrecognized key: "includeKeyConflict"'
          )
        )
          throw error;
        await tx.unchanged();
        return send(original);
      },
    ),
  );
  if (view.id !== c.id || view.version !== c.version) throw stale();
  if (!resolution) {
    await tx.unchanged();
    return { ...view, requestId: original.requestId };
  }
  if (
    view.stamp !== resolution.stamp ||
    !view.choices.includes(resolution.choice)
  )
    throw stale();
  if (
    db.applies.some(
      (a) =>
        a.state === "pending" &&
        a.rdb === args.rdb &&
        a.targets.includes(c.targetId),
    )
  )
    throw conflict("Recover the pending apply request first.");
  if (resolution.choice === "keep_original") {
    db.rows = db.rows.filter((r) => r !== row);
    await tx.save();
    return { id: c.id, version: c.version, removed: true };
  }
  if (
    !(
      (c.op === "update" && view.kind === "update_update") ||
      (c.op === "delete" && view.kind === "delete_update")
    ) ||
    !c.originalRowId ||
    !view.columns.length
  )
    throw stale();
  const before = { ...c.before };
  for (const col of view.columns) {
    if (
      !Object.hasOwn(before, col.name) ||
      !sameValue(col.recorded, c.before[col.name]) ||
      col.current.type !== col.recorded.type
    )
      throw stale();
    before[col.name] = col.current;
  }
  // The member accepting this new before image records a new revision.
  const updated = dataChange.parse({
    ...c,
    before,
    version: c.version + 1,
    recordedAt: new Date().toISOString(),
    recordedBy: args.expectedMemberId,
    recordedAgent: null,
  });

  row.change = updated;
  await tx.save();
  return { id: c.id, version: updated.version, removed: false };
}
