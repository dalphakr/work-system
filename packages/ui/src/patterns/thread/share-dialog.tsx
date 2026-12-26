import { Button } from "@work-system/ui/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { FieldError } from "@work-system/ui/components/ui/field";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import { splitFilePath } from "@work-system/ui/patterns/pr/pr-types";
import {
  ChartLineIcon,
  DatabaseIcon,
  InfoIcon,
  LayersIcon,
  Table2Icon,
  UsersRoundIcon,
} from "lucide-react";
import type * as React from "react";

import { type ThreadPerson, ThreadStackAvatar } from "./thread-parts";

/**
 * - channel: a workspace or project channel
 * - dm, group-dm, self: an open conversation
 * - person: a member without a 1:1 DM yet. Sharing opens one (05 DM-12).
 * - file: the comments of a project file (06 FC-01)
 * - rdb, schema, table, metric-view: a data channel (08 DC-01)
 */
export type ShareTargetKind =
  | "channel"
  | "dm"
  | "group-dm"
  | "self"
  | "person"
  | "file"
  | "rdb"
  | "schema"
  | "table"
  | "metric-view";

export interface ShareTarget {
  id: string;
  kind: ShareTargetKind;
  /**
   * The location wording of v0.1 05: `Project A > # 논의`, `# 전체 공지`,
   * `Anna`, `Anna, James`, `Jinsu Choi (you)`, `Project A > docs/안내.md`,
   * or `Workspace > public > customers`.
   */
  name: string;
  /** The other person of a 1:1 DM, a person without a DM, or the viewer for the self chat. */
  person?: ThreadPerson;
  /**
   * The file of a `file` place. The row shows the file name, then the
   * project and folder in muted text.
   */
  file?: { project: string; path: string };
  /**
   * Someone in the place can't view the original and will see a locked card
   * (`has_viewers_without_access`, 01 D-31). Picking it shows a notice.
   */
  hasViewersWithoutAccess?: boolean;
}

export interface ShareTargetGroup {
  /**
   * `Channels`, `Direct messages`, `People`, `Files`, or `Data` (01
   * 공유 Dialog, D-42). With no search text, Files holds the files opened
   * recently on this device and Data the RDBs the viewer belongs to. Leave
   * Data out before flow 5.
   */
  label: string;
  targets: ShareTarget[];
}

/**
 * @deprecated P-056: a thread can be shared anywhere, so Share to has no
 * limits and the Dialog shows no notice. Kept until the screen stops passing it.
 */
export type ShareRestriction =
  | { kind: "private_project"; project: string }
  | { kind: "direct_message" }
  | { kind: "self" };

export interface ShareDialogProps {
  /**
   * `create-issue-in-project` is the Dialog of a data channel thread's Create
   * issue in project… (08 DC-11). Its places are the viewer's project
   * channels grouped by project, and its composer sends with Create issue.
   */
  variant?: ShareDialogVariant;
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * Places from `thread.shareTargets`: every channel, open conversation, and
   * person the viewer can post to (P-056).
   */
  groups: ShareTargetGroup[];
  /** Shows a Spinner in Share to while the places load. */
  loading?: boolean;
  /** The places couldn't load. Share to shows the message and Retry. */
  loadError?: boolean;
  onRetry?: () => void;
  selectedTargetId?: string;
  onSelectTarget?: (targetId: string) => void;
  /** Search text. Leave it out to let the Dialog keep it. */
  query?: string;
  onQueryChange?: (query: string) => void;
  /** @deprecated P-056 removed the limits on Share to. The Dialog ignores it. */
  restriction?: ShareRestriction;
  /**
   * The Composer with the card of the original. Its send button shares the
   * thread and stays disabled until a place is picked.
   */
  composer: React.ReactNode;
  /** For example `Couldn't share this thread. Can't reach the server.` or `Couldn't create the issue.` */
  error?: string;
}

export type ShareDialogVariant = "share" | "create-issue-in-project";

// Loading, load failure, no places, and no matches read the same in both (08 화면 절).
const variantText = {
  share: {
    title: "Share thread",
    label: "Share to",
    placeholder: "Search places to share",
  },
  "create-issue-in-project": {
    title: "Create issue in project",
    label: "Project channel",
    placeholder: "Search project channels",
  },
} satisfies Record<ShareDialogVariant, Record<string, string>>;

