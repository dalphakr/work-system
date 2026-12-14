import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Field, FieldLabel } from "@work-system/ui/components/ui/field";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { useId } from "react";
import { MembersCombobox, type ProjectMemberOption } from "./members-combobox";

export type AddMembersDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  projectName: string;
  /** Workspace members outside the project. Those without GitHub can't be picked (PJ-08). */
  options: ProjectMemberOption[];
  value: string[];
  onValueChange?: (memberIds: string[]) => void;
  adding?: boolean;
  onAdd?: () => void;
  onCancel?: () => void;
};

/** Add members of Project settings. Invited members join right away (PJ-12). */
export function AddMembersDialog({
  open,
  onOpenChange,
  projectName,
  options,
  value,
  onValueChange,
  adding = false,
  onAdd,
  onCancel,
}: AddMembersDialogProps) {
  const inputId = useId();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="add-members-dialog" className="sm:max-w-120">
        <DialogHeader>
          <DialogTitle>Add members to {projectName}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel htmlFor={inputId}>Members</FieldLabel>
            <MembersCombobox
              inputId={inputId}
              options={options}
              value={value}
              onValueChange={(memberIds) => onValueChange?.(memberIds)}
            />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={value.length === 0 || adding} onClick={onAdd}>
            {adding ? (
              <>
                <Spinner />
                Adding
              </>
            ) : (
              "Add members"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
