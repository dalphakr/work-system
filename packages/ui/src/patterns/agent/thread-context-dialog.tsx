import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import { ThreadStatusBadge } from "@work-system/ui/patterns/thread/thread-parts";
import {
  ArrowUpRightIcon,
  CircleAlertIcon,
  LockIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  RotateCwIcon,
} from "lucide-react";
import * as React from "react";

/** The three parts of a thread context (v0.1 04, rule 8-14). */
export type ThreadContextPart = "earlier" | "body" | "replies";

/**
 * One piece of a part, in the authorized preview order. Mirrors ContextExcerpt from
 * context.getThread `sections`. The host renders `text` as Markdown, verifies reply
 * membership and supplies a source action only for an authorized target.
 *
 * original: a post sent as written. summary: a saved summary of one or more posts.
 * edited: a member's edit. change: an update, only linked to a direct Earlier
 * edit when the current response supplies afterEdit: true.
 * removed: a source that is gone or no longer readable. Nothing about it is shown.
 */
export interface ThreadContextExcerpt {
  id: string;
  kind: "original" | "summary" | "edited" | "change" | "removed";
  /** False for edits belonging to another part or branch. */
  ownEdit?: boolean;
  /** Confirmed for this part's own edit. Unresolved removals stay independent. */
  afterEdit?: true;
  /** Verified against this direct summary's membership. */
  outsideSummary?: boolean;
  /** Only for a positively known access restriction. */
  protectedOrigin?: boolean;
  /** Rendered Markdown. Not used for removed. */
  content?: React.ReactNode;
  /** Author of an original or a change. */
  author?: string;
  /** Date on a post or changed source. Summary revision time is not coverage. */
  at?: string;
  /** Distinct replies this summary covers. */
  count?: number;
  /** Set only for confirmed, direct replies with known membership. */
  coversReplies?: boolean;
  /** Optional last covered reply time, only if independently verified. */
  coveredThrough?: string;
  /** It comes from the original of a shared thread (8-13). */
  shared?: boolean;
  /** Present only on authorized, viewer-private content. */
  private?: boolean;
  onOpen?: () => void;
}

export interface ThreadContextPartData {
  /**
   * loading: Skeleton. updating: the server is rebuilding it. failed: the last update failed.
   * error: the part couldn't be loaded. Defaults to ready.
   */
  state?: "ready" | "loading" | "updating" | "failed" | "error";
  excerpts?: ReadonlyArray<ThreadContextExcerpt>;
  /** Relative time of the last update, for example `2 hours ago`. */
  updatedAt?: string;
  /** Resolved display name for the selected part’s own edit. */
  editedBy?: string;
  /** The active part has its own editable Markdown, from summaries. */
  hasEditableText?: boolean;
  hasEdit?: boolean;
  changesSinceEdit?: number;
  resetFailed?: boolean;
}

export interface ThreadContextEarlier extends ThreadContextPartData {
  /** The parent posts or the channel it was built from, shown as links. */
  builtFrom: ReadonlyArray<{ id?: string; label: string; onOpen?: () => void }>;
}

export interface ThreadContextEditing {
  value: string;
  onValueChange: (value: string) => void;
  saving?: boolean;
  error?: string;
  onSave: () => void;
  onCancel: () => void;
}

