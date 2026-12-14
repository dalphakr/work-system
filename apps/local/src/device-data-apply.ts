import { isDeepStrictEqual } from "node:util";
import { dataApply, getApplyReceipt } from "@work-system/protocol/data-apply";
import { dataChange } from "@work-system/protocol/data-pulls";
import { deviceChangeScope } from "@work-system/protocol/device-data";
import { z } from "zod";
import {
  clearAcceptedChanges,
  deviceChangeDigest,
  deviceChangeSnapshot,
  expandDeviceSelection,
  recordingProofsForChanges,
} from "./device-data-changes.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore } from "./private-store.ts";

const proofsSchema = dataApply.input.shape.recordingProofs.unwrap();
const retry = deviceChangeScope.extend({
  branch: z.literal("original"),
  requestId: z.uuidv7(),
});
const inputSchema = z.union([
  retry.extend({
    baseHash: z.hash("sha256"),
    targetIds: z.array(z.uuidv7()).min(1).max(10000),
  }),
  retry,
]);
const runApplyInput = dataApply.input.omit({ recordingProofs: true });
const conflict = (message: string) => new LocalError("conflict", message, 409);

export const applyDeviceChanges = submitDeviceChanges.bind(null, "apply");
export const getDeviceApplyReceipt = submitDeviceChanges.bind(null, "receipt");

async function submitDeviceChanges(
  mode: "apply" | "receipt",
  store: PrivateStore,
  memberId: string,
  workspaceId: string | undefined,
  input: unknown,
  send: (name: string, input: unknown) => Promise<unknown>,
  stillBound: () => boolean,
) {
  const args = inputSchema.parse(
    mode === "receipt" ? retry.parse(input) : input,
  );
  if (
    args.expectedMemberId !== memberId ||
    args.expectedWorkspaceId !== workspaceId
  )
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );

  const body = prepareSubmission(store, mode, args);
  return submitPrepared(store, mode, args, memberId, body, send, stillBound);
}

type ApplyInput = z.output<typeof inputSchema>;
type Send = (name: string, input: unknown) => Promise<unknown>;
type Change = z.output<typeof dataChange>;

function confirmedRows(current: Change[], requested: Change[]) {
  const remaining = new Map(current.map((row) => [row.id, row]));
  return requested.map((row) => {
    const saved = remaining.get(row.id);
    if (!saved || !isDeepStrictEqual(row, saved))
      throw conflict(
        "These original changes no longer match the selected versions.",
      );
    remaining.delete(row.id);
    return saved;
  });
}

