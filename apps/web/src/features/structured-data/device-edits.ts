import { dataChange } from "@work-system/protocol/data-pulls";
import type {
  deviceChangeScope,
  recordDeviceChanges as recordDeviceChangesInput,
} from "@work-system/protocol/device-data";
import { insertRow } from "@work-system/protocol/row-edits";
import { createTable } from "@work-system/protocol/table-create";
import { z } from "zod";
import type { ScreenProps, Session } from "../../feature";
import { historyAccessChanged } from "../../history-access.ts";
import { localCommand } from "../local/client.ts";
import { localDataChanged } from "../local/data-events.ts";
import { dataRequestId } from "../projects/data-apply.ts";

const snapshot = z.object({
  changes: z.array(dataChange),
  recordedRowNames: z.record(z.uuid(), z.string().min(1)).optional(),
  pendingApplies: z
    .array(
      z.object({
        requestId: z.uuidv7(),
        targetIds: z.array(z.uuidv7()),
      }),
    )
    .optional(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
});

import { type CreatedTableRef, sameCreatedTable } from "./created-table.ts";
export type Change = z.output<typeof dataChange>;
type Scope = z.output<typeof deviceChangeScope>;
export function deviceScope(
  session: Session,
  rdb: string,
  branch: string,
): Scope {
  return {
    rdb,
    branch,
    expectedMemberId: session.member.id,
    expectedWorkspaceId: session.workspace.id,
  };
}
export async function deviceSnapshot(
  scope: Scope,
  command: (
    name: "local.data.getChanges",
    input: Scope,
  ) => Promise<unknown> = localCommand,
) {
  return snapshot.parse(await command("local.data.getChanges", scope));
}
export function insertValues(
  columns: readonly {
    name: string;
    nullable?: boolean;
    defaultValue?: string;
  }[],
  fields: Record<string, string>,
) {
  const values: [string, string | null][] = [];
  for (const column of columns) {
    const input = Object.hasOwn(fields, column.name) ? fields[column.name] : "";
    if (input) values.push([column.name, input]);
    else if (column.nullable && column.defaultValue === undefined)
      values.push([column.name, null]);
  }
  return Object.fromEntries(values);
}
export async function prepareInsert(
  command: ScreenProps["command"],
  scope: Scope,
  table: { schema: string; table: string; createdTable?: CreatedTableRef },
  values: Record<string, string | null>,
) {
  const current = await deviceSnapshot(scope);
  const { changes } = await command(insertRow, {
    rdb: scope.rdb,
    branch: scope.branch,
    ...table,
    local_changes: current.changes,
    values,
  });
  if (
    table.createdTable &&
    !sameCreatedTable(table.createdTable, changes[0].createdTable)
  )
    throw new Error("The recorded table has changed.");
  return {
    ...scope,
    requestId: dataRequestId(),
    baseHash: current.hash,
    changes,
  };
}
export async function prepareTableCreate(
  command: ScreenProps["command"],
  scope: Scope,
  table: Pick<
    z.input<typeof createTable.input>,
    "schema" | "table" | "description" | "columns"
  >,
) {
  const current = await deviceSnapshot(scope);
  const { changes } = await command(createTable, {
    rdb: scope.rdb,
    branch: scope.branch,
    local_changes: current.changes,
    ...table,
  });
  return {
    ...scope,
    requestId: dataRequestId(),
    baseHash: current.hash,
    changes,
  };
}
export async function recordDeviceChanges(
  input: z.input<typeof recordDeviceChangesInput>,
) {
  const result = await localCommand("local.data.record", input);
  const recorded = z
    .object({ changeCount: z.int().nonnegative() })
    .parse(result);
  if (typeof window !== "undefined") {
    if (input.changes.some(({ op }) => op === "structure")) {
      window.dispatchEvent(new Event(historyAccessChanged));
    } else if (input.changes.length) {
      const { rdb, expectedMemberId, expectedWorkspaceId } = input;
      window.dispatchEvent(
        new CustomEvent(localDataChanged, {
          detail: { rdb, expectedMemberId, expectedWorkspaceId },
        }),
      );
    }
  }
  return recorded;
}
