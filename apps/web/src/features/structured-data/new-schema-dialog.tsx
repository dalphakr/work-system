import { createSchema } from "@work-system/protocol/schema-create";
import { Field, FieldLabel } from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { useId, useState } from "react";
import {
  StructureChangeDialog,
  type StructureDialogScope,
} from "./structure-change-dialog";

export function NewSchemaDialog({
  saved,
  ...scope
}: Omit<StructureDialogScope, "schema" | "table" | "saved"> & {
  saved: (name: string) => void;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const name = value.trim();
  return (
    <StructureChangeDialog
      {...scope}
      saved={() => saved(name)}
      title="New schema"
      description="Record a new schema on the current data branch."
      action="Create schema"
      valid={!!name}
      calculate={async (local_changes) =>
        (
          await scope.p.command(createSchema, {
            rdb: scope.rdb,
            branch: scope.branch,
            local_changes,
            schema: name,
          })
        ).changes
      }
    >
      <Field>
        <FieldLabel htmlFor={id}>Schema name</FieldLabel>
        <Input
          id={id}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </Field>
    </StructureChangeDialog>
  );
}
