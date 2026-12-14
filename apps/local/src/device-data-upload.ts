import {
  dataChange,
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import {
  attachDevicePullUpload,
  attachedDevicePullReceipt,
  dataPullUpload,
  deviceSchemaCreate,
  deviceSchemaEdit,
  mixedDevicePullReceipt,
  mixedDevicePullUpload,
  privateDevicePullUpload,
  recordedDeviceEntity,
  recordedDeviceMetricView,
} from "@work-system/protocol/device-data";
import { attachFiles, createMixed } from "@work-system/protocol/mixed-pull";
import { issueCommands } from "@work-system/protocol/projects";
import { parsedSchemaRename } from "@work-system/protocol/schema-edit";
import { validTableTargetSequence } from "@work-system/protocol/table-rename";
import { parsedViewChange } from "@work-system/protocol/view-ddl";
import { z } from "zod";
import {
  clearAcceptedChanges,
  deviceChangeDigest,
  deviceChangeSnapshot,
  expandDeviceSelection,
  isNewTableChange,
  recordedTableEdit,
  recordingProofsForChanges,
} from "./device-data-changes.ts";
import { verifyProjectFileAccess } from "./file-access.ts";
import { LocalError } from "./http.ts";
import { postId } from "./post-id.ts";
import { checkPushedPull } from "./private-pull.ts";
import type { PrivateStore } from "./private-store.ts";
import { type Projects, verifyRemote } from "./projects.ts";

const acknowledgement = z.object({
  id: z.uuidv7(),
  type: z.literal("pr"),
  dataUpload: dataUploadReceipt,
});
export async function uploadDataPull(
  store: PrivateStore,
  memberId: string,
  workspaceId: string | undefined,
  input: unknown,
  send: (name: string, body: unknown) => Promise<unknown>,
  stillBound: () => boolean,
  projects: Projects,
) {
  const args = z
    .union([
      attachDevicePullUpload,
      mixedDevicePullUpload,
      privateDevicePullUpload,
      dataPullUpload,
    ])
    .parse(input);
  if (
    args.expectedMemberId !== memberId ||
    args.expectedWorkspaceId !== workspaceId
  )
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  const normalize = (targetIds: string[]) => [...new Set(targetIds)].sort();
  const plan =
    "selections" in args
      ? {
          ...args,
          selections: args.selections
            .map((s) => ({ ...s, targetIds: normalize(s.targetIds) }))
            .sort((a, b) => a.rdb.localeCompare(b.rdb)),
        }
      : { ...args, targetIds: normalize(args.targetIds) };
  const selections = "selections" in plan ? plan.selections : [plan];
  const attaching = args.destination === "attach_files_to_pull_request";
  const digest = deviceChangeDigest(plan);
  const fingerprint = attaching ? `attach:${digest}` : digest;
  const { db } = store;
  type Change = z.infer<typeof dataChange>;
  function select(selection: (typeof selections)[number]) {
    const { changes, hash } = deviceChangeSnapshot(db, {
      ...args,
      rdb: selection.rdb,
    });
    if (hash !== selection.baseHash)
      throw new LocalError("conflict", "Local changes have changed.", 409);
    const ids = expandDeviceSelection(changes, selection.targetIds);
    const selected = changes.filter((c) => ids.has(c.targetId));
    if (new Set(selected.map((c) => c.targetId)).size !== ids.size)
      throw new LocalError(
        "invalid_input",
        "Choose a target containing recorded changes.",
      );
    return selected;
  }
  type Receipt = z.infer<typeof dataUploadReceipt>;
  const mixed = "attemptId" in args ? args : undefined;
  const privateUpload =
    args.destination === "publish_private_pull_request" ? args : undefined;
  if (
    privateUpload &&
    !store.hasPrivatePullOrigin(privateUpload.pullRequestId, args.branch)
  )
    throw new LocalError(
      "conflict",
      "Open this on the device with your local changes to see the data changes.",
      409,
    );
  const pushed =
    mixed ??
    (privateUpload?.expectedHeadSha
      ? {
          ...privateUpload,
          headSha: privateUpload.expectedHeadSha,
          attemptId: privateUpload.pullRequestId,
        }
      : undefined);
  if (pushed) {
    const issue = issueCommands.get.output.parse(
      await send(issueCommands.get.name, { threadId: pushed.branch }),
    );
    if (
      issue.threadId !== pushed.branch ||
      issue.projectId !== pushed.projectId ||
      !issue.branch
    )
      throw new LocalError(
        "conflict",
        "The selected issue or project changed.",
        409,
      );
    const { m } = await projects.resolve(pushed.projectId);
    await verifyProjectFileAccess(send, memberId, workspaceId, m, true);
    await verifyRemote(m, true);
    await checkPushedPull(
      projects.dir,
      m,
      pushed.attemptId,
      issue.branch,
      pushed.headSha,
    );
    if (!stillBound())
      throw new LocalError(
        "wrong_account",
        "The desktop registration changed.",
        403,
      );
  }
  function result(receipt: Receipt) {
    return mixed?.destination === "create_mixed_pull_request"
      ? { pullId: mixed.attemptId, headSha: mixed.headSha, dataUpload: receipt }
      : receipt;
  }

  function snapshotProofs(id: string, changes: Change[]) {
    const signed = changes.filter((c) => c.recordedAgent !== null);
    if (!signed.length) return undefined;
    const saved = db
      .prepare(
        "SELECT proofs FROM data_pull_recording_proofs WHERE request_id=?",
      )
      .get(id);
    function checked(value: unknown) {
      const proofs = dataPullCommands.add.input.shape.recordingProofs
        .unwrap()
        .parse(value);
      if (
        Object.keys(proofs).length !== signed.length ||
        signed.some((c) => {
          const parts = proofs[c.id]?.split(".");
          return !(
            parts &&
            ((parts[0] === "issue1" && parts[2] === args.branch) ||
              (parts[0] === "move1" && parts[3] === args.branch))
          );
        })
      )
        throw new LocalError(
          "conflict",
          "The upload needs the recorded version's proof for this Issue.",
          409,
        );
      return proofs;
    }
    if (saved) return checked(JSON.parse(String(saved.proofs)));
    // Older pending uploads have no proof snapshot. Recover only the same
    // signed bytes at the same version, in this registration and branch.
    const lookup = db.prepare(
      "SELECT data FROM working_data_changes WHERE id=? AND rdb_id=? AND branch=? AND json_extract(data,'$.version')=?",
    );
    for (const c of signed) {
      const row = lookup.get(c.id, c.rdbId, args.branch, c.version);
      if (
        typeof row?.data !== "string" ||
        deviceChangeDigest(JSON.parse(row.data)) !== deviceChangeDigest(c)
      )
        throw new LocalError(
          "conflict",
          "The original signed upload version is missing.",
          409,
        );
    }
    const proofs = checked(recordingProofsForChanges(db, signed));
    db.prepare(
      "INSERT INTO data_pull_recording_proofs(request_id,proofs) VALUES(?,?)",
    ).run(id, JSON.stringify(proofs));
    return proofs;
  }
  function acknowledge(
    receipt: Receipt,
    sent: Change[],
    stored: unknown = receipt,
  ) {
    // The receipt is checked against the saved body before this point. That
    // body also supplies the database for each acknowledged id and version.
    const byDatabase = new Map<string, Change[]>();
    for (const change of sent) {
      const group = byDatabase.get(change.rdbId);
      if (group) group.push(change);
      else byDatabase.set(change.rdbId, [change]);
    }
    for (const [rdb, versions] of byDatabase)
      clearAcceptedChanges(db, { rdb, branch: args.branch }, versions);
    db.prepare("DELETE FROM data_pull_recording_proofs WHERE request_id=?").run(
      receipt.requestId,
    );
    db.prepare(
      "update data_pull_uploads set payload=null,receipt=? where request_id=?",
    ).run(JSON.stringify(stored), receipt.requestId);
  }
  let recovered: Receipt[] = [];
  const pending = new Map<string, Change[]>();
  const exact = db
    .prepare("select 1 from data_pull_uploads where fingerprint=?")
    .get(fingerprint);
  if (!exact && (args.destination === "add_to_pull_request" || attaching)) {
    const ids = new Set(selections.flatMap(select).map((c) => c.id));
    for (const row of db
      .prepare(
        "select fingerprint,request_id,payload from data_pull_uploads where receipt is null",
      )
      .all()) {
      const changes = z
        .array(dataChange)
        .parse(JSON.parse(String(row.payload)));
      if (!changes.some((c) => ids.has(c.id))) continue;
      // Only the combined reply verifies the Git PR number and its data ACK.
      if (attaching || String(row.fingerprint).startsWith("attach:"))
        throw new LocalError(
          "conflict",
          "Retry the pending upload for the selected data first.",
          409,
        );
      pending.set(String(row.request_id), changes);
    }
    if (pending.size) {
      const response = await send(dataPullCommands.receipts.name, {
        issueId: args.branch,
        pullRequestId: args.pullRequestId,
        requestIds: [...pending.keys()],
      });
      if (!stillBound())
        throw new LocalError(
          "wrong_account",
          "The desktop registration changed.",
          403,
        );
      recovered = dataPullCommands.receipts.output.parse(response).receipts;
      for (const r of recovered) {
        const sent = pending.get(r.requestId);
        if (
          !sent ||
          deviceChangeDigest(r.accepted) !==
            deviceChangeDigest(sent.map(({ id, version }) => ({ id, version })))
        )
          throw new LocalError(
            "conflict",
            "The server did not acknowledge the uploaded versions.",
            409,
          );
      }
    }
  }
  const attempt = store.transaction(() => {
    if (mixed) {
      db.prepare(
        "INSERT INTO mixed_data_pull_attempts(attempt_id,fingerprint) VALUES(?,?) ON CONFLICT(attempt_id) DO NOTHING",
      ).run(mixed.attemptId, fingerprint);
      const saved = db
        .prepare(
          "SELECT fingerprint FROM mixed_data_pull_attempts WHERE attempt_id=?",
        )
        .get(mixed.attemptId);
      if (saved?.fingerprint !== fingerprint)
        throw new LocalError(
          "conflict",
          "The file or data selection for this PR attempt changed.",
          409,
        );
    }
    const saved = db
      .prepare(
        "select request_id,payload,receipt from data_pull_uploads where fingerprint=?",
      )
      .get(fingerprint);
    if (saved) {
      if (typeof saved.receipt === "string")
        return {
          done: attaching
            ? attachedDevicePullReceipt.parse(JSON.parse(saved.receipt))
            : result(dataUploadReceipt.parse(JSON.parse(saved.receipt))),
        };
      if (
        typeof saved.payload !== "string" ||
        typeof saved.request_id !== "string"
      )
        throw new LocalError(
          "invalid_store",
          "A saved upload could not be read.",
        );
      const changes = z.array(dataChange).parse(JSON.parse(saved.payload));
      return {
        id: saved.request_id,
        changes,
        recordingProofs: snapshotProofs(saved.request_id, changes),
      };
    }
    const selected = selections.flatMap(select);
    for (const receipt of recovered) {
      const sent = pending.get(receipt.requestId);
      if (sent) acknowledge(receipt, sent);
    }
    const accepted = new Map(
      recovered.flatMap((r) =>
        r.accepted.map((c) => [c.id, c.version] as const),
      ),
    );
    const changes = selected.filter((c) => accepted.get(c.id) !== c.version);
    if (!changes.length && recovered.length) {
      const latest = recovered.reduce((a, b) =>
        a.dataVersion > b.dataVersion ? a : b,
      );
      db.prepare(
        "insert into data_pull_uploads(fingerprint,request_id,receipt) values(?,?,?)",
      ).run(fingerprint, postId(), JSON.stringify(latest));
      return { done: result(latest) };
    }
    const proposals = new Set<string>();
    if (
      !changes.length ||
      !validTableTargetSequence(
        changes.filter(
          (c) =>
            (c.targetKind === "table" && !parsedViewChange(c)) ||
            (c.targetKind === "schema" && parsedSchemaRename(c) !== undefined),
        ),
      ) ||
      changes.some((c) => {
        // 08 DE-09: a view change names its own definition before and after.
        if (parsedViewChange(c)) return false;
        if (
          !(
            c.op === "insert" ||
            (c.op === "entity" && recordedDeviceEntity.safeParse(c).success) ||
            (c.op === "metric_view" &&
              recordedDeviceMetricView.safeParse(c).success) ||
            (c.targetKind === "schema" &&
              !c.keptValues &&
              (deviceSchemaCreate.safeParse(c).success ||
                deviceSchemaEdit(c) !== undefined)) ||
            isNewTableChange(c) ||
            recordedTableEdit(c) ||
            ((c.op === "update" || c.op === "delete") &&
              (c.originalRowId || c.insertChangeId) &&
              c.rowKey)
          )
        )
          return true;
        if (c.op === "structure" && c.before === null) {
          const key = JSON.stringify([c.rdbId, c.schemaName, c.tableName]);
          if (proposals.has(key)) return true;
          proposals.add(key);
        }
        return false;
      })
    )
      throw new LocalError(
        "invalid_input",
        "Choose a target containing recorded changes.",
      );
    const id = attaching ? args.attemptId : postId();
    db.prepare(
      "insert into data_pull_uploads(fingerprint,request_id,payload) values (?,?,?)",
    ).run(fingerprint, id, JSON.stringify(changes));
    return { id, changes, recordingProofs: snapshotProofs(id, changes) };
  });
  if (attempt.done) return attempt.done;
  const { id, changes, recordingProofs } = attempt;
  const evidence = recordingProofs ? { recordingProofs } : {};
  let receipt: Receipt;
  let attachment: z.infer<typeof attachedDevicePullReceipt> | undefined;
  if (attaching) {
    attachment = attachedDevicePullReceipt.parse(
      await send(attachFiles.name, {
        pullId: args.pullRequestId,
        issueId: args.branch,
        requestId: id,
        headSha: args.headSha,
        expectedDataVersion: args.expectedDataVersion,
        dataChanges: changes,
        ...evidence,
      }),
    );
    if (
      attachment.pullId !== args.pullRequestId ||
      attachment.headSha !== args.headSha ||
      attachment.dataVersion !== args.expectedDataVersion + 1 ||
      attachment.dataUpload.dataVersion !== attachment.dataVersion
    )
      throw new LocalError(
        "conflict",
        "The server did not acknowledge the selected PR version.",
        409,
      );
    receipt = attachment.dataUpload;
  } else if (args.destination === "publish_private_pull_request") {
    const reply = z
      .object({
        id: z.uuid(),
        type: z.literal("pr"),
        isPrivate: z.literal(false),
        dataUpload: dataUploadReceipt,
      })
      .parse(
        await send("thread.publish", {
          threadId: args.pullRequestId,
          request_id: id,
          issueId: args.branch,
          expectedMemberId: memberId,
          expectedWorkspaceId: workspaceId,
          expectedHeadSha: args.expectedHeadSha,
          expectedPaths: args.expectedPaths,
          publicationId: args.publicationId,
          scope: args.scope,
          draft: args.draft,
          includeWorkLogs: args.includeWorkLogs,
          data_changes: changes,
          ...evidence,
        }),
      );
    if (reply.id !== args.pullRequestId)
      throw new LocalError(
        "conflict",
        "The server acknowledged another pull request.",
        409,
      );
    receipt = reply.dataUpload;
  } else if (args.destination === "create_mixed_pull_request") {
    const reply = mixedDevicePullReceipt.parse(
      await send(createMixed.name, {
        id: args.attemptId,
        issueId: args.branch,
        headSha: args.headSha,
        requestId: id,
        dataChanges: changes,
        body: args.body,
        file_mentions: args.file_mentions,
        draft: args.draft,
        sendToChannel: args.sendToChannel,
        ...evidence,
      }),
    );
    if (reply.pullId !== args.attemptId || reply.headSha !== args.headSha)
      throw new LocalError(
        "conflict",
        "The server did not acknowledge the pushed PR commit.",
        409,
      );
    receipt = reply.dataUpload;
  } else if (args.destination === "add_to_pull_request") {
    receipt = dataUploadReceipt.parse(
      await send("pullRequest.addDataChanges", {
        requestId: id,
        pullRequestId: args.pullRequestId,
        issueId: args.branch,
        expectedDataVersion: args.expectedDataVersion,
        expectedMemberId: memberId,
        expectedWorkspaceId: workspaceId,
        dataChanges: changes,
        ...evidence,
      }),
    );
  } else {
    receipt = acknowledgement
      .refine((v) => v.id === id)
      .parse(
        await send("pullRequest.createData", {
          id,
          parentThreadId: args.branch,
          visibility: "public",
          body: args.body,
          expectedMemberId: memberId,
          expectedWorkspaceId: workspaceId,
          pull_request: {
            ...evidence,
            draft: args.draft,
            title: args.title,
            data_changes: changes,
          },
        }),
      ).dataUpload;
  }
  if (
    receipt.requestId !== id ||
    deviceChangeDigest(receipt.accepted) !==
      deviceChangeDigest(changes.map(({ id, version }) => ({ id, version })))
  )
    throw new LocalError(
      "conflict",
      "The server did not acknowledge the uploaded versions.",
      409,
    );
  if (!stillBound())
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  store.transaction(() => acknowledge(receipt, changes, attachment));
  return attachment ?? result(receipt);
}
