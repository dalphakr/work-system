import {
  conversationCommands,
  createDeviceDataPull,
} from "@work-system/protocol/conversations";
import {
  type dataChange,
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import {
  attachDevicePullUpload,
  attachedDevicePullReceipt,
  dataPullUpload,
  deviceSchemaCreate,
  deviceSchemaEdit,
  expandTargetSelection,
  mixedDevicePullReceipt,
  mixedDevicePullUpload,
  privateDevicePullUpload,
  recordedDeviceEntity,
  recordedDeviceMetricView,
} from "@work-system/protocol/device-data";
import { attachFiles, createMixed } from "@work-system/protocol/mixed-pull";
import { parsedSchemaRename } from "@work-system/protocol/schema-edit";
import { validTableTargetSequence } from "@work-system/protocol/table-rename";
import { parsedViewChange } from "@work-system/protocol/view-ddl";
import { z } from "zod";

import { callCommand, requestCommand } from "../../api.ts";
import { LocalCommandError as LocalError } from "../../features/local/client.ts";
import { dataRequestId as postId } from "../../features/projects/data-apply.ts";
import {
  checkDatabase,
  checkSession,
  conclusiveRefusal,
  issue,
} from "./access.ts";
import {
  deviceChangeSnapshot,
  isNewTableChange,
  recordedTableEdit,
} from "./changes.ts";
import {
  clearAcceptedChanges,
  conflict,
  deviceChangeDigest,
  type Journal,
  sameValue,
  type Transaction,
  type Upload,
} from "./journal.ts";
import { checkPushedPull } from "./push.ts";

type Change = z.output<typeof dataChange>;
type Receipt = z.output<typeof dataUploadReceipt>;
const uploadInput = z.union([
  attachDevicePullUpload,
  mixedDevicePullUpload,
  privateDevicePullUpload,
  dataPullUpload,
]);
type Plan = z.output<typeof uploadInput>;
const acknowledgement = z.object({
  id: z.uuidv7(),
  type: z.literal("pr"),
  dataUpload: dataUploadReceipt,
});

function validateSelection(changes: Change[]) {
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
}

function verifyReceipt(attempt: Upload, receipt: Receipt) {
  if (
    receipt.requestId !== attempt.requestId ||
    !sameValue(
      receipt.accepted,
      attempt.changes.map(({ id, version }) => ({ id, version })),
    )
  )
    throw conflict("The server did not acknowledge the uploaded versions.");
}
function acknowledge(
  db: Journal,
  attempt: Upload,
  receipt: Receipt,
  attachment?: z.output<typeof attachedDevicePullReceipt>,
) {
  verifyReceipt(attempt, receipt);
  clearAcceptedChanges(db, attempt.branch, attempt.changes);
  attempt.receipt = receipt;
  attempt.attachment = attachment;
  attempt.changes = [];
}

// A lost create/add response can surface as a new Add action in the UI.
// Reconcile exact receipts before selecting any later delta.
async function reconcile(tx: Transaction, args: Plan, selected: Change[]) {
  const ids = new Set(selected.map((c) => c.id));
  const pending = tx.db.uploads.filter(
    (u) =>
      u.branch === args.branch &&
      !u.receipt &&
      u.changes.some((c) => ids.has(c.id)),
  );
  if (!pending.length) return;
  const retry = () =>
    conflict("Retry the pending upload for the selected data first.");
  if (
    args.destination !== "add_to_pull_request" ||
    pending.some((a) => a.destination === "attach_files_to_pull_request")
  )
    throw retry();
  const { receipts } = await callCommand(
    dataPullCommands.receipts,
    {
      issueId: args.branch,
      pullRequestId: args.pullRequestId,
      requestIds: pending.map((u) => u.requestId),
    },
    tx.signal,
  );
  const outstanding = new Map(pending.map((u) => [u.requestId, u]));
  let latest: Receipt | undefined;
  for (const receipt of receipts) {
    const upload = outstanding.get(receipt.requestId);
    if (
      !upload ||
      receipt.dataVersion > args.expectedDataVersion ||
      (upload.pullRequestId && upload.pullRequestId !== args.pullRequestId) ||
      (upload.destination === "create_pull_request" &&
        upload.requestId !== args.pullRequestId) ||
      (upload.destination === "create_mixed_pull_request" &&
        upload.attemptId !== args.pullRequestId)
    )
      throw retry();
    acknowledge(tx.db, upload, receipt);
    outstanding.delete(receipt.requestId);
    if (!latest || receipt.dataVersion > latest.dataVersion) latest = receipt;
  }
  if (outstanding.size) throw retry();
  return latest;
}

async function submit(tx: Transaction, args: Plan, attempt: Upload) {
  const { expectedWorkspaceId: workspaceId, expectedMemberId: memberId } =
    tx.id;
  const { requestId: id, changes } = attempt;
  const send = (name: string, body: unknown) =>
    requestCommand(name, body, tx.signal);
  let receipt: Receipt;
  let attachment: z.infer<typeof attachedDevicePullReceipt> | undefined;
  if (args.destination === "attach_files_to_pull_request") {
    attachment = attachedDevicePullReceipt.parse(
      await send(attachFiles.name, {
        pullId: args.pullRequestId,
        issueId: args.branch,
        requestId: id,
        headSha: args.headSha,
        expectedDataVersion: args.expectedDataVersion,
        dataChanges: changes,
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
        await send(conversationCommands.publishThread.name, {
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
        }),
      );
    if (reply.id !== args.pullRequestId)
      throw new LocalError(
        "conflict",
        "The server acknowledged another pull request.",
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
      }),
    );
    if (reply.pullId !== args.attemptId || reply.headSha !== args.headSha)
      throw new LocalError(
        "conflict",
        "The server did not acknowledge the pushed PR commit.",
      );
    receipt = reply.dataUpload;
  } else if (args.destination === "add_to_pull_request") {
    receipt = dataUploadReceipt.parse(
      await send(dataPullCommands.add.name, {
        requestId: id,
        pullRequestId: args.pullRequestId,
        issueId: args.branch,
        expectedDataVersion: args.expectedDataVersion,
        expectedMemberId: memberId,
        expectedWorkspaceId: workspaceId,
        dataChanges: changes,
      }),
    );
  } else {
    receipt = acknowledgement
      .refine((v) => v.id === id)
      .parse(
        await send(createDeviceDataPull.name, {
          id,
          parentThreadId: args.branch,
          visibility: "public",
          body: args.body,
          expectedMemberId: memberId,
          expectedWorkspaceId: workspaceId,
          pull_request: {
            draft: args.draft,
            title: args.title,
            data_changes: changes,
          },
        }),
      ).dataUpload;
  }

  if (
    receipt.dataVersion !==
    ("expectedDataVersion" in args ? args.expectedDataVersion + 1 : 1)
  )
    throw conflict("The server acknowledged another PR version.");
  verifyReceipt(attempt, receipt);
  return { receipt, attachment };
}

export async function upload(tx: Transaction, input: unknown) {
  const args = uploadInput.parse(input);
  const { db } = tx;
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

  const fingerprint = deviceChangeDigest(plan);
  function select(selection: (typeof selections)[number]) {
    const { changes, hash } = deviceChangeSnapshot(db, {
      ...args,
      rdb: selection.rdb,
    });
    if (hash !== selection.baseHash)
      throw new LocalError("conflict", "Local changes have changed.");
    const ids = expandTargetSelection(changes, selection.targetIds);
    const selected = changes.filter((c) => ids.has(c.targetId));
    if (new Set(selected.map((c) => c.targetId)).size !== ids.size)
      throw new LocalError(
        "invalid_input",
        "Choose a target containing recorded changes.",
      );
    return selected;
  }

  const mixed = "attemptId" in args ? args : undefined;
  const privateUpload =
    args.destination === "publish_private_pull_request" ? args : undefined;
  if (
    privateUpload &&
    !db.origins.some(
      (o) =>
        o.threadId === privateUpload.pullRequestId &&
        o.issueId === args.branch &&
        o.confirmed,
    )
  )
    throw conflict(
      "Open this on the device with your local changes to see the data changes.",
    );
  const prior = db.uploads.find((u) => u.fingerprint === fingerprint);
  if (
    mixed &&
    db.uploads.some(
      (u) => u.attemptId === mixed.attemptId && u.fingerprint !== fingerprint,
    )
  )
    throw conflict("The file or data selection for this PR attempt changed.");
  const selected = prior ? [] : selections.flatMap(select);
  const current = await issue(tx, args.branch);
  for (const { rdb } of selections) await checkDatabase(tx, rdb, !prior);
  if ("projectId" in args && args.projectId !== current.projectId)
    throw conflict("The selected Issue or project changed.");
  if (
    privateUpload &&
    (!!privateUpload.expectedHeadSha !== !!privateUpload.publicationId ||
      (privateUpload.expectedPaths.length > 0 &&
        !privateUpload.expectedHeadSha))
  )
    throw conflict("The private file selection changed.");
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
    if (!current.branch) throw conflict("The selected Issue branch changed.");
    await checkPushedPull(
      tx,
      pushed.projectId,
      pushed.attemptId,
      current.branch,
      pushed.headSha,
      privateUpload?.publicationId,
    );
  }
  function result(receipt: Receipt) {
    return mixed?.destination === "create_mixed_pull_request"
      ? { pullId: mixed.attemptId, headSha: mixed.headSha, dataUpload: receipt }
      : receipt;
  }

  if (prior?.receipt) {
    await tx.unchanged();
    return prior.attachment ?? result(prior.receipt);
  }
  let attempt: Upload;
  if (prior) {
    attempt = prior;
    if (!attempt.redelivered) {
      attempt.redelivered = true;
      await tx.save();
    } else await tx.unchanged();
  } else {
    const recovered = await reconcile(tx, args, selected);
    const remaining = new Set(
      db.rows.filter((r) => r.branch === args.branch).map((r) => r.change.id),
    );
    const changes = selected.filter((c) => remaining.has(c.id));
    if (!changes.length && recovered) {
      await tx.save();
      return result(recovered);
    }
    validateSelection(changes);
    const requestId = attaching ? args.attemptId : postId();
    attempt = {
      requestId,
      branch: args.branch,
      fingerprint,
      destination: args.destination,
      attemptId: mixed?.attemptId,
      pullRequestId: "pullRequestId" in args ? args.pullRequestId : undefined,
      changes,
      redelivered: false,
    };
    await checkSession(tx);
    db.uploads.push(attempt);
    await tx.save();
  }
  if (prior) await checkSession(tx);
  const reopen = async () => {
    const fresh = await tx.reopen();
    const saved = fresh.db.uploads.find(
      (u) => u.requestId === attempt.requestId,
    );
    if (
      !saved ||
      saved.fingerprint !== fingerprint ||
      (!saved.receipt && !sameValue(saved.changes, attempt.changes))
    )
      throw conflict();
    return { fresh, saved };
  };
  let reply: Awaited<ReturnType<typeof submit>>;
  try {
    reply = await submit(tx, args, attempt);
  } catch (error) {
    if (conclusiveRefusal(error, attempt.redelivered)) {
      const { fresh, saved } = await reopen();
      if (!saved.receipt && conclusiveRefusal(error, saved.redelivered)) {
        fresh.db.uploads = fresh.db.uploads.filter((u) => u !== saved);
        await fresh.save();
      }
    }
    throw error;
  }
  const { fresh, saved } = await reopen();
  if (!saved.receipt) {
    acknowledge(fresh.db, saved, reply.receipt, reply.attachment);
    await fresh.save();
  } else if (
    !sameValue(saved.receipt, reply.receipt) ||
    !sameValue(saved.attachment, reply.attachment)
  )
    throw conflict();
  return reply.attachment ?? result(reply.receipt);
}
