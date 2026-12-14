import { createIndex, dropIndex } from "@work-system/protocol/table-index";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import { Field, FieldLabel } from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { useId, useState } from "react";
import {
  StructureChangeDialog,
  type StructureDialogScope,
} from "./structure-change-dialog";

export function IndexDialog({
  columns,
  drop,
  ...scope
}: StructureDialogScope & {
  columns: string[];
  drop?: { name: string; columns: string[] };
}) {
  const id = useId();
  const [name, setName] = useState(""),
    [selected, setSelected] = useState<string[]>([]);
  const { p, rdb, branch, schema, table } = scope;
  return (
    <StructureChangeDialog
      {...scope}
      title={drop ? `Delete index ${drop.name}?` : "Create index"}
      action={drop ? "Delete index" : "Create index"}
      destructive={!!drop}
      description={
        drop
          ? `Remove the index on ${schema}.${table} (${drop.columns.join(", ")}). The original index stays in place until merge.`
          : `Create a non-unique B-tree index on ${schema}.${table}. Select columns in index order.`
      }
      valid={!!drop || (!!name.trim() && selected.length > 0)}
      calculate={async (local_changes) => {
        const input = {
          rdb,
          branch,
          schema,
          table,
          local_changes,
          includeTargetId: true as const,
        };
        return drop
          ? (await p.command(dropIndex, { ...input, index: drop.name })).changes
          : (
              await p.command(createIndex, {
                ...input,
                index: name.trim(),
                columns: selected,
              })
            ).changes;
      }}
    >
      {!drop && (
        <>
          <Field>
            <FieldLabel htmlFor={id}>Index name</FieldLabel>
            <Input
              id={id}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <fieldset className="max-h-60 space-y-2 overflow-y-auto">
            <legend className="mb-2 text-sm font-medium">Columns</legend>
            {columns.map((c) => (
              <FieldLabel key={c} className="flex items-center gap-2">
                <Checkbox
                  aria-label={c}
                  checked={selected.includes(c)}
                  disabled={!selected.includes(c) && selected.length >= 32}
                  onCheckedChange={(checked) =>
                    setSelected((prior) =>
                      checked
                        ? [...prior, c]
                        : prior.filter((name) => name !== c),
                    )
                  }
                />
                {c}
              </FieldLabel>
            ))}
          </fieldset>
          {selected.length > 0 && (
            <p className="wrap-anywhere text-sm">
              Index order: {selected.join(", ")}
            </p>
          )}
        </>
      )}
    </StructureChangeDialog>
  );
}
