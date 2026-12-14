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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { useEffect, useId, useRef } from "react";

import { PeoplePicker, type PickablePeople } from "./people-picker";

/**
 * Whether people added to a group DM saw the conversation before they joined.
 * Since P-216 they always do, and only records made before P-216 carry it.
 */
export type GroupDmHistory = "conversation-so-far" | "new-messages-only";

export interface AddPeopleDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The group DM's display name (DM-05). */
  conversationName: string;
  /** Active members who aren't in the group DM yet (05 DM-16). */
  people: PickablePeople;
  selectedIds: string[];
  onSelectedIdsChange?: (ids: string[]) => void;
  query?: string;
  onQueryChange?: (query: string) => void;
  /**
   * @deprecated People you add always see the conversation so far (P-216), so
   * there is no choice. While the Dialog is open without a value, it reports
   * `conversation-so-far` through `onHistoryChange` once, for callers that
   * still send `share_history` from it. Remove both once apps/web stops.
   */
  history?: GroupDmHistory;
  /** @deprecated See `history`. */
  onHistoryChange?: (history: GroupDmHistory) => void;
  /** `channel.addMembers` with the picked people. */
  onAdd?: () => void;
  adding?: boolean;
  /**
   * People `channel.addMembers` turned away because they can't join anymore.
   * They stay picked with `Can't join this conversation` (01 참여자 Dialog).
   */
  unavailableIds?: string[];
  /** Adding failed for another reason. true shows the first sentence alone. A string replaces it with the first sentence and the reason (P-257). */
  addFailed?: boolean | string;
  /** Cancel. Goes back to the Members Dialog. */
  onCancel?: () => void;
}

/**
 * `Add people` of a group DM, opened from its Members Dialog. The people you
 * add see the conversation so far, which the description says before you pick
 * anyone (05 DM 화면, DM-16, P-216).
 */
export function AddPeopleDialog({
  open,
  onOpenChange,
  conversationName,
  people,
  selectedIds,
  onSelectedIdsChange,
  query,
  onQueryChange,
  history,
  onHistoryChange,
  onAdd,
  adding = false,
  unavailableIds = [],
  addFailed = false,
  onCancel,
}: AddPeopleDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const canAdd =
    selectedIds.length > 0 &&
    unavailableIds.every((personId) => !selectedIds.includes(personId)) &&
    !adding;
  useEffect(() => {
    if (open && history === undefined) onHistoryChange?.("conversation-so-far");
  }, [open, history, onHistoryChange]);
  const unavailable = Object.fromEntries(
    unavailableIds.map((personId) => [
      personId,
      "Can't join this conversation",
    ]),
  );

  function add() {
    if (canAdd) {
      onAdd?.();
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="add-people-dialog"
        className="overflow-hidden sm:max-w-120"
        initialFocus={inputRef}
      >
        <DialogHeader>
          <DialogTitle className="truncate">
            Add people to {conversationName}
          </DialogTitle>
          <DialogDescription>
            People you add can see the whole conversation history.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <PeoplePicker
            inputRef={inputRef}
            people={people}
            selectedIds={selectedIds}
            onSelectedIdsChange={onSelectedIdsChange}
            query={query}
            onQueryChange={onQueryChange}
            onSubmit={add}
            unavailable={unavailable}
            emptyText="Everyone in the workspace is already here."
            listClassName="h-56"
          />
          {addFailed && (
            <p role="alert" className="text-paragraph-small text-destructive">
              {typeof addFailed === "string"
                ? addFailed
                : "Couldn't add people."}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={!canAdd} onClick={onAdd}>
            {adding ? (
              <>
                <Spinner />
                Adding
              </>
            ) : (
              "Add"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface ConversationDetailsDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The group DM's display name (DM-05), the Dialog's title. */
  displayName: string;
  /** The name being edited. Empty means no name (05 DM-15). */
  name: string;
  onNameChange?: (name: string) => void;
  /** The other participants in name order, shown as the placeholder of an empty name (DM-05). */
  participantNames: string;
  description: string;
  onDescriptionChange?: (description: string) => void;
  /** `channel.update` is running. */
  saving?: boolean;
  /** Saving failed. The input stays as typed. true shows the first sentence alone. A string replaces it with the first sentence and the reason (P-257). */
  saveFailed?: boolean | string;
  onSave?: () => void;
  createdBy: string;
  /** Such as `November 19, 2026`. */
  createdAt: string;
  /** Opens LeaveConversationDialog (05 DM-17). */
  onLeave?: () => void;
}

/**
 * Conversation details of a group DM. It is the channel details Dialog of 01
 * without the folder, channel hierarchy, and channel actions. Every
 * participant edits the name and description (05 DM 화면, DM-15).
 */
export function ConversationDetailsDialog({
  open,
  onOpenChange,
  displayName,
  name,
  onNameChange,
  participantNames,
  description,
  onDescriptionChange,
  saving = false,
  saveFailed = false,
  onSave,
  createdBy,
  createdAt,
  onLeave,
}: ConversationDetailsDialogProps) {
  const id = useId();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="conversation-details-dialog"
        className="sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle className="truncate">{displayName}</DialogTitle>
        </DialogHeader>
        <DialogBody className="max-h-120 overflow-y-auto">
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
              <Input
                id={`${id}-name`}
                value={name}
                placeholder={participantNames}
                maxLength={80}
                onChange={(event) => onNameChange?.(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
              <Textarea
                id={`${id}-description`}
                value={description}
                maxLength={250}
                onChange={(event) => onDescriptionChange?.(event.target.value)}
              />
            </Field>
            <div className="flex items-center justify-end gap-3">
              {saveFailed ? (
                <p
                  role="alert"
                  className="mr-auto text-paragraph-small text-destructive"
                >
                  {typeof saveFailed === "string"
                    ? saveFailed
                    : "Couldn't save changes."}
                </p>
              ) : null}
              <Button size="sm" disabled={saving} onClick={onSave}>
                {saving ? <Spinner /> : null}
                Save
              </Button>
            </div>
          </FieldGroup>
          <Separator />
          <dl className="flex flex-col gap-1">
            <dt className="text-paragraph-mini font-medium text-muted-foreground">
              Created
            </dt>
            <dd className="text-paragraph-small">
              {createdBy} on {createdAt}
            </dd>
          </dl>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onLeave}>
            Leave conversation
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface LeaveConversationDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** `channel.leave`. The frame then shows the no-access screen (05 DM-17, 02 P-09). */
  onLeave?: () => void;
  leaving?: boolean;
  /** Leaving failed. true shows the first sentence alone. A string replaces it with the first sentence and the reason (P-257). */
  leaveFailed?: boolean | string;
}

/** Confirms leaving a group DM (05 그룹 DM에서 나가기). */
export function LeaveConversationDialog({
  open,
  onOpenChange,
  onLeave,
  leaving = false,
  leaveFailed = false,
}: LeaveConversationDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-slot="leave-conversation-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Leave this conversation?</AlertDialogTitle>
          <AlertDialogDescription>
            You won't be able to see it unless someone adds you back.
          </AlertDialogDescription>
          {leaveFailed && (
            <p role="alert" className="text-paragraph-small text-destructive">
              {typeof leaveFailed === "string"
                ? leaveFailed
                : "Couldn't leave the conversation."}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={leaving}
            onClick={(event) => {
              // Stays open until channel.leave finishes or fails.
              event.preventDefault();
              onLeave?.();
            }}
          >
            {leaving ? <Spinner /> : null}
            Leave
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
