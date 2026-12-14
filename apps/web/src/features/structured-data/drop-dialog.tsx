import { alterTable } from "@work-system/protocol/table-column-add";
import { calculatedColumnDrop } from "@work-system/protocol/table-column-drop";
import { dropTable } from "@work-system/protocol/table-drop";
import {
  StructureChangeDialog,
  type StructureDialogScope,
} from "./structure-change-dialog";
export function DropDialog({
  column,
  ...scope
}: StructureDialogScope & { column?: string }) {
  const { p, rdb, branch, schema, table } = scope;
  const kind = column === undefined ? "table" : "column";
  // 08 DE-14: Original with Require review off applies without a pull request.
  const original = branch === "original";
  return (
    <StructureChangeDialog
      {...scope}
      title={`Delete ${kind} ${column ?? table}?`}
      action={`Delete ${kind}`}
      destructive
      description={
        <>
          Record the deletion of {schema}.{table}
          {column === undefined ? "" : `.${column}`}{" "}
          {original ? "in your local changes" : "in this issue’s local changes"}
          .{" "}
          {column === undefined
            ? "The table and its rows"
            : "The column and its values"}{" "}
          {original
            ? "will be removed when you apply the changes."
            : "will be removed when the pull request is merged."}
        </>
      }
      calculate={async (local_changes) => {
        const input = {
          rdb,
          branch,
          schema,
          table,
          local_changes,
          includeTargetId: true as const,
        };
        if (column === undefined)
          return (
            await p.command(dropTable, {
              ...input,
              ...(rdb !== "workspace" &&
                rdb !== p.session.workspace.id && {
                  includeTableIndexes: true as const,
                }),
            })
          ).changes;
        const result = await p.command(alterTable, {
          ...input,
          dropColumn: column,
        });
        return [calculatedColumnDrop.parse(result.changes[0])];
      }}
    />
  );
}
