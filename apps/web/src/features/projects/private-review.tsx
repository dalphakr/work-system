import { useQueryClient } from "@tanstack/react-query";
import { MarkdownEditor } from "@work-system/editor";
import { MarkdownView } from "@work-system/markdown";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  privateReviewCommands as c,
  type PrivateReview,
} from "@work-system/protocol/projects";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { ComposerReviewAction } from "@work-system/ui/patterns/composer/composer-context";
import { MakePublicDialog } from "@work-system/ui/patterns/thread/make-public-dialog";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { useState } from "react";
import type { ScreenProps } from "../../feature";
import { isIPad } from "../../ipad/platform";
import { LoadErrorEmpty } from "../../load-error";
import { useConfirmedPublication } from "../conversations/confirmed-publication";
import { workspaceConversationLinks } from "../conversations/conversation-link";
import { PublicationReopen } from "../conversations/publication-reopen";
import { postTimestamp } from "../timestamps";
import { projectKey, useAction, useData } from "./data";

type Action = "edit" | "delete" | "publish";
const resultLabel = {
  comment: "Comment",
  approve: "Approve",
  request_changes: "Request changes",
};

export function PrivateReviewRow({
  p,
  review,
  dataVersion,
  size,
  writable,
  channel,
  commentOnlyReason,
}: {
  p: ScreenProps;
  review: PrivateReview;
  /** The current version of a data-only pull request; edits review it. */
  dataVersion?: number;
  size?: ThreadSize;
  writable: boolean;
  channel: string;
  commentOnlyReason?: string;
}) {
  const [dialog, setDialog] = useState<{
    action: Action;
    original: PrivateReview;
  }>();
  const open = (action: Action) => setDialog({ action, original: review });
  return (
    <>
      <ThreadRow
        size={size}
        author={p.session.member}
        status="private"
        {...postTimestamp(review.createdAt, review.version > 1)}
        headerAction={
          <span className="text-sm text-muted-foreground">
            {resultLabel[review.verdict]}
            {dataVersion !== undefined &&
              review.expectedDataVersion !== undefined &&
              ` · Data version ${review.expectedDataVersion}`}
          </span>
        }
        actions={
          writable && (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  p.navigate(
                    { kind: "thread", id: review.id },
                    { target: "drawer" },
                  )
                }
              >
                Reply
              </Button>
              <Button variant="ghost" size="sm" onClick={() => open("edit")}>
                Edit review
              </Button>
              <Button variant="ghost" size="sm" onClick={() => open("delete")}>
                Delete review
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => open("publish")}
              >
                Submit review
              </Button>
            </>
          )
        }
      >
        <MarkdownView source={review.body} />
        {review.dataComments?.map((comment) => (
          <div key={comment.id} className="border-l border-border pl-3">
            <span className="text-sm text-muted-foreground">
              {comment.data_anchor.column ?? "Row comment"}
            </span>
            <MarkdownView source={comment.body} />
          </div>
        ))}
        {review.comments.map((line) => (
          <div key={line.id} className="border-l border-border pl-3">
            <span className="text-sm text-muted-foreground">
              {line.path}:{line.line}
            </span>
            <MarkdownView source={line.body} />
          </div>
        ))}
      </ThreadRow>
      {writable &&
        dialog &&
        (!dialog.original.dataComments?.length ||
          review.dataComments !== undefined) && (
          <ReviewDialog
            p={p}
            original={dialog.original}
            dataVersion={dataVersion}
            action={dialog.action}
            channel={channel}
            commentOnlyReason={commentOnlyReason}
            close={() => setDialog(undefined)}
          />
        )}
    </>
  );
}

