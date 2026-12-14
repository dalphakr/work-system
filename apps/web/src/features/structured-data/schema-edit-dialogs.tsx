import { dropSchema, renameSchema } from "@work-system/protocol/schema-edit";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { useId, useState } from "react";
import {
  StructureChangeDialog,
  type StructureDialogScope,
} from "./structure-change-dialog";

type SchemaDialogScope = Omit<StructureDialogScope, "table" | "saved">;

export function RenameSchemaDialog({
  saved,
  ...scope
}: SchemaDialogScope & { saved: (name: string) => void }) {
  const id = useId();
  const [value, setValue] = useState(scope.schema);
  const name = value.trim();
  // 08 DE-14: Original with Require review off applies without a pull request.
  const original = scope.branch === "original";
  return (
    <StructureChangeDialog
      {...scope}
      saved={() => saved(name)}
      title={`Rename schema ${scope.schema}`}
      description={
        original
          ? "Record the new name in your local changes. The schema is renamed when you apply the changes."
          : "Record the new name on the current data branch. The schema is renamed when the pull request is merged."
      }
      action="Rename schema"
      valid={!!name && name !== scope.schema}
      calculate={async (local_changes) =>
        (
          await scope.p.command(renameSchema, {
            rdb: scope.rdb,
            branch: scope.branch,
            local_changes,
            schema: scope.schema,
            newName: name,
            includeTargetId: true,
          })
        ).changes
      }
    >
      {(error) => (
        <Field data-invalid={!!error}>
          <FieldLabel htmlFor={id}>Schema name</FieldLabel>
          <Input
            id={id}
            value={value}
            aria-invalid={!!error}
            onChange={(e) => setValue(e.target.value)}
          />
          {error && <FieldError>{error}</FieldError>}
        </Field>
      )}
    </StructureChangeDialog>
  );
}

// DE-08: deleting a schema deletes its tables. The irreversible change is
// confirmed by name when it is applied, or by the pull request review.
export function DeleteSchemaDialog({
  saved,
  ...scope
}: SchemaDialogScope & { saved: () => void }) {
  const original = scope.branch === "original";
  return (
    <StructureChangeDialog
      {...scope}
      saved={saved}
      title={`Delete schema ${scope.schema}?`}
      action="Delete schema"
      destructive
      description={
        original ? (
          <>
            Record the deletion of {scope.schema} in your local changes. The
            schema and all of its tables and rows will be removed when you apply
            the changes.
          </>
        ) : (
          <>
            Record the deletion of {scope.schema} in this issue’s local changes.
            The schema and all of its tables and rows will be removed when the
            pull request is merged.
          </>
        )
      }
      calculate={async (local_changes) =>
        (
          await scope.p.command(dropSchema, {
            rdb: scope.rdb,
            branch: scope.branch,
            local_changes,
            schema: scope.schema,
            includeTargetId: true,
            includeTableIndexes: true,
          })
        ).changes
      }
    />
  );
}