export interface ThreadContextDialogContentProps {
  part: ThreadContextPart;
  onPartChange?: (part: ThreadContextPart) => void;
  earlier: ThreadContextEarlier;
  body: ThreadContextPartData;
  replies: ThreadContextPartData;
  /** Members who can reply to the thread can edit it. `Body` and `Replies` need a summary to edit. */
  canEdit?: boolean;
  /** The part being edited as Markdown source. */
  editing?: ThreadContextEditing;
  dirtyParts?: ReadonlyArray<ThreadContextPart>;
  onEdit?: (part: ThreadContextPart) => void;
  /** Called after the selected part’s reset is confirmed. */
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

/** Who uses an edit of each part (8-14). */
const editScope: Record<ThreadContextPart, string> = {
  earlier:
    "This edit applies to everyone using an agent in this branch. Later changes appear below your edit.",
  body: "This edit applies to everyone whose agent reads this post.",
  replies:
    "This edit applies to everyone whose agent reads these replies. New replies appear below your edit.",
};

const resetScope: Record<ThreadContextPart, string> = {
  earlier:
    "This removes the Earlier edit for everyone using an agent in this branch. Earlier will be rebuilt from the latest source posts.",
  body: "This removes the Body edit for everyone whose agent reads this post. A new summary will use the current post.",
  replies:
    "This removes the Replies edit for everyone whose agent reads these replies. A new summary will use the current replies.",
};

const emptyParts: Record<ThreadContextPart, string> = {
  earlier: "Nothing comes before this post.",
  body: "This post has no text.",
  replies: "No replies yet.",
};

function plural(count: number, one: string, many: string) {
  return count === 1 ? `1 ${one}` : `${count.toLocaleString("en-US")} ${many}`;
}

type ExcerptGroup =
  | { kind: "single"; excerpt: ThreadContextExcerpt }
  | {
      kind: "changes" | "shared" | "outside";
      key: string;
      excerpts: ThreadContextExcerpt[];
    };

/** Changes after an edit and the excerpts of a shared original each read as one group. */
function groupExcerpts(
  excerpts: ReadonlyArray<ThreadContextExcerpt>,
  part: ThreadContextPart,
  hasEdit: boolean,
) {
  const groups: ExcerptGroup[] = [];
  for (const excerpt of excerpts) {
    const kind = excerpt.shared
      ? "shared"
      : part === "earlier" &&
          hasEdit &&
          excerpt.afterEdit === true &&
          (excerpt.kind === "change" || excerpt.kind === "removed")
        ? "changes"
        : part === "replies" &&
            excerpt.kind === "original" &&
            excerpt.outsideSummary
          ? "outside"
          : undefined;
    const last = groups.at(-1);
    if (!kind) groups.push({ kind: "single", excerpt });
    else if (last?.kind === kind) last.excerpts.push(excerpt);
    else groups.push({ kind, key: excerpt.id, excerpts: [excerpt] });
  }
  return groups;
}

/**
 * `Thread context` Dialog previews the context available from the post, part by
 * part (v0.1 04, rule 8-14). Each excerpt says whether it is a post as
 * written, a summary, an edit, or a change after an edit, and opens its source.
 */
export function ThreadContextDialogContent({
  part,
  onPartChange,
  earlier,
  body,
  replies,
  canEdit = false,
  editing,
  dirtyParts = [],
  onEdit,
  onReset,
  onRefresh,
  retrying,
  onRetry,
}: ThreadContextDialogContentProps) {
  const parts = { earlier, body, replies };
  const data: ThreadContextPartData = parts[part];
  const state = data.state ?? "ready";
  const excerpts = data.excerpts ?? [];
  const editable = canEdit && state === "ready" && data.hasEditableText;
  const original =
    excerpts.length > 0 && excerpts.every((item) => item.kind === "original");
  const editAction = React.useRef<HTMLButtonElement>(null);
  const resetAction = React.useRef<HTMLButtonElement>(null);
  const activeTab = React.useRef<HTMLButtonElement>(null);
  const editRequested = React.useRef(false);
  const resetting = React.useRef<ThreadContextPart | null>(null);
  const scopeId = React.useId();
  const field = React.useRef<HTMLTextAreaElement>(null);
  const previous = React.useRef({
    part,
    editing: false,
    error: editing?.error,
  });
  const isEditing = Boolean(editing);
  React.useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = { part, editing: isEditing, error: editing?.error };
    // Moving between drafts must leave keyboard focus on the selected tab.
    if (prior.part !== part) {
      resetting.current = null;
      editRequested.current = false;
      return;
    }
    if (editing?.error && editing.error !== prior.error) {
      field.current?.focus();
    } else if (isEditing && editRequested.current) {
      editRequested.current = false;
      field.current?.focus();
    } else if (prior.editing && !isEditing && state === "ready") {
      (editAction.current ?? activeTab.current)?.focus();
    } else if (
      resetting.current === part &&
      state === "ready" &&
      (data.resetFailed || !data.hasEdit)
    ) {
      resetting.current = null;
      (
        (data.resetFailed ? resetAction.current : editAction.current) ??
        activeTab.current
      )?.focus();
    }
  }, [part, isEditing, editing?.error, state, data.resetFailed, data.hasEdit]);

  const aggregateChanges =
    part === "earlier" &&
    data.hasEdit &&
    !excerpts.some(
      (e) =>
        e.afterEdit === true &&
        !e.shared &&
        (e.kind === "change" || e.kind === "removed"),
    )
      ? data.changesSinceEdit
      : undefined;
  let content: React.ReactNode;
  if (state === "loading") {
    content = (
      <div
        className="flex flex-col gap-2 rounded-lg border p-3"
        aria-busy="true"
      >
        <Skeleton className="h-3 w-1/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );
  } else if (state === "error") {
    content = (
      <Empty role="alert" className="min-h-40 rounded-lg border">
        <EmptyHeader>
          <EmptyTitle>Couldn't load the context.</EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={() => onRetry?.(part)}>
            <RotateCwIcon data-icon="inline-start" />
            Try again
          </Button>
        </EmptyContent>
      </Empty>
    );
  } else if (editing) {
    content = (
      <div className="flex flex-col gap-2">
        {editing.error && (
          <Alert variant="destructive">
            <AlertTitle>Couldn't save changes. {editing.error}</AlertTitle>
          </Alert>
        )}
        <Textarea
          aria-label={`${partTabs.find((tab) => tab.value === part)?.label} context`}
          ref={field}
          readOnly={editing.saving}
          aria-busy={editing.saving || undefined}
          aria-describedby={scopeId}
          className="max-h-80"
          value={editing.value}
          onChange={(event) => {
            if (!editing.saving) editing.onValueChange(event.target.value);
          }}
        />
        <p id={scopeId} className="text-xs text-muted-foreground">
          {editScope[part]}
        </p>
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
            disabled={editing.saving || !editing.value.trim()}
          >
            {editing.saving && <Spinner aria-hidden data-icon="inline-start" />}
            Save
          </Button>
        </div>
      </div>
    );
  } else if (excerpts.length > 0) {
    content = (
      <div
        key={part}
        data-slot="thread-context-content"
        className="flex max-h-80 flex-col divide-y overflow-y-auto rounded-lg border px-3"
      >
        {groupExcerpts(excerpts, part, Boolean(data.hasEdit)).map((group) => (
          <div
            key={group.kind === "single" ? group.excerpt.id : group.key}
            className="py-3"
          >
            {group.kind === "single" ? (
              <Excerpt
                part={part}
                excerpt={group.excerpt}
                editedBy={
                  group.excerpt.ownEdit === false ? undefined : data.editedBy
                }
                aggregateChanges={
                  group.excerpt.ownEdit === false ? undefined : aggregateChanges
                }
              />
            ) : (
              <ExcerptGroupView part={part} group={group} />
            )}
          </div>
        ))}
      </div>
    );
  } else {
    content = (
      <p className="text-sm text-muted-foreground">{emptyParts[part]}</p>
    );
  }

  const status =
    state === "updating" ? (
      <>
        <Spinner className="size-3" />
        Updating...
      </>
    ) : state === "failed" ? (
      data.updatedAt && `Last successful update · ${data.updatedAt}`
    ) : original ? (
      "Original text"
    ) : (
      data.updatedAt && `Updated ${data.updatedAt}`
    );

  return (
    <DialogContent className="sm:w-11/12 sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Thread context</DialogTitle>
        <DialogDescription className="text-xs">
          Preview the context available from this post. Check a run’s work log
          to see what was sent.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        <Tabs
          value={part}
          onValueChange={(next) => {
            const tab = partTabs.find((item) => item.value === next);
            if (tab && !editing?.saving) onPartChange?.(tab.value);
          }}
        >
          <TabsList variant="line" activateOnFocus aria-label="Thread context">
            {partTabs.map((tab) => (
              <TabsTrigger
                key={tab.value}
                ref={tab.value === part ? activeTab : undefined}
                value={tab.value}
                disabled={editing?.saving}
                aria-description={
                  dirtyParts.includes(tab.value) ? "Unsaved changes" : undefined
                }
              >
                {tab.label}
                {dirtyParts.includes(tab.value) && (
                  <span
                    aria-hidden="true"
                    title="Unsaved changes"
                    className="size-1.5 rounded-full bg-foreground"
                  />
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {state !== "error" && state !== "loading" && (
          <div className="flex min-h-7 items-center gap-1">
            <p className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
              {status}
            </p>
            {editable && !editing && (
              <Button
                ref={editAction}
                variant="ghost"
                size="sm"
                onClick={() => {
                  editRequested.current = true;
                  onEdit?.(part);
                }}
              >
                <PencilIcon data-icon="inline-start" />
                Edit
              </Button>
            )}
            {editable && data.hasEdit && !editing && (
              <ResetButton
                key={part}
                trigger={resetAction}
                part={part}
                description={resetScope[part]}
                onConfirm={() => {
                  resetting.current = part;
                  onReset?.(part);
                }}
              />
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
        )}
        {part === "earlier" &&
          earlier.builtFrom.length > 0 &&
          !editing &&
          state !== "error" && (
            <p className="flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
              Built from
              {earlier.builtFrom.map((source, index) => (
                <span
                  key={source.id ?? source.label}
                  className="min-w-0 max-w-full"
                >
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto max-w-full p-0 text-left whitespace-normal wrap-anywhere"
                    onClick={source.onOpen}
                  >
                    {source.label}
                  </Button>
                  {index < earlier.builtFrom.length - 1 && ","}
                </span>
              ))}
            </p>
          )}
        {data.resetFailed && !editing && (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden />
            <AlertTitle>
              Couldn’t reset {partTabs.find((t) => t.value === part)?.label}.
              Your edit is unchanged.
            </AlertTitle>
          </Alert>
        )}
        {state === "failed" && (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden />
            <AlertTitle>Couldn't update the summary.</AlertTitle>
            <RetryButton
              pending={retrying}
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

function ExcerptGroupView({
  part,
  group,
}: {
  part: ThreadContextPart;
  group: Exclude<ExcerptGroup, { kind: "single" }>;
}) {
  const changed = group.excerpts.length;
  return (
    <div
      data-slot="context-excerpt-group"
      data-kind={group.kind}
      className="flex min-w-0 flex-col gap-3"
    >
      {group.kind === "changes" ? (
        <p className="text-xs font-medium text-badge-amber-foreground">
          {changed === 1
            ? "1 change since edit"
            : `${changed} changes since edit`}
        </p>
      ) : group.kind === "outside" ? (
        <p className="text-xs font-medium text-foreground">
          Replies outside this summary
        </p>
      ) : (
        <p className="text-xs font-medium text-foreground">Shared original</p>
      )}
      <div
        className={
          group.kind === "shared"
            ? "flex min-w-0 flex-col gap-3 border-l pl-3"
            : "flex min-w-0 flex-col gap-3"
        }
      >
        {group.excerpts.map((excerpt) => (
          <Excerpt key={excerpt.id} part={part} excerpt={excerpt} />
        ))}
      </div>
    </div>
  );
}

function Excerpt({
  part,
  excerpt,
  editedBy,
  aggregateChanges,
}: {
  part: ThreadContextPart;
  excerpt: ThreadContextExcerpt;
  editedBy?: string;
  aggregateChanges?: number;
}) {
  if (excerpt.kind === "removed")
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        {excerpt.protectedOrigin && (
          <LockIcon aria-hidden className="size-4 shrink-0" />
        )}
        This post is no longer available.
      </p>
    );
  const summary = excerpt.kind === "summary";
  const edited = excerpt.kind === "edited";
  const replies = Boolean((summary || edited) && excerpt.coversReplies);
  const coverage =
    replies && excerpt.count
      ? plural(excerpt.count, "reply", "replies")
      : undefined;
  const editor =
    editedBy && !excerpt.shared ? `Edited by ${editedBy}` : "Edited";
  const label = edited
    ? editor
    : summary
      ? coverage
        ? `Summary of ${coverage}`
        : "Summary"
      : excerpt.author;
  const openLabel = replies ? "Open replies" : "Open post";
  const hasHeader = label || excerpt.onOpen || excerpt.at || excerpt.private;
  return (
    <div
      data-slot="context-excerpt"
      data-kind={excerpt.kind}
      data-part={part}
      className="flex min-w-0 flex-col gap-1"
    >
      {hasHeader && (
        <div className="flex min-h-6 min-w-0 items-center gap-2">
          <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {label && (
              <span className="min-w-0 font-medium text-foreground wrap-anywhere">
                {label}
              </span>
            )}
            {excerpt.private && <ThreadStatusBadge status="private" />}
            {edited && coverage && <span>Summary of {coverage}</span>}
            {edited &&
              !excerpt.shared &&
              aggregateChanges !== undefined &&
              aggregateChanges > 0 && (
                <span>
                  {plural(aggregateChanges, "change", "changes")} since edit
                </span>
              )}
            {replies && excerpt.coveredThrough && (
              <span>Through {excerpt.coveredThrough}</span>
            )}
            {!edited && !summary && excerpt.at && <span>{excerpt.at}</span>}
          </p>
          {excerpt.onOpen && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={openLabel}
                    onClick={excerpt.onOpen}
                    className="text-muted-foreground"
                  />
                }
              >
                <ArrowUpRightIcon />
              </TooltipTrigger>
              <TooltipContent>{openLabel}</TooltipContent>
            </Tooltip>
          )}
        </div>
      )}
      <ThreadBody>{excerpt.content}</ThreadBody>
    </div>
  );
}

// `Reset` names what is thrown away and what replaces it before it rebuilds the part.
function ResetButton({
  trigger,
  part,
  description,
  onConfirm,
}: {
  part: ThreadContextPart;
  trigger: React.RefObject<HTMLButtonElement | null>;
  description: string;
  onConfirm: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const cancel = React.useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        size="sm"
        onClick={() => setOpen(true)}
      >
        <RotateCcwIcon data-icon="inline-start" />
        Reset
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        {/* Base UI hides nested backdrops by default. Use the standard overlay. */}
        <AlertDialogPortal>
          <AlertDialogOverlay forceRender />
        </AlertDialogPortal>
        <AlertDialogContent initialFocus={cancel} finalFocus={trigger}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Reset {partTabs.find((t) => t.value === part)?.label}?
            </AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancel}>Cancel</AlertDialogCancel>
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

export function ThreadContextDiscardDialog({
  parts,
  onKeepEditing,
  onDiscard,
}: {
  parts: ReadonlyArray<ThreadContextPart>;
  onKeepEditing: () => void;
  onDiscard: () => void;
}) {
  const cancelClose = React.useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onKeepEditing();
      }}
    >
      <AlertDialogPortal>
        <AlertDialogOverlay forceRender />
      </AlertDialogPortal>
      <AlertDialogContent initialFocus={cancelClose}>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription>
            Closing Thread context will discard your edits to{" "}
            {new Intl.ListFormat("en").format(
              partTabs
                .filter(({ value }) => parts.includes(value))
                .map(({ label }) => label),
            )}
            .
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelClose}>Keep editing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDiscard}>
            Discard
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
