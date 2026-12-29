import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  CircleAlertIcon,
  CloudOffIcon,
  GitPullRequestIcon,
  MessageSquareCheckIcon,
} from "lucide-react";

/** Values of `thread.publish`'s `scope` (01 V-06). */
export type MakePublicScope = "thread_only" | "with_replies";

const scopes: MakePublicScope[] = ["thread_only", "with_replies"];

/**
 * What the Dialog makes public (04 공개 전환 Dialog).
 * - thread: a Private thread or reply
 * - pull-request: a Private PR thread. Making it public pushes the branch and opens the pull request.
 * - review: a Private review. Making it public submits it to GitHub.
 */
export type MakePublicTarget =
  | { kind: "thread" }
  | {
      kind: "pull-request";
      /** The branch that gets pushed. */
      branch: string;
      /** Files the pull request changes. */
      fileCount: number;
      /** Tables whose data changes the pull request includes (04 10-4, 08 DR-17). */
      tableCount?: number;
      /** The Private Issue that becomes public with it, such as `PRA-001`. */
      privateIssueId?: string;
    }
  | {
      kind: "review";
      result: "approve" | "request-changes" | "comment";
      inlineCommentCount: number;
    };

export interface MakePublicDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  target?: MakePublicTarget;
  /** The channel in location wording, such as `# 잡담`. */
  location: string;
  /** Private replies under the thread. With none, the Dialog doesn't ask the scope (01 V-06). */
  privateReplyCount: number;
  scope?: MakePublicScope;
  onScopeChange?: (scope: MakePublicScope) => void;
  /** A thread written with the local Agent (04 11-3, 11-4). */
  agent?: {
    /** Shown under `Thread and all replies` while it is picked. */
    includeWorkLogs: boolean;
    onIncludeWorkLogsChange?: (checked: boolean) => void;
    /** A run hasn't finished, so the replies can't be made public yet. */
    running?: boolean;
  };
  /** Posts that aren't on the server yet block publishing (04 11-4, 13-4). */
  waitingToSync?: boolean;
  /** The confirm button shows a Spinner and turns off. */
  publishing?: boolean;
  /** The preview is unavailable. Keep Cancel usable without showing a spinner. */
  confirmDisabled?: boolean;
  /** The step that failed and why, such as `Couldn't push PRA-001-dashboard`. */
  error?: { step: string; reason: string };
  onConfirm?: () => void;
}

const titles = {
  thread: "Make this thread public?",
  "pull-request": "Create this pull request?",
  review: "Submit this review?",
};

const confirmLabels = {
  thread: "Make public",
  "pull-request": "Create pull request",
  review: "Submit review",
};

const reviewResults = {
  approve: "Approve",
  "request-changes": "Request changes",
  comment: "Comment",
};

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** Confirms making a Private thread public, with how far it goes (01 공개 전환 Dialog, 04). */
export function MakePublicDialog({
  open,
  onOpenChange,
  target = { kind: "thread" },
  location,
  privateReplyCount,
  scope = "thread_only",
  onScopeChange,
  agent,
  waitingToSync = false,
  publishing = false,
  confirmDisabled = false,
  error,
  onConfirm,
}: MakePublicDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="make-public-dialog">
        <DialogHeader>
          <DialogTitle>{titles[target.kind]}</DialogTitle>
          <DialogDescription>
            Everyone who can view {location} will see it. You can't make it
            private again.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {target.kind === "pull-request" ? (
            <div
              data-slot="make-public-pull-request"
              className="flex flex-col gap-2"
            >
              <Item variant="outline" size="sm">
                <ItemMedia>
                  <GitPullRequestIcon className="size-4" />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="block w-full truncate">
                    {target.branch}
                  </ItemTitle>
                  <ItemDescription>
                    {target.tableCount
                      ? `${plural(target.fileCount, "file")} · ${plural(target.tableCount, "table")}`
                      : plural(target.fileCount, "file")}
                  </ItemDescription>
                </ItemContent>
              </Item>
              {target.privateIssueId ? (
                <p className="text-paragraph-small text-muted-foreground">
                  {target.privateIssueId} will be made public too.
                </p>
              ) : null}
            </div>
          ) : null}
          {target.kind === "review" ? (
            <Item data-slot="make-public-review" variant="outline" size="sm">
              <ItemMedia>
                <MessageSquareCheckIcon className="size-4" />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{reviewResults[target.result]}</ItemTitle>
                <ItemDescription>
                  {plural(target.inlineCommentCount, "inline comment")}
                </ItemDescription>
              </ItemContent>
            </Item>
          ) : null}
          {privateReplyCount > 0 ? (
            <RadioGroup
              data-slot="make-public-scope"
              value={scope}
              onValueChange={(value) => {
                const picked = scopes.find((candidate) => candidate === value);
                if (picked !== undefined) {
                  onScopeChange?.(picked);
                }
              }}
            >
              <Field orientation="horizontal">
                <RadioGroupItem
                  value="thread_only"
                  id="make-public-thread-only"
                />
                <FieldLabel htmlFor="make-public-thread-only">
                  Thread only
                </FieldLabel>
              </Field>
              <Field orientation="horizontal" data-disabled={agent?.running}>
                <RadioGroupItem
                  value="with_replies"
                  id="make-public-with-replies"
                  disabled={agent?.running}
                />
                <FieldContent>
                  <FieldLabel htmlFor="make-public-with-replies">
                    Thread and all replies ({privateReplyCount})
                  </FieldLabel>
                  {agent?.running ? (
                    <FieldDescription>
                      Wait for the agent to finish.
                    </FieldDescription>
                  ) : null}
                </FieldContent>
              </Field>
              {agent && scope === "with_replies" ? (
                <Field orientation="horizontal" className="pl-6">
                  <Checkbox
                    id="make-public-work-logs"
                    checked={agent.includeWorkLogs}
                    onCheckedChange={(checked) =>
                      agent.onIncludeWorkLogsChange?.(checked)
                    }
                  />
                  <FieldContent>
                    <FieldLabel htmlFor="make-public-work-logs">
                      Include work logs
                    </FieldLabel>
                    <FieldDescription>
                      Commands, outputs, and file names from the agent's work.
                    </FieldDescription>
                  </FieldContent>
                </Field>
              ) : null}
            </RadioGroup>
          ) : null}
          {waitingToSync ? (
            <p
              data-slot="make-public-waiting"
              className="flex items-center gap-2 text-paragraph-small text-muted-foreground"
            >
              <CloudOffIcon aria-hidden className="size-4" />
              Waiting to sync.
            </p>
          ) : null}
          {error ? (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertTitle>{error.step}</AlertTitle>
              <AlertDescription>{error.reason}</AlertDescription>
            </Alert>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button
            disabled={publishing || waitingToSync || confirmDisabled}
            onClick={onConfirm}
          >
            {publishing ? <Spinner /> : null}
            {confirmLabels[target.kind]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
