import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import { attestMovedRecordings } from "@work-system/protocol/data-apply";
import { executeProofCalculation } from "@work-system/protocol/data-execute";
import type { dataChange } from "@work-system/protocol/data-pulls";
import {
  isRowChange,
  type RowChange,
} from "@work-system/protocol/fold-row-change";
import { recordedCalculation } from "@work-system/protocol/table-create";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
} from "../../registry.ts";
import { deriveSecretKey } from "../../secret-key.ts";
import { currentRequest } from "../account/request.ts";
import {
  type ColumnAddChange,
  isColumnAdd,
  isNewTable,
  isViewChange,
  type PullChange,
  supportedChange,
} from "../projects/data-pull-table-create.ts";
import { issueContext } from "../projects/issues.ts";
import { isEntityChange } from "./entities.ts";
import { isMetricViewChange } from "./metric-views.ts";

function mac(input: unknown) {
  return createHmac(
    "sha256",
    deriveSecretKey(currentRequest().secret, "data-change-recording"),
  )
    .update(canonicalJson(input))
    .digest("base64url");
}
// Issued only after the database has calculated the full table definition and observation time.
export function tablePreviewProof(
  ctx: CommandContext,
  runId: string,
  calculation: Record<string, unknown>,
  command:
    | "table.create"
    | "table.alter"
    | "data.execute"
    | "structure"
    | "entity"
    | "metric_view" = "table.create",
) {
  return (
    "table1." +
    mac([
      command,
      ctx.actor.workspaceId,
      ctx.actor.memberId,
      runId,
      calculation,
    ])
  );
}
// 08 DA-04: a structure command proves each change it calculated for an Agent
// run, so the device records exactly what the server calculated.
export function structureCalculationProof(
  ctx: CommandContext,
  runId: string,
  branch: string,
  change: Record<string, unknown>,
) {
  return tablePreviewProof(
    ctx,
    runId,
    { ...recordedCalculation(change), branch },
    "structure",
  );
}
export function recordingProofs<
  I extends { branch: string; recordingRunId?: string },
  O extends { changes: readonly Record<string, unknown>[] },
