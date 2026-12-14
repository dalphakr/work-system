import type {
  OriginalRowsPage,
  OriginalTableDescription,
} from "@work-system/protocol/rdb-structure";
import type {
  DataRow,
  WorkSystemReference,
} from "@work-system/ui/patterns/structured-data/structured-data-types";

import { productTables } from "./location.ts";

const referenceKinds = [
  "member",
  "project",
  "channel",
  "thread",
  "issue",
] as const;
export function productReferenceColumns(detail: OriginalTableDescription) {
  const columns = new Map<string, WorkSystemReference["kind"]>();
  for (const fk of detail.constraints) {
    const target = fk.references;
    if (
      target?.schema !== "work_system" ||
      target.columns.length !== 1 ||
      target.columns[0] !== "id"
    )
      continue;
    const kind = referenceKinds.find(
      (kind) => productTables[kind] === target.table,
    );
    if (kind && fk.columns[0]) columns.set(fk.columns[0], kind);
  }
  return columns;
}
export function displayRows(
  rows: OriginalRowsPage["rows"],
  columns: ReturnType<typeof productReferenceColumns>,
): DataRow[] | undefined {
  const result: DataRow[] = [];
  for (const [index, row] of rows.entries()) {
    const values: DataRow["values"] = { ...row.values };
    const metadata = row.references;
    for (const [column, kind] of columns) {
      const raw = row.values[column];
      if (raw === null) continue;
      const ref = metadata?.[column];
      if (
        !ref ||
        (ref.state === "visible" && (ref.id !== raw || ref.kind !== kind))
      )
        return;
      values[column] = {
        reference:
          ref.state === "visible"
            ? {
                kind,
                label: ref.label,
                access: "visible",
                avatarUrl: ref.avatarSrc ?? undefined,
              }
            : { kind, label: "", access: ref.state },
      };
    }
    result.push({
      key: String(index),
      values,
      threadCount: row.thread_count,
      canAnchor: !!row.row_anchor,
      ...(row.branch_status === "added" || row.branch_status === "deleted"
        ? { branchStatus: row.branch_status }
        : {}),
      ...(row.original_values && { originalValues: row.original_values }),
    });
  }
  return result;
}
