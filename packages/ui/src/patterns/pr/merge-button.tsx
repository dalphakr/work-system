import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import { ButtonGroup } from "@work-system/ui/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { Check, ChevronDown, TriangleAlert } from "lucide-react";
import { type MergeMethod, mergeMethodLabel } from "./pr-types";

const allMethods: MergeMethod[] = ["squash", "merge", "rebase"];

export type MergeButtonProps = {
  /** The merge method on the button. */
  method: MergeMethod;
  /** Methods the repository allows, in the order of MG-03. */
  methods?: MergeMethod[];
  /** Picks the method shown on the button. Merging still needs a click on the button. */
  onMethodChange?: (method: MergeMethod) => void;
  onMerge?: () => void;
  /**
   * The PT-02 status when GitHub doesn't allow the merge, for example
   * "Conflicts with main". The button is disabled and shows it in a Tooltip.
   */
  disabledReason?: string;
  /** The merge is running (MG-07). */
  pending?: boolean;
};

/** Merge action with the merge method menu. Figma: Button Group of Success buttons. */
export function MergeButton({
  method,
  methods = allMethods,
  onMethodChange,
  onMerge,
  disabledReason,
  pending = false,
}: MergeButtonProps) {
  const disabled = disabledReason !== undefined || pending;
  const group = (
    <ButtonGroup
      data-slot="merge-button"
      className="shrink-0 @max-[480px]/pr-post:w-full"
    >
      <Button
        variant="success"
        onClick={onMerge}
        disabled={disabled}
        className="@max-[480px]/pr-post:h-auto @max-[480px]/pr-post:min-h-8 @max-[480px]/pr-post:min-w-0 @max-[480px]/pr-post:flex-1 @max-[480px]/pr-post:wrap-anywhere @max-[480px]/pr-post:whitespace-normal"
      >
        {pending && <Spinner />}
        {mergeMethodLabel[method]}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={disabled}
          render={
            <Button
              variant="success"
              size="icon"
              aria-label="Choose merge method"
              className="@max-[480px]/pr-post:h-auto @max-[480px]/pr-post:min-h-8"
            />
          }
        >
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {methods.map((option) => (
            <DropdownMenuItem
              key={option}
              onClick={() => onMethodChange?.(option)}
            >
              <span className="flex-1">{mergeMethodLabel[option]}</span>
              {option === method && <Check aria-label="Selected" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
  if (disabledReason === undefined) {
    return group;
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="flex shrink-0 @max-[480px]/pr-post:w-full" />}
      >
        {group}
      </TooltipTrigger>
      <TooltipContent>{disabledReason}</TooltipContent>
    </Tooltip>
  );
}

export type MergeFailureProps = {
  /** MG-06 reason, for example "Conflicts with main" or the message from GitHub. */
  reason: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
  retrying?: boolean;
};

/** Why the last merge failed, under the merge button. Only the member who merged sees it. */
export function MergeFailure({
  reason,
  onRetry,
  retryDisabled,
  retrying,
}: MergeFailureProps) {
  return (
    <div
      data-slot="merge-failure"
      role="alert"
      className="flex min-w-0 flex-col items-start gap-2 text-sm"
    >
      <div className="flex min-w-0 items-start gap-2">
        <TriangleAlert
          aria-hidden
          className="size-4 shrink-0 text-destructive"
        />
        <span className="min-w-0 wrap-anywhere text-destructive">{reason}</span>
      </div>
      {onRetry && (
        <RetryButton
          size="xs"
          disabled={retryDisabled}
          pending={retrying}
          onClick={onRetry}
        />
      )}
    </div>
  );
}

function joinNames(names: string[]) {
  if (names.length <= 2) {
    return names.join(" and ");
  }
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

export type MergeConfirmDialogContentProps = {
  /** Names of the reviewers whose changes requested are still valid. */
  requesters: string[];
  method: MergeMethod;
  onConfirm?: () => void;
};

/** MG-02: confirms a merge while a change request is still valid. Put it in an AlertDialog. */
export function MergeConfirmDialogContent({
  requesters,
  method,
  onConfirm,
}: MergeConfirmDialogContentProps) {
  return (
    <AlertDialogContent data-merge-confirm="">
      <AlertDialogHeader>
        <AlertDialogTitle>Merge with changes requested?</AlertDialogTitle>
        <AlertDialogDescription>
          {joinNames(requesters)} requested changes.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction variant="success" onClick={onConfirm}>
          {mergeMethodLabel[method]}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
