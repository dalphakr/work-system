import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { cn } from "@work-system/ui/lib/utils";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import { PencilIcon, RefreshCwIcon } from "lucide-react";
import type * as React from "react";

/** The summary being edited as Markdown source. */
export interface ChannelContextEdit {
  value: string;
  onValueChange: (value: string) => void;
  saving?: boolean;
  onSave: () => void;
  onCancel: () => void;
}

export function ContextSummaryEditor({
  label,
  editing,
  saveDisabled,
}: {
  label: string;
  editing: ChannelContextEdit;
  saveDisabled?: boolean;
}) {
  return (
    <>
      <Textarea
        aria-label={label}
        className="max-h-80"
        value={editing.value}
        onChange={(event) => editing.onValueChange(event.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          onClick={editing.onCancel}
          disabled={editing.saving}
        >
          Cancel
        </Button>
        <Button
          onClick={editing.onSave}
          disabled={editing.saving || saveDisabled}
        >
          {editing.saving && <Spinner aria-hidden data-icon="inline-start" />}
          Save
        </Button>
      </div>
    </>
  );
}

export interface ChannelContextSectionProps {
  /** The rendered Markdown summary. Leave it out while the channel has none. */
  summary?: React.ReactNode;
  /** Relative time of the last update, for example `2 hours ago`. */
  updatedAt?: string;
  /** Events since the summary (v0.1 04, rule 8-3). */
  eventCount?: number;
  /** The server is updating the summary. */
  updating?: boolean;
  /** The last update failed. Shows `Couldn't update the summary.` and `Retry`. */
  failed?: boolean;
  onRefresh?: () => void;
  onRetry?: () => void;
  /** For channel participants only. `Edit` shows when there is a summary to edit (v0.1 04, rule 8-2). */
  onEdit?: () => void;
  editing?: ChannelContextEdit;
  className?: string;
}

/**
 * The `Context` section of the Channel details dialog: the channel's summary that
 * Agents receive, when it was updated, and the events since. Figma has no design for it yet.
 */
export function ChannelContextSection({
  summary,
  updatedAt,
  eventCount,
  updating = false,
  failed = false,
  onRefresh,
  onRetry,
  onEdit,
  editing,
  className,
}: ChannelContextSectionProps) {
  let content: React.ReactNode;
  if (editing) {
    content = (
      <ContextSummaryEditor label="Channel context" editing={editing} />
    );
  } else if (summary) {
    content = (
      <div
        data-slot="channel-context-summary"
        className="max-h-80 overflow-y-auto rounded-lg border p-3"
      >
        <ThreadBody>{summary}</ThreadBody>
      </div>
    );
  } else {
    content = <p className="text-sm text-muted-foreground">No summary yet</p>;
  }

  return (
    <section
      data-slot="channel-context"
      aria-label="Context"
      className={cn("flex flex-col gap-2", className)}
    >
      <div className="flex items-center gap-1">
        <h3 className="min-w-0 flex-1 text-sm font-medium">Context</h3>
        {onEdit && summary && !editing && (
          <Button variant="ghost" size="sm" onClick={onEdit}>
            <PencilIcon data-icon="inline-start" />
            Edit
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          disabled={updating || editing !== undefined}
          onClick={onRefresh}
        >
          {updating ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <RefreshCwIcon data-icon="inline-start" />
          )}
          Refresh
        </Button>
      </div>
      {summary && updatedAt && (
        <p className="text-xs text-muted-foreground">
          Updated {updatedAt}
          {eventCount !== undefined && ` · ${eventCount} events since`}
        </p>
      )}
      {failed && (
        <div className="flex items-center gap-2 text-sm text-destructive">
          <span className="min-w-0 flex-1">Couldn't update the summary.</span>
          <Button variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
      {content}
    </section>
  );
}