function prepareSubmission(
  store: PrivateStore,
  mode: "apply" | "receipt" | "preview",
  args: ApplyInput,
  requested?: Change[],
) {
  const { db } = store;
  const { requestId, rdb } = args;
  const selectedTargets =
    requested?.map((row) => row.targetId) ??
    ("targetIds" in args ? args.targetIds : undefined);
  const targetIds = selectedTargets && [...new Set(selectedTargets)].sort();
  const fingerprint = requested
    ? deviceChangeDigest({ rdb, dataChanges: requested })
    : "baseHash" in args
      ? deviceChangeDigest({ rdb, baseHash: args.baseHash, targetIds })
      : undefined;
  const submission = store.transaction(() => {
    const saved = db
      .prepare(
        "SELECT rdb_id,fingerprint,payload,state FROM data_apply_requests WHERE request_id=?",
      )
      .get(requestId);
    if (saved) {
      if (saved.rdb_id !== rdb)
        throw new LocalError("not_found", "Apply request not found.", 404);
      if (fingerprint && saved.fingerprint !== fingerprint)
        throw conflict(
          "This request ID already identifies a different selection.",
        );
      if (typeof saved.payload !== "string")
        throw new LocalError(
          "invalid_store",
          "The saved apply request could not be read.",
        );
      if (mode === "apply" && saved.state === "review_required")
        throw new LocalError(
          "review_required",
          "Use an Issue branch to make this change.",
          409,
        );
      if (mode === "apply" && saved.state === null)
        db.prepare(
          "UPDATE data_apply_requests SET redelivered=1 WHERE request_id=?",
        ).run(requestId);
      const savedProofs = db
        .prepare(
          "SELECT proofs FROM data_apply_recording_proofs WHERE request_id=?",
        )
        .get(requestId);
      return {
        dataChanges: z.array(dataChange).parse(JSON.parse(saved.payload)),
        ...(savedProofs && {
          recordingProofs: proofsSchema.parse(
            JSON.parse(String(savedProofs.proofs)),
          ),
        }),
      };
    }
    if (
      mode === "receipt" ||
      !targetIds ||
      !fingerprint ||
      (!requested && !("baseHash" in args))
    )
      throw new LocalError("not_found", "Apply request not found.", 404);
    const snapshot = deviceChangeSnapshot(db, args, true);
    if ("baseHash" in args && snapshot.hash !== args.baseHash)
      throw conflict("Local changes have changed. Review the selection again.");
    // DE-14: Original applies a new table with its new schema, and a schema
    // removal with its tables, as the PR upload does.
    const targets = requested
      ? new Set(targetIds)
      : expandDeviceSelection(snapshot.changes, targetIds);
    const changes = requested
      ? confirmedRows(snapshot.changes, requested)
      : snapshot.changes.filter((c) => targets.has(c.targetId));
    if (new Set(changes.map((c) => c.targetId)).size !== targets.size)
      throw new LocalError(
        "invalid_input",
        "Choose a target containing recorded changes.",
      );
    const busy = db
      .prepare(`SELECT 1 FROM data_apply_requests, json_each(targets)
      WHERE rdb_id=? AND state IS NULL AND value IN (SELECT value FROM json_each(?)) LIMIT 1`)
      .get(rdb, JSON.stringify([...targets]));
    if (busy)
      throw conflict(
        "Retry the pending apply request for this selection first.",
      );
    if (
      changes.some(
        (change) =>
          change.op !== "insert" &&
          "insertChangeId" in change &&
          change.insertChangeId,
      )
    )
      throw conflict(
        "The original row for this edit could not be verified. Review the change before applying it.",
      );
    const proofs = recordingProofsForChanges(db, changes);
    const payload = {
      dataChanges: changes,
      ...(proofs && { recordingProofs: proofs }),
    };
    if (mode === "preview") return payload;
    db.prepare(
      "INSERT INTO data_apply_requests(request_id,rdb_id,fingerprint,targets,payload) VALUES(?,?,?,?,?)",
    ).run(
      requestId,
      rdb,
      fingerprint,
      JSON.stringify([...targets].sort()),
      JSON.stringify(changes),
    );
    if (proofs)
      db.prepare(
        "INSERT INTO data_apply_recording_proofs(request_id,proofs) VALUES(?,?)",
      ).run(requestId, JSON.stringify(proofs));
    return payload;
  });
  return { requestId, rdb, ...submission };
}

// Only the bound Runtime reads the recording proofs. Neither the MCP caller
// nor the approval card needs them.
export function prepareRunDataApply(
  store: PrivateStore,
  registration: { workspaceId: string; memberId: string },
  raw: Record<string, unknown>,
) {
  const { confirm_token, reason, ...fields } = raw;
  const parsed = runApplyInput.safeParse(fields);
  if (!parsed.success)
    throw new LocalError(
      "invalid_input",
      "Choose the recorded Original changes to apply.",
      400,
    );
  const request = parsed.data;
  const { workspaceId, memberId } = registration;
  const rdbId = request.rdb === "workspace" ? workspaceId : request.rdb;
  if (rdbId !== workspaceId && !z.uuid().safeParse(rdbId).success)
    throw new LocalError("not_found", "Database not found.", 404);
  const args = retry.parse({
    expectedWorkspaceId: workspaceId,
    expectedMemberId: memberId,
    requestId: request.requestId,
    rdb: rdbId,
    branch: "original",
  });
  const confirmation = {
    ...(confirm_token !== undefined && { confirm_token }),
    ...(reason !== undefined && { reason }),
  };
  return {
    preview: () => ({
      ...prepareSubmission(store, "preview", args, request.dataChanges),
      ...confirmation,
    }),
    execute: (send: Send, stillBound: () => boolean) => {
      const body = prepareSubmission(store, "apply", args, request.dataChanges);
      return submitPrepared(
        store,
        "apply",
        args,
        memberId,
        body,
        (name) => send(name, { ...body, ...confirmation }),
        stillBound,
      );
    },
  };
}

