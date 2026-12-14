import { Button } from "@work-system/ui/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@work-system/ui/components/ui/combobox";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { InputGroupAddon } from "@work-system/ui/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import type * as React from "react";

/** `Workspace` or a project the viewer joined. */
export interface ChannelLocation {
  id: string;
  label: string;
}

/** A folder of the project's default branch (01 C-20). */
export interface ChannelFolder {
  /** Path from the repository root. `/` is the top-level folder. */
  path: string;
  /** False when the folder has no channel yet, so the new one becomes its main channel (01 C-21). */
  hasChannels: boolean;
}

export type ChannelFolders =
  | { status: "ready"; items: ChannelFolder[] }
  | { status: "loading" }
  | { status: "error" };

export interface CreateChannelDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** `Workspace` first, then the projects the viewer joined. */
  locations: ChannelLocation[];
  /** Filled in from where the Dialog opened. */
  locationId: string;
  onLocationChange?: (locationId: string) => void;
  /** Folders of a project location. Leave it out for `Workspace`. */
  folders?: ChannelFolders;
  /** The picked folder path. `/` by default. */
  folder?: string;
  onFolderChange?: (path: string) => void;
  name: string;
  onNameChange?: (name: string) => void;
  /** The server answered `name_taken` (01 C-05). */
  nameTaken?: boolean;
  /** Why creating failed for any other reason, shown above the buttons. */
  error?: string;
  description: string;
  onDescriptionChange?: (description: string) => void;
  creating?: boolean;
  onCreate?: () => void;
}

/** Create a channel (01 채널 만들기 Dialog, C-04, C-05, C-20, C-21). */
export function CreateChannelDialog({
  open,
  onOpenChange,
  locations,
  locationId,
  onLocationChange,
  folders,
  folder = "/",
  onFolderChange,
  name,
  onNameChange,
  nameTaken = false,
  error,
  description,
  onDescriptionChange,
  creating = false,
  onCreate,
}: CreateChannelDialogProps) {
  const canCreate = name.trim() !== "" && !creating;

  function createWithShortcut(event: React.KeyboardEvent) {
    if (event.key === "Enter" && event.metaKey && canCreate) {
      event.preventDefault();
      onCreate?.();
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="create-channel-dialog"
        className="sm:max-w-md"
        onKeyDown={createWithShortcut}
      >
        <DialogHeader>
          <DialogTitle>Create a channel</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="create-channel-location">
                Location
              </FieldLabel>
              <Select
                items={locations.map((location) => ({
                  value: location.id,
                  label: location.label,
                }))}
                value={locationId}
                onValueChange={(value) => {
                  if (value !== null) {
                    onLocationChange?.(value);
                  }
                }}
              >
                <SelectTrigger id="create-channel-location" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {locations.map((location) => (
                      <SelectItem key={location.id} value={location.id}>
                        {location.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            {folders ? (
              <FolderField
                folders={folders}
                folder={folder}
                onFolderChange={onFolderChange}
              />
            ) : null}
            <Field data-invalid={nameTaken}>
              <FieldLabel htmlFor="create-channel-name">Name</FieldLabel>
              <Input
                id="create-channel-name"
                value={name}
                maxLength={80}
                aria-invalid={nameTaken}
                onChange={(event) => onNameChange?.(event.target.value)}
              />
              {nameTaken ? (
                <FieldError>
                  A channel with this name already exists.
                </FieldError>
              ) : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="create-channel-description">
                Description{" "}
                <span className="font-normal text-muted-foreground">
                  (optional)
                </span>
              </FieldLabel>
              <Textarea
                id="create-channel-description"
                value={description}
                maxLength={250}
                onChange={(event) => onDescriptionChange?.(event.target.value)}
              />
            </Field>
          </FieldGroup>
          {error ? <FieldError>{error}</FieldError> : null}
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button disabled={!canCreate} onClick={onCreate}>
            {creating ? <Spinner /> : null}
            Create channel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FolderField({
  folders,
  folder,
  onFolderChange,
}: {
  folders: ChannelFolders;
  folder: string;
  onFolderChange?: (path: string) => void;
}) {
  if (folders.status === "error") {
    // The folder list didn't load, so the path is typed (01 채널 만들기 Dialog).
    return (
      <Field>
        <FieldLabel htmlFor="create-channel-folder">Folder</FieldLabel>
        <Input
          id="create-channel-folder"
          value={folder}
          placeholder="docs/api"
          onChange={(event) => onFolderChange?.(event.target.value)}
        />
        <FieldDescription>
          Couldn't load folders. Type the folder path.
        </FieldDescription>
      </Field>
    );
  }

  const items = folders.status === "ready" ? folders.items : [];
  const picked = items.find((item) => item.path === folder);

  return (
    <Field>
      <FieldLabel htmlFor="create-channel-folder">Folder</FieldLabel>
      <Combobox
        items={items.map((item) => item.path)}
        value={folder}
        onValueChange={(value) => {
          if (value !== null) {
            onFolderChange?.(value);
          }
        }}
      >
        <ComboboxInput
          id="create-channel-folder"
          className="w-full"
          showTrigger={folders.status === "ready"}
        >
          {folders.status === "loading" ? (
            <InputGroupAddon align="inline-end">
              <Spinner />
            </InputGroupAddon>
          ) : null}
        </ComboboxInput>
        <ComboboxContent>
          <ComboboxEmpty>No folders found</ComboboxEmpty>
          <ComboboxList>
            {(path: string) => (
              <ComboboxItem key={path} value={path}>
                {path}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {picked && !picked.hasChannels ? (
        <FieldDescription>
          This will be the main channel of {picked.path}.
        </FieldDescription>
      ) : null}
    </Field>
  );
}
