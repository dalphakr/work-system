import {
  isRowChange,
  type RowChange,
} from "@work-system/protocol/fold-row-change";
import {
  type calculatedChange,
  sqlCell,
} from "@work-system/protocol/row-edits";
import type { DataDiffProps } from "@work-system/ui/patterns/structured-data/data-diff";
import type { z } from "zod";
import { isIPad } from "../../ipad/platform.ts";
import type { Change } from "./device-edits";

export function rowDiffs(changes: Change[], databaseName: string) {
  return groupDiffs(
    changes.map((row) => {
      if (!isRowChange(row))
        throw new Error("This change cannot be displayed yet.");
      return {
        row,
        key: row.id,
        targetId: row.targetId,
        legacyKey: row.primaryKey,
        legacyNewKey: row.op === "update" ? row.newPrimaryKey : undefined,
      };
    }),
    databaseName,
  );
}

type CalculatedRow = z.output<typeof calculatedChange>;

export function calculatedRowDiffs(
  changes: CalculatedRow[],
  databaseName: string,
) {
  return groupDiffs(
    changes.map((row, index) => ({
      row,
      key: String(index),
      targetId: JSON.stringify([
        row.schemaName,
        row.tableName,
        row.relationOid,
      ]),
    })),
    databaseName,
  );
}

// Older recorded PRs can carry plain JSON under a legacy key. Display those
// values without inferring a database type or changing the submitted snapshot.
// Current row keys and calculated edits still require typed SQL cells.
function displayCell(value: unknown, legacy: boolean) {
  if (!legacy) return sqlCell.parse(value);
  const typed = sqlCell.safeParse(value);
  if (typed.success) return typed.data;
  return {
    type: "",
    text:
      value === null || typeof value === "string"
        ? value
        : JSON.stringify(value),
  };
}

function groupDiffs(
  changes: {
    row: RowChange | CalculatedRow;
    key: string;
    targetId: string;
    legacyKey?: RowChange["primaryKey"];
    legacyNewKey?: RowChange["primaryKey"];
  }[],
  databaseName: string,
) {
  const groups = new Map<string, DataDiffProps>();
  for (const {
    row: change,
    key,
    targetId,
    legacyKey,
    legacyNewKey,
  } of changes) {
    let group = groups.get(targetId);
    if (!group) {
      group = {
        target: {
          id: targetId,
          kind: "table",
          name: change.tableName,
          schemaName: change.schemaName,
          databaseName,
          counts: { added: 0, modified: 0, deleted: 0 },
        },
        rows: [],
        columns: [],
      };
      groups.set(targetId, group);
    }
    const op =
      change.op === "insert"
        ? "added"
        : change.op === "update"
          ? "modified"
          : "deleted";
    group.target.counts[op]++;
    const rowKey = change.rowKey;
    const legacy = isIPad() && !rowKey && "id" in change;
    const identityColumns =
      rowKey?.columns.map(({ name }) => name) ?? Object.keys(legacyKey ?? {});
    const primaryKey =
      !rowKey || rowKey.kind === "primary" ? identityColumns : [];
    const oldKey = rowKey && "oldValues" in rowKey ? rowKey.oldValues : [];
    const newKey = rowKey && "newValues" in rowKey ? rowKey.newValues : oldKey;
    const keyCells = Object.fromEntries(
      identityColumns.map((name, i) => [
        name,
        newKey[i] ?? legacyNewKey?.[name] ?? legacyKey?.[name],
      ]),
    );
    const rowCells = change.op === "delete" ? change.before : change.after;
    const values = Object.fromEntries(
      Object.entries({ ...keyCells, ...rowCells }).map(([name, v]) => {
        const cell = displayCell(v, legacy);
        const column = group.columns?.find((c) => c.name === name);
        if (column) column.primaryKey ||= primaryKey.includes(name);
        else
          group.columns?.push({
            name,
            type: cell.type,
            kind: "text",
            primaryKey: primaryKey.includes(name),
          });
        return [name, cell.text];
      }),
    );
    let previousValues: Record<string, string | null> | undefined;
    if (change.op === "update") {
      const previousCells = {
        ...Object.fromEntries(
          identityColumns.map((name, i) => [
            name,
            oldKey[i] ?? legacyKey?.[name],
          ]),
        ),
        ...change.before,
      };
      previousValues = Object.fromEntries(
        Object.keys(values).flatMap((name) => {
          if (!Object.hasOwn(previousCells, name)) return [];
          const prior = displayCell(previousCells[name], legacy).text;
          return prior === values[name] ? [] : [[name, prior]];
        }),
      );
    }
    group.rows?.push({
      key,
      change: op,
      values,
      previousValues,
      identityColumns,
    });
  }
  return [...groups.values()];
}
