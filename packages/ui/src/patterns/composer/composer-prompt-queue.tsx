import { Button } from "@work-system/ui/components/ui/button";
import { ScrollArea } from "@work-system/ui/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { DescribedTooltip } from "@work-system/ui/patterns/thread/described-tooltip";
import { SquarePenIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

export interface ComposerQueuedPrompt {
  /** Stable queue entry ID, including across edits and changes in position. */
  id: string;
  /** Prompt preview. Load the full draft by ID when editing. */
  preview: string;
  /** Display-ready summary of this entry's saved settings. */
  settingsLabel?: string;
  /** Set only when the owner can act on this entry from the current device. */
  canManage?: boolean;
  /**
   * not_delivered: a Send now instruction whose receipt the harness didn't confirm
   * came back to the queue. It isn't sent again on its own; the owner sends it now,
   * queues it next, or removes it (04 3-9, P-149). Defaults to queued.
   */
  state?: "queued" | "not_delivered";
}

export interface ComposerPromptQueueProps {
  /** Pending entries for this thread, in execution order (v0.1 04, rule 3-9). */
  prompts: readonly ComposerQueuedPrompt[];
  /** Render the first line with read-only inline skills from the saved Markdown (04 4-15). */
  renderPreview?: (firstLine: string) => ReactNode;
  /** Load this entry in the thread's existing Composer and focus its editor. */
  onEdit?: (id: string) => void;
  /** Remove this entry from the queue. */
  onCancel?: (id: string) => void;
  /** Send a Not delivered entry to the current run again. Leave it out when the run can't take it. */
  onSendNow?: (id: string) => void;
  /** Queue a Not delivered entry for the next run. */
  onQueueNext?: (id: string) => void;
  /** A save/removal lost a race to the start of this run. Keep the draft in the editor. */
  alreadyStarted?: boolean;
  /** Active while the Composer holds this entry's draft. Clear when it leaves the queue. */
  editing?: {
    id: string;
    /** Save the Composer draft to the same queue entry and position. */
    onSave: (id: string) => void;
    /** Discard the draft edits and keep the queued entry. */
    onCancelEdit: (id: string) => void;
    saveDisabled?: boolean;
  };
  className?: string;
}

function QueueAction({
  label,
  describedBy,
  onClick,
}: {
  label: "Edit" | "Remove from queue";
  describedBy: string;
  onClick: () => void;
}) {
  const Icon = label === "Edit" ? SquarePenIcon : XIcon;
  return (
    <DescribedTooltip title={label}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-8 text-sm font-normal text-muted-foreground hover:bg-accent hover:text-foreground focus:bg-accent focus:text-foreground dark:hover:bg-accent @max-lg/prompt-queue:size-7 @max-lg/prompt-queue:px-0"
        aria-label={label}
        aria-describedby={describedBy}
        onClick={onClick}
      >
        <Icon aria-hidden className="size-4" />
        <span className="@max-lg/prompt-queue:hidden">
          {label === "Edit" ? label : "Remove"}
        </span>
      </Button>
    </DescribedTooltip>
  );
}

/** Place immediately above the running AI thread's Composer, outside its editor. */
export function ComposerPromptQueue({
  prompts,
  renderPreview,
  onEdit,
  onCancel,
  onSendNow,
  onQueueNext,
  alreadyStarted,
  editing,
  className,
}: ComposerPromptQueueProps) {
  const headingId = useId();
  if (prompts.length === 0 && !alreadyStarted) return null;

  return (
    <div
      data-slot="composer-prompt-queue"
      className={cn(
        "@container/prompt-queue flex min-h-0 min-w-0 flex-col gap-1 border-t bg-background px-4 py-0.5",
        className,
      )}
    >
      {alreadyStarted && (
        <p role="status" className="text-xs text-muted-foreground">
          This run has already started.
        </p>
      )}
      <span id={headingId} className="sr-only">
        Queued prompts
      </span>
      {/* Five 32px rows plus clearance for the first and last focus rings. */}
      <ScrollArea className="flex max-h-42 min-h-0 flex-col">
        <ol
          aria-labelledby={headingId}
          className="list-decimal py-1 pr-3 pl-8 marker:text-xs marker:text-muted-foreground marker:tabular-nums @max-lg/prompt-queue:pr-2 @max-lg/prompt-queue:pl-5"
        >
          {prompts.map((prompt, index) => {
            const target = `queued prompt ${index + 1}`;
            const previewId = `${headingId}-preview-${index + 1}`;
            const settingsId = `${previewId}-settings`;
            const targetId = `${previewId}-target`;
            const describedBy = prompt.settingsLabel
              ? `${previewId} ${settingsId}`
              : previewId;
            const actionDescription = `${targetId} ${describedBy}`;
            const firstLine = prompt.preview.split(/\r?\n/, 1)[0] ?? "";
            const edit =
              prompt.canManage && editing?.id === prompt.id
                ? editing
                : undefined;
            const notDelivered = prompt.state === "not_delivered";
            return (
              <li
                key={prompt.id}
                aria-current={edit ? "true" : undefined}
                className={cn("rounded-md", edit && "bg-muted")}
              >
                <div className="flex h-8 min-w-0 items-center gap-1 px-1">
                  <span id={targetId} className="sr-only">
                    {target}
                  </span>
                  <span
                    data-slot="queue-state"
                    className={cn(
                      "me-1 inline-flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground",
                      notDelivered && "text-destructive",
                    )}
                  >
                    {notDelivered && (
                      <TriangleAlertIcon aria-hidden className="size-3" />
                    )}
                    {notDelivered ? "Not delivered" : "Queued"}
                  </span>
                  <Tooltip>
                    <TooltipTrigger
                      id={previewId}
                      tabIndex={0}
                      render={
                        <div className="max-h-8 min-w-0 flex-1 truncate text-sm font-normal text-foreground [&_p]:truncate" />
                      }
                    >
                      {renderPreview ? renderPreview(firstLine) : firstLine}
                    </TooltipTrigger>
                    <TooltipContent className="block max-h-(--available-height) overflow-y-auto whitespace-pre-wrap wrap-anywhere">
                      {prompt.preview}
                    </TooltipContent>
                  </Tooltip>
                  {prompt.settingsLabel && (
                    <span
                      id={settingsId}
                      data-slot="queued-prompt-settings"
                      title={prompt.settingsLabel}
                      className="max-w-1/3 shrink-0 truncate text-xs text-muted-foreground @max-lg/prompt-queue:max-w-1/4"
                    >
                      {prompt.settingsLabel}
                    </span>
                  )}
                  {prompt.canManage && notDelivered && onSendNow && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Send now: ${target}`}
                      aria-describedby={describedBy}
                      onClick={() => onSendNow(prompt.id)}
                    >
                      Send now
                    </Button>
                  )}
                  {prompt.canManage && notDelivered && onQueueNext && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Queue next: ${target}`}
                      aria-describedby={describedBy}
                      onClick={() => onQueueNext(prompt.id)}
                    >
                      Queue next
                    </Button>
                  )}
                  {prompt.canManage && !edit && (
                    <div className="flex shrink-0 items-center gap-1 empty:hidden @max-lg/prompt-queue:gap-0">
                      {!notDelivered && onEdit && (
                        <QueueAction
                          label="Edit"
                          describedBy={actionDescription}
                          onClick={() => onEdit(prompt.id)}
                        />
                      )}
                      {onCancel && (
                        <QueueAction
                          label="Remove from queue"
                          describedBy={actionDescription}
                          onClick={() => onCancel(prompt.id)}
                        />
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </ScrollArea>
    </div>
  );
}
