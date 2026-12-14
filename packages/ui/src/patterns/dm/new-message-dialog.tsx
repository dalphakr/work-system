import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Input } from "@work-system/ui/components/ui/input";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { SidebarItemsError } from "@work-system/ui/shell/sidebar-menu";
import type * as React from "react";
import { useRef } from "react";

import { type DmConversation, DmIcon } from "./dm-conversation";
import {
  PeoplePicker,
  type PickablePeople,
  type PickablePerson,
} from "./people-picker";

export type NewMessagePerson = PickablePerson;

/** Active members other than the viewer (05 DM-04, DM-14). */
export type NewMessagePeople = PickablePeople;

export interface NewMessageDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  people: NewMessagePeople;
  /** The picked people, in the order they were picked. There is no limit (05 DM-04). */
  selectedIds: string[];
  onSelectedIdsChange?: (ids: string[]) => void;
  /** Search text. Leave it out to let the Dialog keep it. */
  query?: string;
  onQueryChange?: (query: string) => void;
  /**
   * The group DM's name, shown below the list once two or more people are
   * picked. Empty means no name (05 DM-15).
   */
  name?: string;
  onNameChange?: (name: string) => void;
  /**
   * My group DMs whose participants are exactly the picked people. Opening one
   * doesn't create a new group DM (05 New message Dialog, P-136).
   */
  existingConversations?: (DmConversation & {
    participantNames?: string;
    timestamp?: string;
    timestampTitle?: string;
  })[];
  existingPending?: boolean;
  retryExisting?: () => void;
  onOpenExisting?: (conversationId: string) => void;
  /**
   * The existing conversation being opened (`dm.open` by channelId). Its row
   * shows a Spinner. Set `starting` with it.
   */
  openingExistingId?: string;
  /**
   * `Start conversation` and ⌘Enter. One person calls `dm.open`, two or more
   * `dm.createGroup` with the name. Then close the Dialog and open the DM
   * (05 New message Dialog).
   */
  onStart?: () => void;
  /**
   * `dm.open` or `dm.createGroup` is running, from `Start conversation` or an
   * existing conversation. Both stay disabled so only one request runs.
   */
  starting?: boolean;
  /** Starting failed. The Dialog stays open and shows the message. true shows the first sentence alone. A string replaces it with the first sentence and the reason (P-257). */
  startFailed?: boolean | string;
}

/** Picks people for a 1:1 or group DM (05 New message Dialog, DM-03, DM-04). */
export function NewMessageDialog({
  open,
  onOpenChange,
  people,
  selectedIds,
  onSelectedIdsChange,
  query,
  onQueryChange,
  name = "",
  onNameChange,
  existingConversations = [],
  existingPending = false,
  retryExisting,
  onOpenExisting,
  openingExistingId,
  onStart,
  starting = false,
  startFailed = false,
}: NewMessageDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const isGroup = selectedIds.length > 1;
  const canStart =
    selectedIds.length > 0 && !starting && !(isGroup && existingPending);

  function start() {
    if (canStart) {
      onStart?.();
    }
  }

  function handleNameKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      start();
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="new-message-dialog"
        className="overflow-hidden sm:max-w-120"
        initialFocus={inputRef}
      >
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <PeoplePicker
            inputRef={inputRef}
            people={people}
            selectedIds={selectedIds}
            onSelectedIdsChange={onSelectedIdsChange}
            query={query}
            onQueryChange={onQueryChange}
            onSubmit={start}
            emptyText="Invite people to start a conversation."
            listClassName={isGroup ? "h-56" : "h-72"}
          />
          {/* Without a box around the picker, a line ends the scrolling list (P-193). */}
          {isGroup && <Separator />}
          {isGroup && (
            <Input
              data-slot="new-message-name"
              aria-label="Name"
              placeholder="Name (optional)"
              maxLength={80}
              value={name}
              onChange={(event) => onNameChange?.(event.target.value)}
              onKeyDown={handleNameKeyDown}
            />
          )}
          {isGroup &&
            (existingPending ||
              retryExisting ||
              existingConversations.length > 0) && (
              <section
                data-slot="new-message-existing"
                aria-labelledby="new-message-existing-title"
                className="flex flex-col gap-1"
              >
                <h3
                  id="new-message-existing-title"
                  className="text-paragraph-mini font-medium text-muted-foreground"
                >
                  Existing conversations
                </h3>
                {existingPending && (
                  <Item
                    size="xs"
                    role="status"
                    aria-label="Checking existing conversations"
                  >
                    <Skeleton className="size-4 rounded-full" />
                    <ItemContent className="min-w-0">
                      <Skeleton className="h-3 w-28 max-w-full" />
                      <Skeleton className="h-2 w-40 max-w-full" />
                    </ItemContent>
                  </Item>
                )}
                {retryExisting && (
                  <SidebarItemsError
                    message="Couldn't check existing conversations."
                    className="text-destructive"
                    onRetry={retryExisting}
                  />
                )}
                {existingConversations.map((conversation) => (
                  <Item
                    key={conversation.id}
                    size="xs"
                    render={
                      <button
                        type="button"
                        disabled={starting}
                        onClick={() => onOpenExisting?.(conversation.id)}
                      />
                    }
                    className="w-full text-left hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
                  >
                    <ItemMedia variant="icon">
                      <DmIcon conversation={conversation} size="tab" />
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle className="block w-full truncate">
                        {conversation.name}
                      </ItemTitle>
                      {conversation.participantNames && (
                        <span className="truncate text-xs text-muted-foreground">
                          {conversation.participantNames}
                        </span>
                      )}
                    </ItemContent>
                    {conversation.id === openingExistingId ? (
                      <Spinner className="text-muted-foreground" />
                    ) : (
                      conversation.timestamp && (
                        <span
                          className="shrink-0 text-xs text-muted-foreground"
                          title={conversation.timestampTitle}
                        >
                          {conversation.timestamp}
                        </span>
                      )
                    )}
                  </Item>
                ))}
              </section>
            )}
          {startFailed && (
            <p role="alert" className="text-paragraph-small text-destructive">
              {typeof startFailed === "string"
                ? startFailed
                : "Couldn't start the conversation."}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button disabled={!canStart} onClick={start}>
            {starting && openingExistingId === undefined ? <Spinner /> : null}
            Start conversation
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
