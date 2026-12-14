import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Field, FieldLabel } from "@work-system/ui/components/ui/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { ChangedFileItem } from "@work-system/ui/patterns/pr/changed-files";
import type { ChangedFile } from "@work-system/ui/patterns/pr/pr-types";
import { GitMessage } from "@work-system/ui/patterns/project/branch-switch-notices";
import { CircleAlertIcon } from "lucide-react";
import { useId } from "react";

/** Bring the changes to the target branch, or leave them stashed on the branch being left (BR-06). */
export type SwitchChangesChoice = "bring" | "leave";

const VISIBLE_FILES = 5;

export type SwitchBranchDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The Issue ID, or the default branch when clearing the current issue (BR-05). */
  target: string;
  /** Branch being switched to. */
  targetBranch: string;
  /** Branch being left. */
  leavingBranch: string;
  /** Local changes on the branch being left (LF-05). */
  changedFiles: ChangedFile[];
  /** Leave is the default when leaving an issue branch, Bring otherwise (BR-06). */
  choice: SwitchChangesChoice;
  onChoiceChange?: (choice: SwitchChangesChoice) => void;
  switching?: boolean;
  /** Bring failed because the changes conflict with the target branch. */
  conflict?: boolean;
  /**
   * Git's text when the switch failed for another reason, shown under
   * `Couldn't switch to {target}.` (LF-07, P-280). The Dialog stays open.
   */
  failure?: string;
  onSwitch?: () => void;
  onCancel?: () => void;
};

/** Asks what to do with local changes before switching branches (BR-06). */
export function SwitchBranchDialog({
  open,
  onOpenChange,
  target,
  targetBranch,
  leavingBranch,
  changedFiles,
  choice,
  onChoiceChange,
  switching = false,
  conflict = false,
  failure,
  onSwitch,
  onCancel,
}: SwitchBranchDialogProps) {
  const id = useId();
  const hiddenFiles = changedFiles.length - VISIBLE_FILES;
  const options: ReadonlyArray<{ value: SwitchChangesChoice; label: string }> =
    [
      { value: "bring", label: `Bring my changes to ${targetBranch}` },
      { value: "leave", label: `Leave my changes on ${leavingBranch}` },
    ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="switch-branch-dialog" className="sm:max-w-120">
        <DialogHeader>
          <DialogTitle>Switch to {target}?</DialogTitle>
          <DialogDescription>
            You have {changedFiles.length}{" "}
            {changedFiles.length === 1 ? "changed file" : "changed files"} on{" "}
            {leavingBranch}.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {conflict && (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertTitle>
                Couldn't bring your changes. They conflict with {targetBranch}.
              </AlertTitle>
            </Alert>
          )}
          {!conflict && failure && (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertTitle>Couldn't switch to {target}.</AlertTitle>
              <AlertDescription>
                <GitMessage className="text-foreground">{failure}</GitMessage>
              </AlertDescription>
            </Alert>
          )}
          <div className="flex flex-col gap-1">
            <div
              data-slot="file-list"
              className="flex flex-col rounded-lg border"
            >
              {changedFiles.slice(0, VISIBLE_FILES).map((file) => (
                <ChangedFileItem key={file.path} file={file} />
              ))}
            </div>
            {hiddenFiles > 0 && (
              <span className="px-2 text-xs text-muted-foreground">
                and {hiddenFiles} more
              </span>
            )}
          </div>
          <RadioGroup
            value={choice}
            disabled={switching}
            onValueChange={(value: SwitchChangesChoice) =>
              onChoiceChange?.(value)
            }
          >
            {options.map((option) => (
              <Field key={option.value} orientation="horizontal">
                <RadioGroupItem
                  value={option.value}
                  id={`${id}-${option.value}`}
                />
                <FieldLabel
                  htmlFor={`${id}-${option.value}`}
                  className="min-w-0 wrap-anywhere"
                >
                  {option.label}
                </FieldLabel>
              </Field>
            ))}
          </RadioGroup>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={switching} onClick={onSwitch}>
            {switching ? <Spinner /> : "Switch"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
