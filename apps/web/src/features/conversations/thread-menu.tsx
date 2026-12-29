import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownEditor } from "@work-system/editor";
import {
  type ConversationChannel,
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { issueCommands } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { FieldError } from "@work-system/ui/components/ui/field";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { DeleteThreadDialog } from "@work-system/ui/patterns/thread/delete-thread-dialog";
import { MakePublicDialog } from "@work-system/ui/patterns/thread/make-public-dialog";
import { useState } from "react";
import { failureText, notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform.ts";
import { account } from "../../ipad/repository/identity";
import { hasLocalRuntime, localCommand } from "../local/client";
import { useData } from "../projects/data";
import { useComposerError } from "./composer-error";
import { useConfirmedPublication } from "./confirmed-publication";
import { key } from "./data";
import { EmojiPicker, takePressedButton } from "./emoji-picker";
import { useFileMentionSelection } from "./file-mention-selection";
import { ConversationFileMentions } from "./file-mentions";
import { dropLocal } from "./local-posts";
import { PrivatePullDialog } from "./private-pull-dialog";
import { PublicationReopen } from "./publication-reopen";
import { ShareThread } from "./share";
import {
  useDisplayedThreadReactions,
  useThreadReaction,
} from "./thread-reactions";
import { UploadCancelled, useUploads } from "./upload-queue";
export type Operation =
  | "edit"
  | "delete"
  | "share"
  | "create-issue-in-project"
  | "react"
  | "publish"
  | "follow"
  | "later"
  | "unread";
export interface Selected {
  thread: ConversationThread;
  operation: Operation;
  /** Where the emoji picker opens. Defaults to the button that was clicked. */
  anchor?: Element | null;
}
interface Props extends ScreenProps {
  selected: Selected;
  channel: ConversationChannel;
  onClose: () => void;
  parentPrivate: boolean;
  agentRunning?: boolean;
  agentWaitingToSync?: boolean;
}
export function ThreadMenu(p: Props) {
  const { thread } = p.selected;
  const action = p.selected.operation;
  const [body, setBody] = useState(action === "edit" ? thread.body : "");
  const mentions = useFileMentionSelection(body, thread.file_mentions);
  const uploads = useUploads(p, body);
  const [uploadMessage, setUploadMessage] = useState("");
  const uploadError = (e: unknown) => {
    if (!(e instanceof UploadCancelled))
      setUploadMessage(
        e instanceof Error ? e.message : "Couldn't insert the attachment.",
      );
  };

  const tabletEdit = isIPad() && action === "edit";
  const editKey = useQuery({
    queryKey: [...key(p), "send-key"],
    queryFn: () => p.command(c.getSendKey, {}),
    enabled: tabletEdit,
  });
  const publication = useConfirmedPublication(
    p,
    action === "publish" && thread.type !== "pr" ? thread.id : undefined,
  );
  const { scope, setScope, includeWorkLogs, setIncludeWorkLogs } = publication;
  const publishPreview = useQuery({
    queryKey: [...key(p), "thread", thread.id],
    queryFn: ({ signal }) =>
      p.command(c.getThread, { threadId: thread.id }, signal),
    enabled: action === "publish" && thread.type !== "pr",
  });
  const [anchor] = useState(() => p.selected.anchor ?? takePressedButton());
  // Deleting an Issue thread also removes the Issue (03 IS-18).
  const deletedIssue = useData(
    p,
    issueCommands.get,
    { threadId: thread.id },
    action === "delete" && !!thread.isIssue,
  );
  const client = useQueryClient();
  const toast = useFrameToastManager();
  const reaction = useThreadReaction(p);
  const displayedReactions = useDisplayedThreadReactions(p);
  const mutation = useMutation({
    mutationFn: async () => {
      const input = { threadId: thread.id };
      if (action === "edit")
        await p.command(c.editThread, {
          ...input,
          body,
          file_mentions: mentions.files,
        });
      if (action === "delete") {
        // 04 4-12: deleting an AI thread stops active runs and removes the device session link.
        if (thread.agentPostKind === "thread" && hasLocalRuntime()) {
          await localCommand("local.agent.deleteThread", {
            threadId: thread.id,
            expectedMemberId: p.session.member.id,
          }).catch(() => {});
        }
        await p.command(c.deleteThread, input);
        await dropLocal(p.session, thread.id);
      }
      if (action === "follow")
        await p.command(thread.isFollowing ? c.unfollow : c.follow, input);
      if (action === "later")
        await p.command(thread.savedState ? c.unsave : c.save, input);
      if (action === "unread")
        await p.command(c.markRead, {
          ...input,
          channelId: thread.channelId,
          unread: true,
        });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: key(p) });
      p.onClose();
    },
    // 01 삭제 확인: a failed delete closes the Dialog and says so in a toast.
    onError: (error) => {
      if (action !== "delete") return;
      p.onClose();
      notifyFailure(toast, "Couldn't delete this thread.", error, () => {
        mutation.mutate();
      });
    },
  });
  const editError = useComposerError(
    uploadMessage,
    action === "edit" && mutation.error
      ? failureText("Couldn't save changes.", mutation.error)
      : undefined,
  );
  const canSave =
    !mutation.isPending &&
    !uploads.busy &&
    (!!body.trim() || (tabletEdit && !!thread.shared));
  const labels = {
    follow: thread.isFollowing ? "Unfollow thread" : "Follow thread",
    later: thread.savedState ? "Remove from Later" : "Save for later",
    unread: "Mark as unread",
    edit: "Edit message",
    share: "Share thread",
    "create-issue-in-project": "Create issue in project",
    publish: "Make this thread public?",
  };
  if (action === "publish" && thread.type === "pr")
    return (
      <PrivatePullDialog
        {...p}
        thread={thread}
        channelName={`# ${p.channel.name}`}
        close={p.onClose}
      />
    );
  if (action === "publish" && publication.stale)
    return (
      <PublicationReopen
        publication={publication}
        title={labels.publish}
        action="Make public"
        close={p.onClose}
        refresh={async () => {
          const fresh = await publishPreview.refetch({ throwOnError: true });
          if (
            !fresh.data?.thread.isPrivate ||
            fresh.data.thread.id !== thread.id
          )
            throw Error("This thread is no longer private.");
        }}
      />
    );
  if (action === "publish")
    return (
      <MakePublicDialog
        open
        onOpenChange={(open) => {
          if (!open && (!isIPad() || !publication.busy())) {
            publication.forget();
            p.onClose();
          }
        }}
        location={`# ${p.channel.name}`}
        privateReplyCount={publishPreview.data?.privateReplyCount ?? 0}
        scope={p.agentRunning ? "thread_only" : scope}
        onScopeChange={setScope}
        agent={
          thread.agentPostKind === "thread"
            ? {
                includeWorkLogs,
                onIncludeWorkLogsChange: setIncludeWorkLogs,
                running: p.agentRunning,
              }
            : undefined
        }
        waitingToSync={p.agentWaitingToSync || publication.offline}
        publishing={
          publication.pending ||
          (publishPreview.isPending && !publication.offline) ||
          (isIPad() && publishPreview.isFetching)
        }
        error={
          publication.error || publishPreview.error
            ? {
                step: "Couldn't make this thread public.",
                reason:
                  publication.error ?? publishPreview.error?.message ?? "",
              }
            : undefined
        }
        onConfirm={
          publishPreview.data &&
          !(isIPad() && (publishPreview.isFetching || publishPreview.isError))
            ? () => {
                const selectedScope =
                  p.agentRunning ||
                  (isIPad() && !publishPreview.data?.privateReplyCount)
                    ? "thread_only"
                    : scope;
                publication.confirm(
                  (signal) =>
                    p.command(
                      c.publishThread,
                      {
                        threadId: thread.id,
                        ...(signal && account(p.session)),
                        scope: selectedScope,
                        includeWorkLogs:
                          thread.agentPostKind === "thread" &&
                          selectedScope === "with_replies" &&
                          includeWorkLogs,
                      },
                      signal,
                    ),
                  async () => {
                    await client.invalidateQueries({ queryKey: key(p) });
                    p.onClose();
                  },
                );
              }
            : undefined
        }
      />
    );
  if (action === "share" || action === "create-issue-in-project")
    return (
      <ShareThread {...p} variant={action} thread={thread} close={p.onClose} />
    );
  if (action === "delete")
    return (
      <DeleteThreadDialog
        open
        onOpenChange={(open) => {
          if (!open) p.onClose();
        }}
        hasReplies={thread.replyCount > 0}
        issueId={deletedIssue.data?.identifier}
        onDelete={
          mutation.isPending || deletedIssue.isLoading
            ? undefined
            : () => mutation.mutate()
        }
      />
    );
  if (action === "react") {
    const pressed = new Set(
      displayedReactions(thread)
        .filter((r) => r.mine)
        .map((r) => r.emoji),
    );
    return (
      <EmojiPicker
        anchor={anchor}
        pressed={pressed}
        busy={reaction.isPending}
        error={reaction.error?.message}
        onPick={(emoji) =>
          reaction.change(
            { threadId: thread.id, emoji, add: !pressed.has(emoji) },
            { onSuccess: p.onClose },
          )
        }
        onClose={p.onClose}
      />
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) p.onClose();
      }}
    >
      <DialogContent data-ipad-edit={tabletEdit ? "" : undefined}>
        <DialogHeader>
          <DialogTitle>{labels[action]}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {action === "edit" && (
            <ConversationFileMentions
              {...p}
              projectId={p.channel.projectId}
              source={body}
              uploads={uploads.body}
            >
              {uploads.status}

              <MarkdownEditor
                layout="message"
                onInsertFiles={uploads.insert}
                onInsertFilesError={uploadError}
                onRemoveUpload={uploads.removeById}
                value={body}
                teamMentions={
                  tabletEdit ? (thread.teamMentions ?? undefined) : undefined
                }
                selfMentionId={tabletEdit ? p.session.member.id : undefined}
                sendKey={tabletEdit ? editKey.data?.sendKey : undefined}
                onSend={
                  tabletEdit
                    ? () => {
                        if (canSave) mutation.mutate();
                      }
                    : undefined
                }
                fileMentions={mentions.files}
                onFileMentionsChange={mentions.change}
                onChange={setBody}
                ariaLabel="Edit message"
              />
            </ConversationFileMentions>
          )}
          {action === "edit"
            ? editError && <FieldError>{editError}</FieldError>
            : mutation.error && (
                <FieldError>{mutation.error.message}</FieldError>
              )}
        </DialogBody>
        <DialogFooter>
          <Button
            variant={tabletEdit ? "outline" : "ghost"}
            onClick={p.onClose}
          >
            Cancel
          </Button>
          <Button
            aria-busy={mutation.isPending}
            disabled={mutation.isPending || (action === "edit" && !canSave)}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending && <Spinner aria-hidden />}
            {
              {
                follow: labels.follow,
                later: labels.later,
                unread: labels.unread,
                edit: "Save",
                publish: "Make public",
              }[action]
            }
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
