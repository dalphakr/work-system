import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@work-system/ui/components/ui/avatar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import {
  FolderGit2Icon,
  HashIcon,
  ListTodoIcon,
  LockIcon,
  type LucideIcon,
  MessageSquareTextIcon,
} from "lucide-react";
import type { WorkSystemReference } from "./structured-data-types";

const kindIcons: Record<
  Exclude<WorkSystemReference["kind"], "member">,
  LucideIcon
> = {
  project: FolderGit2Icon,
  channel: HashIcon,
  thread: MessageSquareTextIcon,
  issue: ListTodoIcon,
};

export type WorkSystemReferenceChipProps = {
  reference: WorkSystemReference;
  /**
   * Opens the member, project, channel, thread, or issue. The chip is a link (08 DB-13).
   * Without it the chip is plain content, so a click inside a Combobox row or a trigger
   * reaches that row or trigger (08 DE-02).
   */
  onOpen?: () => void;
};

const chipClassName =
  "inline-flex h-5 max-w-full items-center gap-1 rounded-sm bg-muted pr-1.5 pl-1 text-xs text-foreground has-data-[slot=avatar]:pl-0";

/**
 * A value that points at a row of `work_system` (08 DB-13). Rows the viewer
 * can't see show Restricted without the target's name.
 */
export function WorkSystemReferenceChip({
  reference,
  onOpen,
}: WorkSystemReferenceChipProps) {
  if (reference.access === "restricted") {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="inline-flex items-center gap-1 text-muted-foreground" />
          }
        >
          <LockIcon className="size-3 shrink-0" />
          Restricted
        </TooltipTrigger>
        <TooltipContent>You don't have access to this item.</TooltipContent>
      </Tooltip>
    );
  }
  if (reference.access === "deleted") {
    return <span className="text-muted-foreground">Deleted</span>;
  }
  const Icon =
    reference.kind === "member" ? undefined : kindIcons[reference.kind];
  const content = (
    <>
      {Icon === undefined ? (
        <Avatar size="xs">
          <AvatarImage src={reference.avatarUrl} alt="" />
          <AvatarFallback>{reference.label.slice(0, 1)}</AvatarFallback>
        </Avatar>
      ) : (
        <Icon className="size-3 shrink-0 text-muted-foreground" />
      )}
      <span className="truncate">{reference.label}</span>
    </>
  );
  if (onOpen === undefined) {
    return (
      <span data-slot="reference-chip" className={chipClassName}>
        {content}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-slot="reference-chip"
      className={cn(
        chipClassName,
        "outline-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
      )}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      {content}
    </button>
  );
}
