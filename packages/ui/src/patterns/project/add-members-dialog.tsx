import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { useId } from "react";
import { MembersCombobox, type ProjectMemberOption } from "./members-combobox";

export type AddMembersDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  projectName: string;
  /** Available agents and workspace members. Only people need GitHub (PJ-08). */
  options: ProjectMemberOption[];
  value: string[];
  onValueChange?: (memberIds: string[]) => void;
  adding?: boolean;
  error?: string;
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
  error,
  onAdd,
  onCancel,
}: AddMembersDialogProps) {
  const inputId = useId();
  return (
    <Dialog open={open} onOpenChange={adding ? undefined : onOpenChange}>
      <DialogContent
        data-slot="add-members-dialog"
        className="sm:max-w-120"
        showCloseButton={!adding}
      >
        <DialogHeader>
          <DialogTitle>Add members to {projectName}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel htmlFor={inputId}>Members</FieldLabel>
            <MembersCombobox
              inputId={inputId}
              disabled={adding}
              options={options}
              value={value}
              onValueChange={(memberIds) => onValueChange?.(memberIds)}
            />
            {error && (
              <FieldError className="wrap-anywhere">{error}</FieldError>
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={adding}>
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
