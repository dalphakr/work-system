import { canonicalJson } from "@work-system/protocol/canonical-json";
import { attestRecordedChange } from "@work-system/protocol/data-apply";
import { dataBranchCommands } from "@work-system/protocol/data-branches";
import {
  executeData,
  executeProofCalculation,
} from "@work-system/protocol/data-execute";
import {
  deleteEntity,
  linkEntity,
  saveEntity,
  unlinkEntity,
} from "@work-system/protocol/entities";
import {
  deleteMetricView,
  saveMetricView,
} from "@work-system/protocol/metrics";
import { issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import {
  beginRowEdit,
  deleteRow,
  insertRow,
  revertHistoryWithTableDrops,
  updateRow,
} from "@work-system/protocol/row-edits";
import { createSchema } from "@work-system/protocol/schema-create";
import { dropSchema, renameSchema } from "@work-system/protocol/schema-edit";
import {
  addColumnInput,
  alterTable,
  columnAddPreview,
} from "@work-system/protocol/table-column-add";
import { alterColumnInput } from "@work-system/protocol/table-column-alter";
import {
  dropColumnInput,
  narrowColumnInput,
} from "@work-system/protocol/table-column-drop";
import { setTableComment } from "@work-system/protocol/table-comment";
import {
  createTable,
  recordedCalculation,
} from "@work-system/protocol/table-create";
import { dropTable } from "@work-system/protocol/table-drop";
import { createIndex, dropIndex } from "@work-system/protocol/table-index";
import { renameColumn, renameTable } from "@work-system/protocol/table-rename";
import { z } from "zod";
import { forgetDataRead, rememberIssue } from "./data-read-access.ts";
import {
  deviceChangeSnapshot,
  deviceDataChanges,
  isNewTableChange,
} from "./device-data-changes.ts";
import { LocalError, toolInput } from "./http.ts";
import { disconnected } from "./plugins/device-cache.ts";
import { postId } from "./post-id.ts";
import type { PrivateStore } from "./private-store.ts";

const address = insertRow.input.pick({
  rdb: true,
  schema: true,
  table: true,
  branch: true,
});
const selected = {
  relationOid: beginRowEdit.input.shape.relationOid.unwrap(),
  row_key: beginRowEdit.input.shape.row_key,
};
const insert = address.extend(
  insertRow.input.pick({ values: true, createdTable: true }).shape,
);
const remove = address.extend(selected);
const update = remove.extend({ values: insert.shape.values });
const newTableInput = createTable.input.omit({
  local_changes: true,
  recordingRunId: true,
});
const calculationOnly = { local_changes: true, recordingRunId: true } as const;
const serverOnly = { ...calculationOnly, includeTargetId: true } as const;
// table.alter takes one column change: add, rename, alter, drop, or narrow
// a column while keeping its values. The server checks the combination.
const columnInput = addColumnInput.omit(serverOnly).extend({
  addColumn: addColumnInput.shape.addColumn.optional(),
  column: renameColumn.input.shape.column.optional(),
  newName: renameColumn.input.shape.newName.optional(),
  alterColumn: alterColumnInput.shape.alterColumn.optional(),
  dropColumn: dropColumnInput.shape.dropColumn.optional(),
  retainValues: narrowColumnInput.shape.retainValues.optional(),
});
const dropOnly = { ...serverOnly, includeTableIndexes: true } as const;
const revertInput = revertHistoryWithTableDrops.input
  .pick({ id: true, branch: true })
  .extend({ rdb: address.shape.rdb });
// 08 DA-04: the server calculates each structure change and proves it for
// this run. Options match what the Structured Data screens send.
const structureCommands = new Map<
  string,
  { command: string; options: Record<string, true> }
>([
  ["schema_create", { command: createSchema.name, options: {} }],
  [
    "schema_rename",
    { command: renameSchema.name, options: { includeTargetId: true } },
  ],
  [
    "schema_drop",
    {
      command: dropSchema.name,
      options: { includeTargetId: true, includeTableIndexes: true },
    },
  ],
  [
    "table_rename",
    { command: renameTable.name, options: { includeTargetId: true } },
  ],
  [
    "table_alter",
    { command: alterTable.name, options: { includeTargetId: true } },
  ],
  [
    "table_drop",
    {
      command: dropTable.name,
      options: { includeTargetId: true, includeTableIndexes: true },
    },
  ],
  [
    "index_create",
    { command: createIndex.name, options: { includeTargetId: true } },
  ],
  [
    "index_drop",
    { command: dropIndex.name, options: { includeTargetId: true } },
  ],
  ["comment_set", { command: setTableComment.name, options: {} }],
  [
    "dataHistory_revert",
    {
      command: revertHistoryWithTableDrops.name,
      options: {
        includeColumnDrops: true,
        includeRetainedTypeChanges: true,
        includeTableDrops: true,
        includeTableIndexes: true,
      },
    },
  ],
]);
// Every structure command answers with changes and their proofs. A History
// revert also lists the History changes it could not reverse.
const structurePreview = z.object({
  changes: z.array(
    z.looseObject({
      op: z.string(),
      schemaName: z.string().optional(),
      tableName: z.string().optional(),
    }),
  ),
  calculationProofs: z.array(z.string().nullable()).optional(),
  conflicts: z.array(z.uuid()).optional(),
});
const executeInput = executeData.input.pick({
  rdb: true,
  branch: true,
  sql: true,
});
const entitySaveInput = saveEntity.input.omit({
  local_changes: true,
  includeManualLinks: true,
  recordingRunId: true,
});
const entityLinkInput = linkEntity.input.omit({
  local_changes: true,
  recordingRunId: true,
});
const entityDeleteInput = deleteEntity.input.omit({
  local_changes: true,
  recordingRunId: true,
});
const entityCommands = new Map<string, string>([
  ["entity_save", saveEntity.name],
  ["entity_delete", deleteEntity.name],
  ["entity_link", linkEntity.name],
  ["entity_unlink", unlinkEntity.name],
]);
const metricViewDeleteInput = deleteMetricView.input.omit({
  local_changes: true,
  includeTargetId: true,
  recordingRunId: true,
});
const metricViewSaveInput = metricViewDeleteInput.extend({
  yaml: saveMetricView.input.shape.yaml,
});
const metricViewCommands = new Map<string, string>([
  ["metric_view_save", saveMetricView.name],
  ["metric_view_delete", deleteMetricView.name],
]);
export const recordingBranchInput = address
  .pick({ rdb: true, branch: true })
  .partial({ branch: true });
const operations = [
  {
    name: "table_alter",
    input: columnInput,
    subject:
      "Proposes one column change on an existing table: add a column (addColumn), rename one (column and newName), change its default, nullability or type (column and alterColumn), drop one (dropColumn), or narrow its type keeping its values (column, alterColumn.type and retainValues)",
  },
  {
    name: "data_execute",
    input: executeInput,
    subject:
      "Records the row and structure changes of supported SQL statements (INSERT, UPDATE, DELETE, TRUNCATE, and table, schema, index, comment and view DDL)",
  },
  { name: "row_insert", input: insert, subject: "Adds a row" },
  { name: "row_update", input: update, subject: "Updates a row" },
  { name: "row_delete", input: remove, subject: "Deletes a row" },
  {
    name: "table_create",
    input: newTableInput,
    subject: "Proposes a new table",
  },
  {
    name: "table_rename",
    input: renameTable.input.omit(serverOnly),
    subject: "Proposes a new name for an existing table",
  },
  {
    name: "table_drop",
    input: dropTable.input.omit(dropOnly),
    subject:
      "Proposes removing an existing table and keeps its rows for a revert",
  },
  {
    name: "schema_create",
    input: createSchema.input.omit(calculationOnly),
    subject: "Proposes a new schema",
  },
  {
    name: "schema_rename",
    input: renameSchema.input.omit(serverOnly),
    subject: "Proposes a new name for an existing schema",
  },
  {
    name: "schema_drop",
    input: dropSchema.input.omit(dropOnly),
    subject:
      "Proposes removing a schema with its tables and keeps their rows for a revert",
  },
  {
    name: "index_create",
    input: createIndex.input.omit(serverOnly),
    subject: "Proposes a non-unique index on existing table columns",
  },
  {
    name: "index_drop",
    input: dropIndex.input.omit(serverOnly),
    subject: "Proposes removing an independent table index",
  },
  {
    name: "comment_set",
    input: setTableComment.input.omit(calculationOnly),
    subject:
      "Proposes a description for an existing table or column (null clears it)",
  },
  {
    name: "dataHistory_revert",
    input: revertInput,
    subject:
      "Records the reverse changes of an applied History entry, except those later edits conflict with",
  },
  {
    name: "entity_save",
    input: entitySaveInput,
    subject: "Adds or edits an Entity definition",
  },
  {
    name: "entity_delete",
    input: entityDeleteInput,
    subject: "Removes an Entity definition",
  },
  {
    name: "entity_link",
    input: entityLinkInput,
    subject: "Links table columns to an Entity key",
  },
  {
    name: "entity_unlink",
    input: entityLinkInput,
    subject: "Removes a manual Entity link",
  },
  {
    name: "metric_view_save",
    input: metricViewSaveInput,
    subject: "Adds or edits a Metric View definition",
  },
  {
    name: "metric_view_delete",
    input: metricViewDeleteInput,
    subject: "Removes a Metric View definition",
  },
];
export const recordingTools = operations.map(({ name, input, subject }) => ({
  name,
  description:
    subject +
    " in the selected Original or Issue branch on this device. Only the owner sees the edit until it is applied or uploaded.",
  inputSchema: z.toJSONSchema(
    z.strictObject({ ...input.shape, branch: address.shape.branch.optional() }),
    { io: "input" },
  ),
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
  },
}));
export async function recordRunChange(
  store: PrivateStore,
  registration: { memberId: string; workspaceId: string },
  recorder: { agentId: string; runId: string },
  name: string,
  input: unknown,
  human: (
    name: string,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>,
  delegated: (
    name: string,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>,
  signal: AbortSignal,
) {
  const op = operations.find((op) => op.name === name);
  if (!op)
    throw new LocalError("not_found", "Unknown recording operation.", 404);
  const fields = toolInput(op.input, input);
  const { workspaceId, memberId } = registration;
  let rdbId = workspaceId;
  if (fields.rdb !== "workspace" && fields.rdb !== workspaceId) {
    if (
      !metricViewCommands.has(name) &&
      !(structureCommands.has(name) && name !== "dataHistory_revert") &&
      name !== "table_create" &&
      name !== "row_insert" &&
      name !== "row_update" &&
      name !== "row_delete" &&
      name !== "data_execute"
    )
      throw new LocalError("not_found", "Database not found.", 404);
    const { rdbs } = rdbCommands.list.output.parse(
      await human(rdbCommands.list.name, { includeExternal: true }, signal),
    );
    const target = rdbs.find(
      (entry) => entry.id === fields.rdb || entry.name === fields.rdb,
    );
    if (!target?.my_role) {
      const denied = target?.id ?? z.uuid().safeParse(fields.rdb).data;
      if (denied) forgetDataRead(store.db, memberId, denied);
      if (!target)
        throw new LocalError("not_found", "Database not found.", 404);
      throw new LocalError("forbidden", "Join the database first.", 403);
    }
    rdbId = target.id;
  }
  const scope = {
    expectedMemberId: memberId,
    expectedWorkspaceId: workspaceId,
    rdb: rdbId,
    branch: fields.branch,
  };
  const view = deviceChangeSnapshot(store.db, scope);
  const base = { ...fields, rdb: rdbId, local_changes: view.changes };
  let calculationProof: string | undefined;
  // 08 DA-04. data.execute proves each structure change of its batch.
  const executeProofs = new Map<string, string>();
  // Proofs of structure commands, by the calculation each one proves.
  const calculationProofs = new Map<string, string>();
  let revertConflicts: string[] | undefined;
  async function calculate() {
    if (name === "data_execute") {
      const result = executeData.output.parse(
        await human(
          executeData.name,
          { ...base, query_id: postId(), recordingRunId: recorder.runId },
          signal,
        ),
      );
      // A replacement batch must never record just its additions.
      if (result.discards?.length)
        throw new LocalError(
          "forbidden",
          "Agents cannot discard device changes.",
          403,
        );
      result.changes.forEach((change, i) => {
        const proof = result.calculationProofs?.[i];
        if (proof)
          executeProofs.set(
            canonicalJson(executeProofCalculation(change)),
            proof,
          );
      });
      return result;
    }
    const structure = structureCommands.get(name);
    if (structure && !("addColumn" in fields && fields.addColumn)) {
      // A History revert names its entry and no RDB.
      const target =
        name === "dataHistory_revert"
          ? {
              ...revertInput.omit({ rdb: true }).strip().parse(fields),
              local_changes: view.changes,
            }
          : base;
      const preview = structurePreview.parse(
        await human(
          structure.command,
          { ...target, ...structure.options, recordingRunId: recorder.runId },
          signal,
        ),
      );
      for (const [index, change] of preview.changes.entries()) {
        const proof = preview.calculationProofs?.[index];
        if (proof)
          calculationProofs.set(
            canonicalJson(recordedCalculation(change)),
            proof,
          );
        else if (change.op === "structure" || change.op === "metric_view")
          throw new LocalError(
            "unavailable",
            "The server cannot verify this structure change.",
            503,
          );
      }
      revertConflicts = preview.conflicts;
      return preview;
    }
    if (name === "table_alter" || name === "table_create") {
      const addColumn = name === "table_alter";
      const response = await human(
        addColumn ? alterTable.name : createTable.name,
        {
          ...base,
          ...(addColumn && { includeTargetId: true }),
          recordingRunId: recorder.runId,
        },
        signal,
      );
      const preview = addColumn
        ? columnAddPreview.parse(response)
        : createTable.output.parse(response);
      if (!preview.calculationProof)
        throw new LocalError(
          "unavailable",
          "The server cannot verify this table proposal.",
          503,
        );
      calculationProof = preview.calculationProof;
      return preview;
    }
    const entityCommand = entityCommands.get(name);
    if (entityCommand) {
      const response = await human(
        entityCommand,
        {
          ...base,
          ...(name === "entity_save" && { includeManualLinks: true }),
          recordingRunId: recorder.runId,
        },
        signal,
      );
      const preview =
        name === "entity_delete"
          ? deleteEntity.output.parse(response)
          : saveEntity.output.parse(response);
      if (preview.changes.length && !preview.calculationProof)
        throw new LocalError(
          "unavailable",
          "The server cannot verify this Entity edit.",
          503,
        );
      calculationProof = preview.calculationProof;
      return preview;
    }
    const metricViewCommand = metricViewCommands.get(name);
    if (metricViewCommand) {
      const preview = saveMetricView.output.parse(
        await human(
          metricViewCommand,
          { ...base, includeTargetId: true, recordingRunId: recorder.runId },
          signal,
        ),
      );
      if (preview.changes.length && !preview.calculationProof)
        throw new LocalError(
          "unavailable",
          "The server cannot verify this Metric View edit.",
          503,
        );
      calculationProof = preview.calculationProof;
      return preview;
    }
    if (name === "row_insert") {
      const { schema, table } = address.strip().parse(fields);
      const proposal =
        fields.branch !== "original" &&
        view.changes.find(
          (c) =>
            isNewTableChange(c) &&
            c.schemaName === schema &&
            c.tableName === table,
        );
      const createdTable =
        ("createdTable" in fields && fields.createdTable) ||
        (proposal && {
          id: proposal.id,
          version: proposal.version,
          targetId: proposal.targetId,
        });
      return insertRow.output.parse(
        await human(
          insertRow.name,
          {
            ...base,
            ...(createdTable && { createdTable }),
          },
          signal,
        ),
      );
    }
    const { schema, table } = address.strip().parse(fields);
    const selector = toolInput(z.object(selected), input);
    const selection = {
      rdb: rdbId,
      schema,
      table,
      branch: fields.branch,
      ...selector,
      local_changes: view.changes,
    };
    const { conflicts, ...identity } = beginRowEdit.output.parse(
      await human(beginRowEdit.name, selection, signal),
    );
    // The server verifies the observed row and key again while calculating the edit.
    if (name === "row_update")
      return updateRow.output.parse(
        await human(
          updateRow.name,
          {
            ...selection,
            ...identity,
            values: toolInput(update, input).values,
          },
          signal,
        ),
      );
    return deleteRow.output.parse(
      await human(deleteRow.name, { ...selection, ...identity }, signal),
    );
  }
  try {
    const result = await calculate();
    signal.throwIfAborted();
    if (!result.changes.length)
      return { changeCount: view.changes.length, conflicts: revertConflicts };
    const recorded = await deviceDataChanges(
      store,
      memberId,
      workspaceId,
      "local.data.record",
      {
        ...scope,
        requestId: postId(),
        baseHash: view.hash,
        changes: result.changes,
      },
      {
        id: recorder.agentId,
        recordRowCount: (schema, table, count) => {
          store.db
            .prepare(
              "INSERT INTO run_row_log(request_id,run_id,rdb_id,branch,schema_name,table_name,row_count) VALUES(?,?,?,?,?,?,?)",
            )
            .run(
              postId(),
              recorder.runId,
              rdbId,
              fields.branch,
              schema,
              table,
              count,
            );
        },
        signal,
        attest: async (change) => {
          let changeProof = calculationProof;
          if (name === "data_execute" && change.op === "structure")
            changeProof = executeProofs.get(
              canonicalJson(executeProofCalculation(change)),
            );
          else if (change.op === "structure" || change.op === "metric_view")
            changeProof =
              calculationProofs.get(
                canonicalJson(recordedCalculation(change)),
              ) ?? calculationProof;
          const { proof } = attestRecordedChange.output.parse(
            await delegated(
              attestRecordedChange.name,
              {
                change,
                ...(changeProof && { calculationProof: changeProof }),
                ...(fields.branch !== "original" && { branch: fields.branch }),
              },
              signal,
            ),
          );
          const header =
            fields.branch === "original"
              ? `${recorder.runId}.`
              : ["issue1", recorder.runId, fields.branch, ""].join(".");
          if (!proof.startsWith(header))
            throw new LocalError(
              "conflict",
              "The server did not attest this run and data branch.",
              409,
            );
          if (
            fields.branch !== "original" &&
            !store.db
              .prepare("SELECT 1 FROM data_checkout_issues WHERE branch=?")
              .get(fields.branch)
          ) {
            // The attestation proves the Issue UUID; only the project owns its Git branch name.
            try {
              const issue = issueCommands.get.output
                .pick({ projectId: true, threadId: true, branch: true })
                .parse(
                  await human(
                    issueCommands.get.name,
                    { threadId: fields.branch },
                    signal,
                  ),
                );
              signal.throwIfAborted();
              if (issue.threadId !== fields.branch)
                throw new LocalError("conflict", "The Issue has changed.", 409);
              rememberIssue(store.db, issue);
            } catch (error) {
              if (!disconnected(error)) throw error;
            }
          }
          return proof;
        },
      },
      async (params) => {
        const result = await human(
          dataBranchCommands.verifyCreatedTables.name,
          params,
          signal,
        );
        signal.throwIfAborted();
        return result;
      },
    );
    return { ...recorded, conflicts: revertConflicts };
  } catch (error) {
    if (
      !signal.aborted &&
      error instanceof LocalError &&
      [403, 404].includes(error.status)
    ) {
      forgetDataRead(store.db, memberId, rdbId, fields.branch);
      // A recording command also fails when RDB membership is lost. Distinguish
      // that from loss of one Issue before accepting offline reads elsewhere.
      try {
        const { rdbs } = rdbCommands.list.output.parse(
          await human(
            rdbCommands.list.name,
            rdbId === workspaceId ? {} : { includeExternal: true },
            signal,
          ),
        );
        if (!rdbs.some((r) => r.id === rdbId && r.my_role !== null))
          forgetDataRead(store.db, memberId, rdbId);
      } catch {
        if (!signal.aborted) forgetDataRead(store.db, memberId, rdbId);
      }
    }
    throw error;
  }
}