export function ReviewDialog({
  p,
  original,
  dataVersion,
  action,
  channel,
  commentOnlyReason,
  close,
}: {
  p: ScreenProps;
  original: PrivateReview;
  dataVersion?: number;
  action: Action;
  channel: string;
  commentOnlyReason?: string;
  close: () => void;
}) {
  const [body, setBody] = useState(original.body);
  const [comments, setComments] = useState(original.comments);
  const [dataComments, setDataComments] = useState(original.dataComments);
  const [verdict, setVerdict] = useState(original.verdict);
  const mutation = useAction(p);
  const client = useQueryClient();
  const publication = useConfirmedPublication(
    p,
    action === "publish" ? `${original.id}:${original.version}` : undefined,
  );
  const { scope, setScope, includeWorkLogs, setIncludeWorkLogs } = publication;
  const thread = useData(
    p,
    conversationCommands.getThread,
    { threadId: original.id },
    action === "publish",
  );
  const ref = {
    id: original.id,
    pullId: original.pullId,
    expectedVersion: original.version,
  };
  const saveVerdict = commentOnlyReason ? "comment" : verdict;
  const error = mutation.error?.message;
  function run(fn: () => Promise<unknown>) {
    if (!mutation.isPending) mutation.mutate(fn, { onSuccess: close });
  }
  const onOpenChange = (open: boolean) => {
    if (!open && !mutation.isPending && !publication.busy()) {
      publication.forget();
      close();
    }
  };
  if (action === "publish") {
    if (publication.stale)
      return (
        <PublicationReopen
          publication={publication}
          title="Submit this review?"
          action="Submit review"
          close={close}
          refresh={async (signal) => {
            const fresh = await p.command(
              c.get,
              { id: original.id, pullId: original.pullId },
              signal,
            );
            if (fresh.version !== original.version)
              throw Error("The review changed.");
            await thread.refetch({ throwOnError: true });
          }}
        />
      );
    if (!thread.data || thread.error)
      return (
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Submit this review?</DialogTitle>
            </DialogHeader>
            <DialogBody>
              {thread.error ? (
                <LoadErrorEmpty
                  message="Couldn't load this review."
                  error={thread.error}
                  onRetry={() => void thread.refetch()}
                />
              ) : (
                <p role="status">Loading review…</p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button disabled>Submit review</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      );
    const count = Math.max(
      0,
      thread.data.privateReplyCount -
        original.comments.length -
        (original.dataComments?.length ?? 0),
    );
    const effectiveScope = isIPad() && !count ? "thread_only" : scope;
    const isAiThread =
      !!thread.data.thread.agentPostKind || !!thread.data.thread.authorAgent;
    return (
      <MakePublicDialog
        open
        onOpenChange={onOpenChange}
        target={{
          kind: "review",
          result:
            original.verdict === "request_changes"
              ? "request-changes"
              : original.verdict,
          inlineCommentCount:
            original.comments.length + (original.dataComments?.length ?? 0),
        }}
        location={channel}
        scope={scope}
        onScopeChange={setScope}
        agent={
          isAiThread
            ? {
                includeWorkLogs,
                onIncludeWorkLogsChange: setIncludeWorkLogs,
              }
            : undefined
        }
        privateReplyCount={count}
        waitingToSync={publication.offline}
        error={
          publication.error
            ? { step: "Couldn't submit review", reason: publication.error }
            : undefined
        }
        publishing={publication.pending || (isIPad() && thread.isFetching)}
        onConfirm={() =>
          publication.confirm(
            (signal) =>
              p.command(
                c.publish,
                {
                  ...ref,
                  scope: effectiveScope,
                  includeWorkLogs:
                    isAiThread &&
                    effectiveScope === "with_replies" &&
                    includeWorkLogs,
                },
                signal,
              ),
            async () => {
              await client.invalidateQueries({ queryKey: projectKey(p) });
              close();
            },
          )
        }
      />
    );
  }
  if (action === "delete") {
    return (
      <AlertDialog open onOpenChange={onOpenChange}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this private review?</AlertDialogTitle>
            <AlertDialogDescription>
              This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && <p role="alert">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutation.isPending}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={mutation.isPending}
              onClick={() => run(() => p.command(c.remove, ref))}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit private review</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid gap-3" inert={mutation.isPending}>
          <ComposerReviewAction
            value={
              saveVerdict === "request_changes"
                ? "request-changes"
                : saveVerdict
            }
            onValueChange={(value) =>
              setVerdict(
                value === "request-changes" ? "request_changes" : value,
              )
            }
            commentOnlyReason={commentOnlyReason}
          />
          <MarkdownEditor
            value={body}
            onChange={setBody}
            layout="message"
            ariaLabel="Review summary"
            resolveConversationLink={workspaceConversationLinks}
          />
          {dataComments?.map((comment, index) => {
            const label = comment.data_anchor.column ?? "row";
            const id = comment.id;
            return (
              <div key={id} className="grid gap-1">
                <label htmlFor={id}>Comment on {label}</label>
                <Textarea
                  id={id}
                  value={comment.body}
                  onChange={(e) =>
                    setDataComments(
                      dataComments.map((item, i) =>
                        i === index ? { ...item, body: e.target.value } : item,
                      ),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove comment on ${label}`}
                  onClick={() =>
                    setDataComments(dataComments.filter((_, i) => i !== index))
                  }
                >
                  Remove
                </Button>
              </div>
            );
          })}
          {comments.map((line) => (
            <div key={line.id} className="grid gap-1">
              <label htmlFor={line.id}>
                {line.path}:{line.line}
              </label>
              <Textarea
                id={line.id}
                value={line.body}
                onChange={(e) =>
                  setComments(
                    comments.map((item) =>
                      item.id === line.id
                        ? { ...item, body: e.target.value }
                        : item,
                    ),
                  )
                }
              />
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove comment on ${line.path}:${line.line}`}
                onClick={() =>
                  setComments(comments.filter((item) => item.id !== line.id))
                }
              >
                Remove
              </Button>
            </div>
          ))}
          {error && <p role="alert">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={mutation.isPending}
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            disabled={
              mutation.isPending ||
              comments.some((line) => !line.body.trim()) ||
              dataComments?.some((line) => !line.body.trim()) ||
              (!body.trim() &&
                !comments.length &&
                !dataComments?.length &&
                saveVerdict !== "approve")
            }
            onClick={() =>
              run(() =>
                p.command(c.save, {
                  ...ref,
                  headSha: original.headSha,
                  expectedDataVersion:
                    dataVersion ?? original.expectedDataVersion,
                  dataComments,
                  body,
                  comments,
                  verdict: saveVerdict,
                }),
              )
            }
          >
            Save changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
