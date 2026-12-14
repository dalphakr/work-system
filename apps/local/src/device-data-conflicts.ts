import type { DatabaseSync } from "node:sqlite";
import {
  getApplyConflict,
  rowConflictDetail,
} from "@work-system/protocol/data-apply";
import { dataChange } from "@work-system/protocol/data-pulls";
import { deviceChangeScope } from "@work-system/protocol/device-data";
import { z } from "zod";
import { deviceChangeDigest } from "./device-data-changes.ts";
import { LocalError, refusedInput } from "./http.ts";
import type { PrivateStore } from "./private-store.ts";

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
type Input = z.output<typeof readInput>;
const stale = () =>
  new LocalError(
    "conflict",
    "This conflict is out of date. Reopen it to review the current values.",
    409,
  );
function currentChange(db: DatabaseSync, args: Input) {
  const row = db
    .prepare(
      "SELECT data FROM working_data_changes WHERE id=? AND rdb_id=? AND branch='original'",
    )
    .get(args.changeId, args.rdb);
  if (typeof row?.data !== "string") throw stale();
  const c = dataChange.parse(JSON.parse(row.data));
  if (
    c.id !== args.changeId ||
    c.rdbId !== args.rdb ||
    c.version !== args.version ||
    c.recordedBy !== args.expectedMemberId
  )
    throw stale();
  return c;
}
function receipt(db: DatabaseSync, args: Input) {
  // Older UI markers stored only the change ID/version. Only use a single
  // unambiguous candidate; the server verifies that it actually conflicted.
  const marked = db
    .prepare(
      "SELECT request_id FROM data_original_conflicts WHERE change_id=? AND version=?",
    )
    .get(args.changeId, args.version);
  const requestId = args.requestId ?? marked?.request_id;
  const rows = requestId
    ? db
        .prepare(
          "SELECT request_id,payload FROM data_apply_requests WHERE request_id=? AND rdb_id=? AND state='conflicts'",
        )
        .all(requestId, args.rdb)
    : db
        .prepare(`SELECT request_id,payload FROM data_apply_requests
      WHERE rdb_id=? AND state='conflicts' AND EXISTS (SELECT 1 FROM json_each(payload)
      WHERE json_extract(value,'$.id')=? AND json_extract(value,'$.version')=?) LIMIT 2`)
        .all(args.rdb, args.changeId, args.version);
  if (rows.length !== 1 || typeof rows[0]?.payload !== "string") throw stale();
  return getApplyConflict.input.parse({
    rdb: args.rdb,
    changeId: args.changeId,
    requestId: rows[0].request_id,
    dataChanges: JSON.parse(rows[0].payload),
  });
}
export async function deviceApplyConflict(
  operation: "local.data.getApplyConflict" | "local.data.resolveApplyConflict",
  store: PrivateStore,
  memberId: string,
  workspaceId: string | undefined,
  input: unknown,
  send: (name: string, body: unknown) => Promise<unknown>,
  stillBound: () => boolean,
) {
  const resolution =
    operation === "local.data.resolveApplyConflict"
      ? resolveInput.parse(input)
      : undefined;
  const args = resolution ?? readInput.parse(input);
  if (
    args.expectedMemberId !== memberId ||
    args.expectedWorkspaceId !== workspaceId
  )
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  const { db } = store;
  const current = currentChange(db, args);
  const original = receipt(db, args);
  const submitted = original.dataChanges.find((c) => c.id === args.changeId);
  if (
    !submitted ||
    deviceChangeDigest(submitted) !== deviceChangeDigest(current)
  )
    throw stale();
  const view = getApplyConflict.output.parse(
    await send(getApplyConflict.name, {
      ...original,
      includeKeyConflict: true,
    }).catch((error: unknown) => {
      // #1614 rejects this one new key before entering the read command.
      if (
        !(
          error instanceof LocalError &&
          error.status === 400 &&
          error.code === "invalid_input" &&
          refusedInput(error) === 'Unrecognized key: "includeKeyConflict"'
        )
      )
        throw error;
      if (!stillBound())
        throw new LocalError(
          "wrong_account",
          "The desktop registration changed.",
          403,
        );
      return send(getApplyConflict.name, original);
    }),
  );
  if (!stillBound())
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  return store.transaction(() => {
    const c = currentChange(db, args);
    if (
      deviceChangeDigest(c) !== deviceChangeDigest(submitted) ||
      view.id !== c.id ||
      view.version !== c.version
    )
      throw stale();
    if (!resolution) return { ...view, requestId: original.requestId };
    if (
      view.stamp !== resolution.stamp ||
      !view.choices.includes(resolution.choice)
    )
      throw stale();
    const pending = db
      .prepare(`SELECT 1 FROM data_apply_requests, json_each(targets)
      WHERE rdb_id=? AND state IS NULL AND value=? LIMIT 1`)
      .get(args.rdb, c.targetId);
    if (pending)
      throw new LocalError(
        "conflict",
        "Recover the pending apply request first.",
        409,
      );
    if (resolution.choice === "keep_original") {
      db.prepare(
        "DELETE FROM working_data_changes WHERE id=? AND branch='original' AND rdb_id=?",
      ).run(c.id, args.rdb);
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
        deviceChangeDigest(col.recorded) !==
          deviceChangeDigest(c.before[col.name]) ||
        col.current.type !== col.recorded.type
      )
        throw stale();
      before[col.name] = col.current;
    }
    // The member accepting this new before image records a new revision.
    // A prior run's signature binds its exact bytes and cannot authorize it.
    const updated = dataChange.parse({
      ...c,
      before,
      version: c.version + 1,
      recordedAt: new Date().toISOString(),
      recordedBy: memberId,
      recordedAgent: null,
    });
    db.prepare(
      "UPDATE working_data_changes SET data=? WHERE id=? AND branch='original' AND rdb_id=?",
    ).run(JSON.stringify(updated), c.id, args.rdb);
    db.prepare("DELETE FROM data_recording_proofs WHERE change_id=?").run(c.id);
    db.prepare("DELETE FROM data_original_conflicts WHERE change_id=?").run(
      c.id,
    );
    return { id: c.id, version: updated.version, removed: false };
  });
}
