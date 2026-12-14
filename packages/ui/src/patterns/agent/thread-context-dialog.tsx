import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import {
  CircleAlertIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from "lucide-react";
import * as React from "react";
import {
  type ChannelContextEdit,
  ContextSummaryEditor,
} from "./channel-context-section";

/** The three parts of a thread context (v0.1 04, rule 8-14). */
export type ThreadContextPart = "earlier" | "body" | "replies";

export interface ThreadContextPartData {
  /**
   * loading: Skeleton. updating: the server is rebuilding it. failed: the last update failed.
   * Defaults to ready.
   */
  state?: "ready" | "loading" | "updating" | "failed";
  /** The rendered Markdown. Leave it out when the part is sent as written, without a summary. */
  content?: React.ReactNode;
  /** Relative time of the last update, for example `2 hours ago`. */
  updatedAt?: string;
  /** The member who last edited it. Edited parts show `Reset`. */
  editedBy?: string;
}

export interface ThreadContextEarlier extends ThreadContextPartData {
  /** The parent posts or the channel it was built from, shown as links. */
  builtFrom: ReadonlyArray<{ label: string; onOpen?: () => void }>;
  /** Changes to those sources since the last edit (rule 8-14, 4). */
  changesSinceEdit?: number;
}

export interface ThreadContextReplies extends ThreadContextPartData {
  /** The last reply the summary covers, for example `Nov 19, 3:42 PM`. */
  coversUntil?: string;
}

export interface ThreadContextDialogContentProps {
  part: ThreadContextPart;
  onPartChange?: (part: ThreadContextPart) => void;
  earlier: ThreadContextEarlier;
  body: ThreadContextPartData;
  replies: ThreadContextReplies;
  /** Members who can reply to the thread can edit it. `Body` and `Replies` need a summary to edit. */
  canEdit?: boolean;
  /** The part being edited as Markdown source. */
  editing?: ChannelContextEdit & { error?: string };
  onEdit?: (part: ThreadContextPart) => void;
  /** Called after `Discard edits to this context?` is confirmed. */
  onReset?: (part: ThreadContextPart) => void;
  onRefresh?: (part: ThreadContextPart) => void;
  retrying?: boolean;
  onRetry?: (part: ThreadContextPart) => void;
}

const partTabs: ReadonlyArray<{ value: ThreadContextPart; label: string }> = [
  { value: "earlier", label: "Earlier" },
  { value: "body", label: "Body" },
  { value: "replies", label: "Replies" },
];

/**
 * `Thread context` Dialog: the earlier context, body, and replies an Agent receives for a
 * thread, each one viewable and editable (v0.1 04, 화면의 스레드 Context 보기). Figma has no design for it yet.
 */
export function ThreadContextDialogContent({
  part,
  onPartChange,
  earlier,
  body,
  replies,
  canEdit = false,
  editing,
  onEdit,
  onReset,
  onRefresh,
  retrying,
  onRetry,
}: ThreadContextDialogContentProps) {
  const parts = { earlier, body, replies };
  const data: ThreadContextPartData = parts[part];
  const state = data.state ?? "ready";
  // The earlier context is always built from its sources. Body and Replies need a summary to edit.
  const editable =
    canEdit &&
    state === "ready" &&
    (part === "earlier" || Boolean(data.content));

  let content: React.ReactNode;
  if (state === "loading") {
    content = (
      <div className="flex flex-col gap-2" aria-busy="true">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );
  } else if (editing) {
    content = (
      <>
        {editing.error && (
          <Alert variant="destructive">
            <AlertTitle>Couldn't save changes. {editing.error}</AlertTitle>
          </Alert>
        )}
        <ContextSummaryEditor
          label={`${partTabs.find((tab) => tab.value === part)?.label} context`}
          editing={editing}
          saveDisabled={!editing.value.trim()}
        />
      </>
    );
  } else if (data.content) {
    content = (
      <div
        data-slot="thread-context-content"
        className="max-h-80 overflow-y-auto rounded-lg border p-3"
      >
        <ThreadBody>{data.content}</ThreadBody>
      </div>
    );
  } else {
    content = (
      <p className="text-sm text-muted-foreground">
        Sent as written. No summary yet.
      </p>
    );
  }

  return (
    <DialogContent className="sm:w-11/12 sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Thread context</DialogTitle>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        <Tabs
          value={part}
          onValueChange={(next) => {
            const tab = partTabs.find((item) => item.value === next);
            if (tab) onPartChange?.(tab.value);
          }}
        >
          <TabsList variant="line">
            {partTabs.map((tab) => (
              <TabsTrigger
                key={tab.value}
                value={tab.value}
                disabled={editing?.saving}
              >
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex items-center gap-1">
          <p className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
            {retrying ? (
              <Button variant="outline" size="sm" disabled>
                <Spinner data-icon="inline-start" />
                Try again
              </Button>
            ) : state === "updating" ? (
              <>
                <Spinner className="size-3" />
                Updating...
              </>
            ) : (
              [
                data.updatedAt && `Updated ${data.updatedAt}`,
                data.editedBy && `Edited by ${data.editedBy}`,
              ]
                .filter(Boolean)
                .join(" · ")
            )}
          </p>
          {editable && !editing && (
            <Button variant="ghost" size="sm" onClick={() => onEdit?.(part)}>
              <PencilIcon data-icon="inline-start" />
              Edit
            </Button>
          )}
          {canEdit && data.editedBy && !editing && (
            <ResetButton onConfirm={() => onReset?.(part)} />
          )}
          {state !== "failed" && (
            <Button
              variant="ghost"
              size="sm"
              disabled={state !== "ready" || editing !== undefined}
              onClick={() => onRefresh?.(part)}
            >
              <RefreshCwIcon data-icon="inline-start" />
              Refresh
            </Button>
          )}
        </div>
        {part === "earlier" && earlier.builtFrom.length > 0 && (
          <p className="flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
            Built from
            {earlier.builtFrom.map((source, index) => (
              <span key={source.label}>
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto p-0"
                  onClick={source.onOpen}
                >
                  {source.label}
                </Button>
                {index < earlier.builtFrom.length - 1 && ","}
              </span>
            ))}
          </p>
        )}
        {part === "earlier" && Boolean(earlier.changesSinceEdit) && (
          <p className="text-sm text-badge-amber-foreground">
            {earlier.changesSinceEdit === 1
              ? "1 change since edit"
              : `${earlier.changesSinceEdit} changes since edit`}
          </p>
        )}
        {part === "replies" && replies.coversUntil && (
          <p className="text-sm text-muted-foreground">
            Covers replies until {replies.coversUntil}
          </p>
        )}
        {state === "failed" && (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden />
            <AlertTitle>Couldn't update the summary.</AlertTitle>
            <RetryButton
              className="col-start-2 mt-2 justify-self-start text-foreground"
              size="sm"
              onClick={() => onRetry?.(part)}
            />
          </Alert>
        )}
        {content}
      </DialogBody>
    </DialogContent>
  );
}

// `Reset` asks before throwing the edits away and rebuilding the part.
function ResetButton({ onConfirm }: { onConfirm: () => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        <RotateCcwIcon data-icon="inline-start" />
        Reset
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard edits to this context?</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              Reset
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
