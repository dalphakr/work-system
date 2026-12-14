import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import {
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { LoadErrorEmpty } from "@work-system/ui/screens/structured-data/structured-data-states";
import { HashIcon } from "lucide-react";

export interface AgentCacheChannel {
  id: string;
  name: string;
  /** The project name, or `Workspace` for a workspace channel. */
  group: string;
  /**
   * Joined, used with Write with AI on this device, or holding the member's AI
   * threads (rule 13-11). Checked and off.
   */
  cachedAutomatically?: boolean;
}

export type ChooseChannelsContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  /** Channels the member can see. */
  | { state: "ready"; channels: ReadonlyArray<AgentCacheChannel> };

export interface ChooseChannelsDialogContentProps {
  content: ChooseChannelsContent;
  /** The channels added on this device, besides the automatic ones. */
  chosenIds: ReadonlyArray<string>;
  onChosenIdsChange?: (ids: string[]) => void;
  /** Saves the list on this device (`cache.setChosenChannels`). */
  onSave?: () => void;
  saving?: boolean;
}

const skeletonWidths = ["w-40", "w-28", "w-48", "w-32"];

// Matches the channel name or its project, as typed.
function matchesChannel(_value: string, search: string, keywords?: string[]) {
  const query = search.toLowerCase();
  return keywords?.some((keyword) => keyword.toLowerCase().includes(query))
    ? 1
    : 0;
}

/**
 * Picks more channels for the session cache that agents read on this device
 * (04 Choose channels Dialog, rule 13-11). Put it in a Dialog.
 */
export function ChooseChannelsDialogContent({
  content,
  chosenIds,
  onChosenIdsChange,
  onSave,
  saving = false,
}: ChooseChannelsDialogContentProps) {
  function toggle(id: string) {
    onChosenIdsChange?.(
      chosenIds.includes(id)
        ? chosenIds.filter((chosen) => chosen !== id)
        : [...chosenIds, id],
    );
  }

  return (
    <DialogContent
      data-slot="choose-channels-dialog"
      className="overflow-hidden sm:max-w-120"
    >
      <DialogHeader>
        <DialogTitle>Channels for agents</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <Command
          label="Channels"
          filter={matchesChannel}
          // No box around the search and the list (P-184). The list reaches
          // 8px into the Dialog padding, so item text lines up with the title.
          className="gap-1 overflow-visible rounded-none! bg-transparent p-0 *:data-[slot=command-input-wrapper]:p-0"
        >
          <CommandInput placeholder="Search channels" />
          <CommandList className="-mx-2 h-72 max-h-none">
            {content.state === "loading" && (
              <div aria-busy="true" className="py-1">
                {skeletonWidths.map((width) => (
                  <div
                    key={width}
                    className="flex items-center gap-2 px-2 py-2"
                  >
                    <Skeleton className="size-4" />
                    <Skeleton className={cn("h-4", width)} />
                  </div>
                ))}
              </div>
            )}
            {content.state === "error" && (
              // Alone in the list, so the centered Empty of P-243. The list's own
              // height, since cmdk wraps its children in a sizer of no height.
              <LoadErrorEmpty
                message="Couldn't load channels."
                onRetry={content.onRetry}
                className="h-72"
              />
            )}
            {content.state === "ready" && (
              <>
                <CommandEmpty>No channels found</CommandEmpty>
                {content.channels.map((channel) => {
                  const checked =
                    channel.cachedAutomatically === true ||
                    chosenIds.includes(channel.id);
                  const row = (
                    <CommandItem
                      key={channel.id}
                      value={channel.id}
                      keywords={[channel.name, channel.group]}
                      disabled={channel.cachedAutomatically}
                      onSelect={() => toggle(channel.id)}
                      // The Tooltip of an automatic channel needs the pointer. The Checkbox replaces the trailing check.
                      className="data-[disabled=true]:pointer-events-auto [&>svg:last-child]:hidden"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={channel.cachedAutomatically}
                        tabIndex={-1}
                        aria-hidden
                        className="pointer-events-none"
                      />
                      <HashIcon />
                      <span className="min-w-0 flex-1 truncate">
                        {channel.name}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {channel.group}
                      </span>
                    </CommandItem>
                  );
                  return channel.cachedAutomatically ? (
                    <Tooltip key={channel.id}>
                      <TooltipTrigger render={row} />
                      <TooltipContent>Cached automatically</TooltipContent>
                    </Tooltip>
                  ) : (
                    row
                  );
                })}
              </>
            )}
          </CommandList>
        </Command>
      </DialogBody>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button disabled={saving || content.state !== "ready"} onClick={onSave}>
          {saving && <Spinner />}
          Save
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