// Share to filters by the name of the place or its group, as typed (01 공유 Dialog).
function matchesName(_value: string, search: string, keywords?: string[]) {
  const query = search.toLowerCase();
  const matched = keywords?.some((keyword) =>
    keyword.toLowerCase().includes(query),
  );
  return matched ? 1 : 0;
}

/** Share thread Dialog: pick where to share, then add a message in the composer. */
export function ShareDialog({
  variant = "share",
  open,
  onOpenChange,
  groups,
  loading = false,
  loadError = false,
  onRetry,
  selectedTargetId,
  onSelectTarget,
  query,
  onQueryChange,
  composer,
  error,
}: ShareDialogProps) {
  const hasTargets = groups.some((group) => group.targets.length > 0);
  const selectedTarget = groups
    .flatMap((group) => group.targets)
    .find((target) => target.id === selectedTargetId);
  const text = variantText[variant];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="share-dialog"
        data-variant={variant}
        className="overflow-hidden sm:max-w-120"
      >
        <DialogHeader>
          <DialogTitle>{text.title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div data-slot="share-to" className="flex flex-col gap-2">
            <span className="text-paragraph-small font-medium">
              {text.label}
            </span>
            <Command
              label={text.label}
              filter={matchesName}
              // No box around the search and the list (P-184). The list
              // reaches 8px into the Dialog padding, so item text lines up
              // with the title while the hover background keeps its inset.
              className="overflow-visible rounded-none! bg-transparent p-0 *:data-[slot=command-input-wrapper]:p-0"
            >
              <CommandInput
                placeholder={text.placeholder}
                value={query}
                onValueChange={onQueryChange}
              />
              <CommandList className="-mx-2 max-h-60">
                {loading ? (
                  <div className="flex justify-center py-6">
                    <Spinner />
                  </div>
                ) : loadError ? (
                  <div className="flex flex-col items-center gap-2 py-6 text-paragraph-small text-muted-foreground">
                    Couldn't load places to share.
                    <Button variant="outline" size="xs" onClick={onRetry}>
                      Try again
                    </Button>
                  </div>
                ) : (
                  <>
                    <CommandEmpty>
                      {hasTargets ? "No matches" : "No places to share"}
                    </CommandEmpty>
                    {groups.map((group) => (
                      <CommandGroup
                        key={group.label}
                        heading={group.label}
                        className="px-0"
                      >
                        {group.targets.map((target) => (
                          <CommandItem
                            key={target.id}
                            value={target.id}
                            keywords={[target.name, group.label]}
                            data-checked={target.id === selectedTargetId}
                            onSelect={() => onSelectTarget?.(target.id)}
                          >
                            <ShareTargetIcon target={target} />
                            <ShareTargetName target={target} />
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    ))}
                  </>
                )}
              </CommandList>
            </Command>
          </div>
          {selectedTarget?.hasViewersWithoutAccess ? (
            // Sharing stays possible; the notice only tells what they'll see (01 D-31).
            <p
              data-slot="share-target-notice"
              className="flex items-start gap-2 text-paragraph-small text-muted-foreground"
            >
              <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              Some people in {selectedTarget.name} can't view the original.
              They'll see a locked card.
            </p>
          ) : null}
          {error ? <FieldError>{error}</FieldError> : null}
        </DialogBody>
        {composer}
      </DialogContent>
    </Dialog>
  );
}

// Channels carry `#` in their location wording, so they get no icon. Data
// channels use the icons of the address table in 08.
function ShareTargetIcon({ target }: { target: ShareTarget }) {
  switch (target.kind) {
    case "group-dm":
      return <UsersRoundIcon />;
    case "file":
      return <FileIcon path={target.file?.path ?? target.name} />;
    case "rdb":
      return <DatabaseIcon />;
    case "schema":
      return <LayersIcon />;
    case "table":
      return <Table2Icon />;
    case "metric-view":
      return <ChartLineIcon />;
    default:
      return target.person ? (
        <span aria-hidden="true" className="flex shrink-0">
          <ThreadStackAvatar person={target.person} />
        </span>
      ) : null;
  }
}

// A file shows its name first so a long folder path truncates instead of the
// name, like the rows of the file menu (06 FN-04).
function ShareTargetName({ target }: { target: ShareTarget }) {
  if (!target.file) {
    return <span className="truncate">{target.name}</span>;
  }
  const { name, folder } = splitFilePath(target.file.path);
  const location = [target.file.project, folder]
    .filter((part) => part !== "")
    .join(" > ");
  return (
    <>
      <span className="shrink-0">{name}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {location}
      </span>
    </>
  );
}
