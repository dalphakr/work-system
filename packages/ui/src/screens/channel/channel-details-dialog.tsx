import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import type * as React from "react";

export interface ChannelDetailsDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  name: string;
  description?: string;
  /**
   * A channel manager edits the name and description in place (01 C-09).
   * Leave it out for everyone else.
   */
  edit?: {
    name: string;
    onNameChange?: (name: string) => void;
    description: string;
    onDescriptionChange?: (description: string) => void;
    nameTaken?: boolean;
    saving?: boolean;
    onSave?: () => void;
  };
  /** Folder of a project channel. `/` is the top-level folder. Leave it out for a workspace channel. */
  folder?: string;
  /** The main channel of its folder (01 C-21). */
  isMain?: boolean;
  /** The default branch, when the folder isn't in it anymore (01 C-27). */
  folderMissingFrom?: string;
  createdBy: string;
  /** Such as `November 19, 2026`. */
  createdAt: string;
  /** Parent channels from the closest, such as `# 문서` (01 C-22). */
  parentChannels: string[];
  subChannels: string[];
  /** The Context section from patterns/agent (`ChannelContextSection`, 04 채널 Context 보기). */
  context?: React.ReactNode;
  /** Each action shows only for those who may do it. */
  onMoveToFolder?: () => void;
  onSetAsMain?: () => void;
  onLeave?: () => void;
  onArchive?: () => void;
}

/** Channel details (01 채널 정보 Dialog, 04 채널 Context 보기). */
export function ChannelDetailsDialog({
  open,
  onOpenChange,
  name,
  description,
  edit,
  folder,
  isMain = false,
  folderMissingFrom,
  createdBy,
  createdAt,
  parentChannels,
  subChannels,
  context,
  onMoveToFolder,
  onSetAsMain,
  onLeave,
  onArchive,
}: ChannelDetailsDialogProps) {
  const hasActions = Boolean(
    onMoveToFolder || onSetAsMain || onLeave || onArchive,
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="channel-details-dialog" className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle># {name}</DialogTitle>
        </DialogHeader>
        <DialogBody className="max-h-120 overflow-y-auto">
          {edit ? (
            <FieldGroup className="gap-4">
              <Field data-invalid={edit.nameTaken}>
                <FieldLabel htmlFor="channel-details-name">Name</FieldLabel>
                <Input
                  id="channel-details-name"
                  value={edit.name}
                  maxLength={80}
                  aria-invalid={edit.nameTaken}
                  onChange={(event) => edit.onNameChange?.(event.target.value)}
                />
                {edit.nameTaken ? (
                  <FieldError>
                    A channel with this name already exists.
                  </FieldError>
                ) : null}
              </Field>
              <Field>
                <FieldLabel htmlFor="channel-details-description">
                  Description
                </FieldLabel>
                <Textarea
                  id="channel-details-description"
                  value={edit.description}
                  maxLength={250}
                  onChange={(event) =>
                    edit.onDescriptionChange?.(event.target.value)
                  }
                />
              </Field>
              <div className="flex justify-end">
                <Button
                  size="sm"
                  disabled={edit.saving || edit.name.trim() === ""}
                  onClick={edit.onSave}
                >
                  {edit.saving ? <Spinner /> : null}
                  Save
                </Button>
              </div>
            </FieldGroup>
          ) : (
            <DetailRow label="Description">
              {description ? (
                description
              ) : (
                <span className="text-muted-foreground">No description</span>
              )}
            </DetailRow>
          )}
          <Separator />
          <dl data-slot="channel-details-info" className="flex flex-col gap-3">
            {folder ? (
              <DetailRow label="Folder">
                <span className="flex items-center gap-2">
                  {folder}
                  {isMain ? (
                    <Badge variant="secondary">Main channel</Badge>
                  ) : null}
                </span>
                {folderMissingFrom ? (
                  <span className="text-muted-foreground">
                    This folder isn't in {folderMissingFrom}.
                  </span>
                ) : null}
              </DetailRow>
            ) : null}
            <DetailRow label="Created">
              {createdBy} on {createdAt}
            </DetailRow>
            {parentChannels.length > 0 ? (
              <DetailRow label="Parent channels">
                {parentChannels.join(", ")}
              </DetailRow>
            ) : null}
            {subChannels.length > 0 ? (
              <DetailRow label="Sub-channels">
                {subChannels.join(", ")}
              </DetailRow>
            ) : null}
          </dl>
          {context ? (
            <>
              <Separator />
              {context}
            </>
          ) : null}
        </DialogBody>
        {hasActions ? (
          <DialogFooter className="flex-wrap">
            {onMoveToFolder ? (
              <Button variant="outline" onClick={onMoveToFolder}>
                Move to folder
              </Button>
            ) : null}
            {onSetAsMain ? (
              <Button variant="outline" onClick={onSetAsMain}>
                Set as main channel
              </Button>
            ) : null}
            {onLeave ? (
              <Button variant="outline" onClick={onLeave}>
                Leave channel
              </Button>
            ) : null}
            {onArchive ? (
              <Button variant="destructive" onClick={onArchive}>
                Archive channel
              </Button>
            ) : null}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-paragraph-mini font-medium text-muted-foreground">
        {label}
      </dt>
      <dd className="flex flex-col gap-1 text-paragraph-small">{children}</dd>
    </div>
  );
}
