import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuShortcut,
} from "@work-system/ui/components/ui/dropdown-menu";
import { DescribedTooltip } from "@work-system/ui/patterns/thread/described-tooltip";
import { CheckIcon, Undo2Icon } from "lucide-react";

export interface LaterCompletionProps {
  /** The item is in the Completed section (05 HV-06). */
  completed: boolean;
  /** Mark as completed when `completed` is false, Move to saved when it is true. */
  onCompletedChange?: (completed: boolean) => void;
}

/** The button at the right end of a Later row's header line (05 Threads, Sent, Later 화면). */
export function LaterCompletionButton({
  completed,
  onCompletedChange,
}: LaterCompletionProps) {
  const label = completed ? "Move to saved" : "Mark as completed";
  return (
    <DescribedTooltip title={label}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        onClick={() => onCompletedChange?.(!completed)}
      >
        {completed ? <Undo2Icon /> : <CheckIcon />}
      </Button>
    </DescribedTooltip>
  );
}

/**
 * The item a Later row adds after ThreadMenuItems (05 메뉴와 단축키에 더하는 항목).
 * It is a Menu item, so it works in a ContextMenuContent too.
 */
export function LaterCompletionMenuItem({
  completed,
  onCompletedChange,
}: LaterCompletionProps) {
  return (
    <DropdownMenuItem onClick={() => onCompletedChange?.(!completed)}>
      {completed ? <Undo2Icon aria-hidden /> : <CheckIcon aria-hidden />}
      {completed ? "Move to saved" : "Mark as completed"}
      <DropdownMenuShortcut>C</DropdownMenuShortcut>
    </DropdownMenuItem>
  );
}