async function submitPrepared(
  store: PrivateStore,
  mode: "apply" | "receipt",
  args: ApplyInput,
  memberId: string,
  body: ReturnType<typeof prepareSubmission>,
  send: Send,
  stillBound: () => boolean,
) {
  const { db } = store;
  const { requestId, rdb } = args;
  const command = mode === "receipt" ? getApplyReceipt : dataApply;
  let result: unknown;
  try {
    result = await send(command.name, body);
  } catch (error) {
    if (mode === "apply" && error instanceof LocalError && stillBound()) {
      // A refusal is conclusive only if this was the sole delivery. A retry
      // can be refused after a different delivery has already committed,
      // except for input the server rejects before reading any receipt. An
      // Agent's confirmation request is not a refusal.
      const refused =
        !error.confirmation &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.status !== 429;
      if (refused)
        db.prepare(
          "UPDATE data_apply_requests SET state=? WHERE request_id=? AND state IS NULL AND (redelivered=0 OR ?)",
        ).run(
          error.code === "review_required" ? "review_required" : "rejected",
          requestId,
          error.code === "invalid_input" ? 1 : 0,
        );
    }
    throw error;
  }
  const response =
    mode === "receipt"
      ? getApplyReceipt.output.parse(result).receipt
      : dataApply.output.parse(result);
  if (!stillBound())
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  if (!response) return { receipt: null };
  const sent = new Map(body.dataChanges.map((c) => [c.id, c.version]));
  if (response.requestId !== requestId)
    throw conflict("The server returned a different apply request.");
  if (response.state === "applied") {
    if (
      response.history.rdbId !== rdb ||
      response.history.source !== "apply" ||
      response.history.actor.id !== memberId ||
      response.accepted.length !== sent.size ||
      new Set(response.accepted.map((c) => c.id)).size !== sent.size ||
      response.accepted.some((c) => sent.get(c.id) !== c.version)
    )
      throw conflict("The server did not acknowledge the submitted versions.");
  } else if (response.conflicts.some((c) => !sent.has(c.id))) {
    throw conflict("The server returned conflicts for a different selection.");
  }
  store.transaction(() => {
    if (response.state === "applied") {
      // Only the INSERT still present at its acknowledged version can transfer
      // a witness. Replaying an old receipt cannot retarget subsequent edits.
      const inserts = new Map(
        response.accepted.flatMap((ack) =>
          ack.originalRowId ? [[ack.id, ack] as const] : [],
        ),
      );
      if (inserts.size) {
        const { changes } = deviceChangeSnapshot(db, args);
        const targets = new Map(
          changes.flatMap((change) => {
            const ack = inserts.get(change.id);
            return change.op === "insert" &&
              ack?.version === change.version &&
              ack.originalRowId
              ? [
                  [
                    change.id,
                    { change, originalRowId: ack.originalRowId },
                  ] as const,
                ]
              : [];
          }),
        );
        const rebind = db.prepare(
          "UPDATE working_data_changes SET data=? WHERE id=? AND branch=? AND rdb_id=?",
        );
        for (const edit of changes) {
          if (
            (edit.op !== "update" && edit.op !== "delete") ||
            !edit.insertChangeId ||
            edit.recordedAgent !== null
          )
            continue;
          const original = targets.get(edit.insertChangeId);
          if (
            !original ||
            original.change.targetId !== edit.targetId ||
            original.change.relationOid !== edit.relationOid ||
            original.change.recordedBy !== edit.recordedBy ||
            original.change.schemaName !== edit.schemaName ||
            original.change.tableName !== edit.tableName
          )
            continue;
          const { insertChangeId, ...fields } = edit;
          rebind.run(
            JSON.stringify({
              ...fields,
              originalRowId: original.originalRowId,
            }),
            edit.id,
            args.branch,
            args.rdb,
          );
        }
      }
      clearAcceptedChanges(db, args, response.accepted);
    } else {
      const mark =
        db.prepare(`INSERT INTO data_original_conflicts(change_id,version,request_id)
        SELECT id,?,? FROM working_data_changes WHERE id=? AND rdb_id=? AND branch='original' AND json_extract(data,'$.version')=?
        ON CONFLICT(change_id) DO UPDATE SET version=excluded.version,request_id=excluded.request_id`);
      for (const { id } of response.conflicts) {
        const version = sent.get(id);
        if (version !== undefined)
          mark.run(version, requestId, id, args.rdb, version);
      }
    }
    db.prepare("UPDATE data_apply_requests SET state=? WHERE request_id=?").run(
      response.state,
      requestId,
    );
  });
  return mode === "receipt" ? { receipt: response } : response;
}