>(calculate: (input: I, ctx: CommandContext) => Promise<O>) {
  return async (input: I, ctx: CommandContext) => {
    const output = await calculate(input, ctx);
    const runId = input.recordingRunId;
    if (!runId) return output;
    return {
      ...output,
      // Row changes carry their own witnessed rows.
      calculationProofs: output.changes.map((change) =>
        change.op === "structure" || change.op === "metric_view"
          ? structureCalculationProof(ctx, runId, input.branch, change)
          : null,
      ),
    };
  };
}
// The proof binds the calculated RDB, run, member and branch. Only the
// external Schema and Table operations supported by the editor are eligible.
function externalStructure(change: z.infer<typeof dataChange>) {
  return (
    change.op === "structure" &&
    supportedChange(change) &&
    !isViewChange(change)
  );
}
export function verifyTablePreview(
  ctx: CommandContext,
  runId: string,
  branch: string,
  change: z.infer<typeof dataChange>,
  proof?: string,
) {
  if (
    !proof ||
    change.recordedBy !== ctx.actor.memberId ||
    (change.rdbId !== ctx.actor.workspaceId &&
      !isMetricViewChange(change) &&
      !externalStructure(change))
  )
    invalidProof();
  if (
    change.op === "structure" &&
    supportedChange(change) &&
    equalProof(proof, executeCalculationProof(ctx, runId, branch, change))
  )
    return change;
  if (
    ((change.op === "structure" && supportedChange(change)) ||
      isMetricViewChange(change)) &&
    equalProof(proof, structureCalculationProof(ctx, runId, branch, change))
  )
    return change;
  if (
    !(
      isNewTable(change) ||
      isColumnAdd(change) ||
      isEntityChange(change) ||
      isMetricViewChange(change)
    )
  )
    invalidProof();
  const {
    id,
    seq,
    version,
    targetId,
    recordedAt,
    recordedBy,
    recordedAgent,
    ...calculation
  } = change;
  const command = isMetricViewChange(change)
    ? "metric_view"
    : isEntityChange(change)
      ? "entity"
      : isColumnAdd(change)
        ? "table.alter"
        : "table.create";
  const expected = tablePreviewProof(
    ctx,
    runId,
    { ...calculation, branch },
    command,
  );
  if (equalProof(proof, expected)) return change;
  // An existing Issue target supplies its targetId during calculation.
  if (command !== "table.alter" && command !== "metric_view") invalidProof();
  const withTarget = tablePreviewProof(
    ctx,
    runId,
    { ...calculation, branch, targetId },
    command,
  );
  if (!equalProof(proof, withTarget)) invalidProof();
  return change;
}
function equalProof(actual: string, expected: string) {
  const a = Buffer.from(actual),
    b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
// 08 DA-04: data.execute proves each structure change its DDL calculated, so an
// Agent records every structure change the SQL editor accepts, views included.
export function executeCalculationProof(
  ctx: CommandContext,
  runId: string,
  branch: string,
  change: Record<string, unknown>,
) {
  return tablePreviewProof(
    ctx,
    runId,
    { ...executeProofCalculation(change), branch },
    "data.execute",
  );
}
export function initialRecordingProof(
  ctx: CommandContext,
  runId: string,
  change: PullChange,
  branch: string,
) {
  if (branch !== "original") {
    const header = ["issue1", runId, branch];
    return [
      ...header,
      mac([...header, ctx.actor.workspaceId, ctx.actor.memberId, change]),
    ].join(".");
  }
  const signature = mac([
    "original",
    ctx.actor.workspaceId,
    ctx.actor.memberId,
    runId,
    change,
  ]);
  return `${runId}.${signature}`;
}
// Definition recordings and other structure changes keep their own target.
// Row changes and column additions of an existing table can join its
// destination group.
type MovableRecording = PullChange;
function movedProof(
  ctx: CommandContext,
  runId: string,
  requestId: string,
  branch: string,
  planHash: string,
  change: MovableRecording,
) {
  const header = ["move1", runId, requestId, branch, planHash];
  return [
    ...header,
    mac([...header, ctx.actor.workspaceId, ctx.actor.memberId, change]),
  ].join(".");
}
function invalidProof(): never {
  throw new CommandError(
    "forbidden",
    "The recorded Agent change could not be verified.",
    403,
  );
}
// A legacy proof describes an original-branch recording. It cannot establish
// a subsequent move to an Issue. Moved proofs keep the original run identity.
function recordingRun(
  ctx: CommandContext,
  change: PullChange,
  proof: string,
  branch: string,
) {
  if (!change.recordedAgent) invalidProof();
  const parts = proof.split(".");
  let expected: string;
  let runId: string;
  if (parts.length === 2 && parts[0] && branch === "original") {
    runId = parts[0];
    expected = initialRecordingProof(ctx, runId, change, branch);
  } else if (
    branch !== "original" &&
    parts.length === 4 &&
    parts[0] === "issue1" &&
    parts[1] &&
    parts[2] === branch
  ) {
    runId = parts[1];
    expected = initialRecordingProof(ctx, runId, change, branch);
  } else if (
    parts.length === 6 &&
    parts[0] === "move1" &&
    supportedChange(change) &&
    parts[1] &&
    parts[2] &&
    parts[3] === branch &&
    parts[4]
  ) {
    runId = parts[1];
    expected = movedProof(ctx, runId, parts[2], branch, parts[4], change);
  } else return invalidProof();
  if (!equalProof(proof, expected)) invalidProof();
  return runId;
}
export function verifyRecording(
  ctx: CommandContext,
  change: PullChange,
  proof?: string,
) {
  if (change.recordedAgent === null && !proof) return;
  if (!proof) invalidProof();
  recordingRun(ctx, change, proof, "original");
}

// The PR caller checks current RDB and Issue access, then verifies the device's
// exact submitted version here, before folding changes into a PR revision.
export function verifyIssueRecording(
  ctx: CommandContext,
  issueId: string,
  change: z.infer<typeof dataChange>,
  proof?: string,
) {
  if (issueId === "original" || change.recordedBy !== ctx.actor.memberId)
    invalidProof();
  if (change.recordedAgent === null && proof === undefined) {
    // External human row changes, table structure changes, Entity
    // definitions, and Metric Views use the PR uploader's RDB participation
    // and live catalog checks; the merge checks structure changes again
    // (08 DX-05).
    if (
      change.rdbId === ctx.actor.workspaceId ||
      change.op === "structure" ||
      isEntityChange(change) ||
      isMetricViewChange(change) ||
      (isRowChange(change) && change.relationOid && !change.createdTable)
    )
      return;
    invalidProof();
  }
  if (
    change.rdbId !== ctx.actor.workspaceId &&
    !isMetricViewChange(change) &&
    !externalStructure(change) &&
    !(isRowChange(change) && change.relationOid && !change.createdTable)
  )
    invalidProof();
  // 08 DA-04: an Agent records rows, definitions and every structure change
  // the server calculated for its run.
  if (!supportedChange(change) || !proof) invalidProof();
  recordingRun(ctx, change, proof, issueId);
}

export async function requireRecordingIssue(
  ctx: CommandContext,
  issueId: string,
) {
  const issue = await issueContext(ctx, issueId);
  if (!issue.row || issue.thread.deletedAt)
    throw new CommandError("not_found", "Issue not found.", 404);
}

type Move = z.infer<typeof attestMovedRecordings.input>;
function invalidPlan(): never {
  throw new CommandError(
    "invalid_input",
    "Choose distinct recorded changes in their final branch order.",
  );
}
function positions(plan: Move) {
  const mapped = new Map<
    string,
    {
      side: "source" | "destination";
      seq: number;
      version: number;
      targetId: string;
    }
  >();
  for (const side of ["source", "destination"] as const) {
    let last = -1;
    for (const { id, version, seq, targetId } of plan[side].finalOrder) {
      if (seq <= last || mapped.has(id)) invalidPlan();
      mapped.set(id, { side, seq, version, targetId });
      last = seq;
    }
  }
  return mapped;
}
function relationKey(change: RowChange | ColumnAddChange) {
  const relationOid = isRowChange(change)
    ? change.relationOid
    : change.after.relationOid;
  return JSON.stringify([
    change.rdbId,
    change.targetKind,
    change.schemaName,
    change.tableName,
    relationOid,
  ]);
}

function bindGroup(map: Map<string, string>, key: string, value: string) {
  const existing = map.get(key);
  if (existing !== undefined && existing !== value) invalidPlan();
  map.set(key, value);
}

// The member attests a local destination snapshot. Only the device can check
// it against SQLite. The server independently checks identity and table scope.
function destinationGroups(
  ctx: CommandContext,
  input: Move,
  final: ReturnType<typeof positions>,
) {
  const relationsByTarget = new Map<string, string>();
  const targetsByRelation = new Map<string, string>();
  const witnesses = new Map<string, RowChange>();
  const submitted = new Set(input.recordings.map(({ change }) => change.id));
  for (const { change, proof } of input.destinationWitnesses ?? []) {
    if (
      !isRowChange(change) ||
      !change.relationOid ||
      change.schemaName === "work_system"
    )
      invalidPlan();
    if (
      change.recordedBy !== ctx.actor.memberId ||
      change.rdbId !== ctx.actor.workspaceId
    )
      invalidProof();
    if (change.recordedAgent !== null || proof !== undefined) {
      if (!proof) invalidProof();
      recordingRun(ctx, change, proof, input.destination.branch);
    }
    const position = final.get(change.id);
    if (
      witnesses.has(change.id) ||
      (position &&
        (position.side !== "destination" ||
          position.targetId !== change.targetId ||
          position.version < change.version ||
          (change.recordedAgent !== null &&
            position.version === change.version &&
            position.seq !== change.seq &&
            !submitted.has(change.id))))
    )
      invalidPlan();
    witnesses.set(change.id, change);
    const relation = relationKey(change);
    bindGroup(relationsByTarget, change.targetId, relation);
    bindGroup(targetsByRelation, relation, change.targetId);
  }
  const explicitGroups = new Map(targetsByRelation);
  for (const { from, change } of input.recordings) {
    if (!isRowChange(change) && !isColumnAdd(change)) continue;
    const witness = witnesses.get(change.id);
    if (
      witness &&
      (from !== "destination" ||
        canonicalJson(change) !== canonicalJson(witness))
    )
      invalidPlan();
    const relation = relationKey(change);
    bindGroup(relationsByTarget, change.targetId, relation);
    // Existing destination recordings are also evidence about their table.
    if (from === "destination")
      bindGroup(targetsByRelation, relation, change.targetId);
  }
  return { existing: targetsByRelation, witnessed: explicitGroups };
}

export function registerRecordingMoves(
  registry: Registry,
  ownedRow: (
    change: z.infer<typeof dataChange>,
    ctx: CommandContext,
    branch: string,
  ) => MovableRecording,
  participant: (
    ctx: CommandContext,
    rdb: string,
  ) => Promise<{ require_review: boolean }>,
) {
  registry.register(attestMovedRecordings, async (input, ctx) => {
    if (
      isAgentActor(ctx.actor) ||
      ctx.pluginSqlView ||
      ctx.actor.memberId !== input.expectedMemberId ||
      ctx.actor.workspaceId !== input.expectedWorkspaceId
    )
      invalidProof();
    if (input.source.branch === input.destination.branch) invalidPlan();
    const database = await participant(ctx, input.rdb);
    if (input.destination.branch === "original") {
      if (database.require_review)
        throw new CommandError(
          "review_required",
          "Use an Issue branch to make this change.",
          409,
        );
    } else {
      await requireRecordingIssue(ctx, input.destination.branch);
    }
    const final = positions(input);
    const groups = destinationGroups(ctx, input, final);
    const planHash = createHash("sha256")
      .update(canonicalJson(input))
      .digest("hex");
    const finalGroups = {
      source: new Map<string, string>(),
      destination: new Map(groups.existing),
    };
    const recordingProofs: Record<string, string> = {};
    for (const { from, change, proof } of input.recordings) {
      const row = ownedRow(change, ctx, input[from].branch);
      const position = final.get(row.id);
      if (
        !position ||
        position.version !== row.version ||
        Object.hasOwn(recordingProofs, row.id) ||
        (from === "destination" && position.side !== "destination")
      )
        invalidPlan();
      const runId = recordingRun(ctx, row, proof, input[from].branch);
      const branch = input[position.side].branch;
      if (!isRowChange(row) && !isColumnAdd(row)) {
        if (position.targetId !== row.targetId) invalidPlan();
        recordingProofs[row.id] = movedProof(
          ctx,
          runId,
          input.requestId,
          branch,
          planHash,
          { ...row, seq: position.seq },
        );
        continue;
      }
      const relation = relationKey(row);
      if (
        position.targetId !== row.targetId &&
        (from !== "source" ||
          position.side !== "destination" ||
          groups.witnessed.get(relation) !== position.targetId)
      )
        invalidPlan();
      bindGroup(finalGroups[position.side], relation, position.targetId);
      recordingProofs[row.id] = movedProof(
        ctx,
        runId,
        input.requestId,
        branch,
        planHash,
        { ...row, seq: position.seq, targetId: position.targetId },
      );
    }
    return { requestId: input.requestId, planHash, recordingProofs };
  });
}
