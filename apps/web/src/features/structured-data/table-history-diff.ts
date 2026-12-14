import { isRowChange } from "@work-system/protocol/fold-row-change";
import {
  dataPullDiffs,
  isTableCreateChange,
  isTableStructureEdit,
} from "../projects/data-pull-diff.ts";
import type { Change } from "./device-edits.ts";

export function tableHistoryDiffs(changes: Change[], databaseName: string) {
  return dataPullDiffs(
    changes.filter(
      (change) =>
        isRowChange(change) ||
        isTableCreateChange(change) ||
        isTableStructureEdit(change),
    ),
    databaseName,
  );
}
