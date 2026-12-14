import { MarkdownEditor } from "@work-system/editor";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Composer,
  type ComposerSendKey,
} from "@work-system/ui/patterns/composer/composer";
import { type ReactNode, useState } from "react";
import { ShareDialog, type ShareDialogProps } from "./share-dialog";
import { jinsu, shareTargetGroups } from "./thread.fixtures";
import {
  type ThreadAction,
  ThreadActions,
  type ThreadActivity,
  type ThreadLinkCounts,
  type ThreadReplyActivity,
} from "./thread-actions";
import {
  type ThreadMenuAction,
  ThreadMenuItems,
  type ThreadMenuItemsProps,
} from "./thread-menu-items";
import type { ThreadPerson, ThreadSize } from "./thread-parts";
import { ThreadRow } from "./thread-row";

export interface ShareOriginal {
  author: ThreadPerson;
  location: string;
  timestamp: string;
  body: string;
}

export const dashboardOriginal: ShareOriginal = {
  author: jinsu,
  location: "Project A > # 논의",
  timestamp: "January 9, 2024",
  body: [
    "Client requested dashboard redesign with focus on mobile responsiveness.",
    "1. New analytics widgets for daily/weekly metrics",
    "2. Simplified navigation menu",
    "3. Dark mode support",
    "4. Timeline: 6 weeks",
    "5. Follow-up meeting scheduled for next Tuesday",
  ].join("\n"),
};

interface ShareDialogExampleProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  original?: ShareOriginal;
}

/** The same Share dialog opens from a row, its context menu, or a detail tab. */
export function ShareDialogExample(props: ShareDialogExampleProps) {
  return <ShareDialogPreview {...props} groups={shareTargetGroups} />;
}

/** Both Share entry points belong to this row and use its original. */
export function ShareRowExample({
  original = dashboardOriginal,
  context = "channel",
  shares = 0,
  replies,
  reactions,
  links,
  size,
  selected,
  isPrivate = false,
  withAgent,
  menu,
  attachments,
  children,
}: {
  original?: ShareOriginal;
  context?: "channel" | "thread";
  shares?: number;
  replies?: ThreadReplyActivity;
  reactions?: ThreadActivity;
  links?: ThreadLinkCounts;
  size?: ThreadSize;
  selected?: boolean;
  isPrivate?: boolean;
  withAgent?: boolean;
  menu?: Omit<
    Partial<ThreadMenuItemsProps>,
    "inChannelFeed" | "isPrivate" | "onAction"
  >;
  attachments?: ReactNode;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  function handleAction(action: ThreadAction | ThreadMenuAction) {
    if (action === "share") setOpen(true);
  }

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger render={<div />} className="block select-text">
          <ThreadRow
            size={size}
            selected={selected}
            author={original.author}
            timestamp={original.timestamp}
            status={isPrivate ? "private" : undefined}
            withAgent={withAgent}
            attachments={attachments}
            actions={
              <ThreadActions
                context={context}
                reactions={reactions}
                replies={replies}
                links={links}
                shares={shares}
                isPrivate={isPrivate}
                onAction={handleAction}
              />
            }
          >
            {children ?? (original.body && <p>{original.body}</p>)}
          </ThreadRow>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-64">
          <ThreadMenuItems
            frame="main"
            inChannelFeed={context === "channel"}
            isAuthor={original.author.name === jinsu.name}
            isPrivate={isPrivate}
            canReply
            canReact
            {...menu}
            onAction={handleAction}
          />
        </ContextMenuContent>
      </ContextMenu>
      <ShareDialogExample
        open={open}
        onOpenChange={setOpen}
        original={original}
      />
    </>
  );
}

/** Initial values let the standalone dialog stories open in a particular state. */
export function ShareDialogPreview({
  variant,
  open,
  onOpenChange,
  original = dashboardOriginal,
  groups,
  loading,
  loadError,
  error,
  initialQuery = "",
  initialTargetId,
  initialMessage = "",
  sending,
  onSend,
}: ShareDialogExampleProps &
  Pick<
    ShareDialogProps,
    "variant" | "groups" | "loading" | "loadError" | "error"
  > & {
    initialQuery?: string;
    initialTargetId?: string;
    initialMessage?: string;
    /** The send button holds a Spinner while the thread is shared. */
    sending?: boolean;
    /** Called with the picked place before the Dialog closes. */
    onSend?: (targetId: string) => void;
  }) {
  const [query, setQuery] = useState(initialQuery);
  const [targetId, setTargetId] = useState(initialTargetId);

  function changeOpen(next: boolean) {
    if (!next) {
      setQuery(initialQuery);
      setTargetId(initialTargetId);
    }
    onOpenChange(next);
  }

  return (
    <ShareDialog
      variant={variant}
      open={open}
      onOpenChange={changeOpen}
      groups={groups}
      loading={loading}
      loadError={loadError}
      error={error}
      query={query}
      onQueryChange={setQuery}
      selectedTargetId={targetId}
      onSelectTarget={setTargetId}
      composer={
        <ShareComposer
          original={original}
          initialMessage={initialMessage}
          sendDisabled={targetId === undefined}
          sendLabel={
            variant === "create-issue-in-project" ? "Create issue" : undefined
          }
          sending={sending}
          onSend={() => {
            if (targetId !== undefined) onSend?.(targetId);
            changeOpen(false);
          }}
        />
      }
    />
  );
}

/** The new post is written by the viewer. Its attached card identifies the original author. */
function ShareComposer({
  original,
  initialMessage,
  sendDisabled,
  sendLabel,
  sending,
  onSend,
}: {
  original: ShareOriginal;
  initialMessage: string;
  sendDisabled: boolean;
  sendLabel?: string;
  sending?: boolean;
  onSend: () => void;
}) {
  const [message, setMessage] = useState(initialMessage);
  const [sendKey, setSendKey] = useState<ComposerSendKey>("enter");
  const placeholder = "Add a message (optional)";

  return (
    <Composer
      size="floating"
      placeholder={placeholder}
      contextBar={{ context: "thread" }}
      privateDisabled
      showSendToChannel={false}
      sendDisabled={sendDisabled}
      sendLabel={sendLabel}
      sending={sending}
      sendKey={sendKey}
      onSendKeyChange={setSendKey}
      onSend={onSend}
      editor={
        <MarkdownEditor
          layout="message"
          ariaLabel={placeholder}
          placeholder={placeholder}
          value={message}
          onChange={setMessage}
          sendKey={sendKey === "enter" ? "enter" : "mod_enter"}
          onSend={sendDisabled ? undefined : onSend}
        />
      }
      sharedThread={{
        author: {
          name: original.author.name,
          imageUrl: original.author.avatarSrc,
        },
        location: original.location,
        postedAt: original.timestamp,
        body: original.body,
      }}
    />
  );
}
