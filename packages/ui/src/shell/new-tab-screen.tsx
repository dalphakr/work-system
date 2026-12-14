import { Button } from "@work-system/ui/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@work-system/ui/components/ui/command";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { SearchIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { SidebarItemsError } from "./sidebar-menu";

/** A row of the new tab screen: the same icon and title as the tab of that place. */
export type NewTabItem = {
  /** Unique within its group. */
  id: string;
  title: string;
  /** A 16px icon, as in the tab list. */
  icon: ReactNode;
};

export type NewTabGroup = "recent" | "channels" | "people" | "projects";

export type NewTabSuggestionState =
  | { state: "pending" }
  | { state: "ready" }
  | { state: "error"; retry: () => void };

export type NewTabScreenProps = {
  /** The typed text. The caller filters every group by title with it. */
  query: string;
  onQueryChange?: (query: string) => void;
  /** Up to 5 recent places the member can still open. Empty on first use: the group is hidden. */
  recent: NewTabItem[];
  /** Joined channels in sidebar order. */
  channels: NewTabItem[];
  /** No joined channel: Browse channels and Browse projects take the Channels group's place. */
  noJoinedChannels?: boolean;
  /**
   * Joined channels didn't load: `Couldn't load channels.` and Try again take the Channels
   * group's place (P-243, the one-line notice of the home Channels).
   */
  channelsError?: { onTryAgain?: () => void };
  /**
   * Opening the chosen row failed (P-257), such as `Couldn't open this conversation.` and the
   * reason. Shown under the input until the next choice or typing.
   */
  openError?: string;
  /**
   * Flow 2, from two typed characters (05 SR-12): People and Projects, up to 5 each,
   * then the last row Search threads for the query.
   */
  search?: {
    people: NewTabItem[];
    projects: NewTabItem[];
    peopleState?: NewTabSuggestionState;
    projectsState?: NewTabSuggestionState;
  };
  /** Focuses the input when the screen opens (02 S-70). */
  autoFocus?: boolean;
  /** The frame moves to the chosen place. */
  onSelectItem?: (group: NewTabGroup, item: NewTabItem) => void;
  onSearchThreads?: () => void;
  onBrowseChannels?: () => void;
  onBrowseProjects?: () => void;
};

/**
 * The screen of a new tab (02 S-70): the input and the lists in the middle of the frame.
 * It has no tab header. The tab's title is New tab and its icon is plus.
 * Arrow keys move through the rows and Enter chooses one.
 */
export function NewTabScreen({
  query,
  onQueryChange,
  recent,
  channels,
  noJoinedChannels = false,
  channelsError,
  openError,
  search,
  autoFocus = true,
  onSelectItem,
  onSearchThreads,
  onBrowseChannels,
  onBrowseProjects,
}: NewTabScreenProps) {
  const groups: { group: NewTabGroup; heading: string; items: NewTabItem[] }[] =
    [
      { group: "recent", heading: "Recent", items: recent },
      { group: "channels", heading: "Channels", items: channels },
      { group: "people", heading: "People", items: search?.people ?? [] },
      { group: "projects", heading: "Projects", items: search?.projects ?? [] },
    ];
  const shownGroups = groups.filter(
    ({ group }) =>
      !(group === "channels" && (noJoinedChannels || channelsError)),
  );
  const firstItem = shownGroups.find(({ items }) => items.length > 0);
  const firstValue = firstItem
    ? `${firstItem.group}:${firstItem.items[0]?.id}`
    : search
      ? "search-threads"
      : "";
  // cmdk highlights the first row when the query changes, but rows that arrive later (the
  // debounced People and Projects) don't move it. When the first row changes, it is highlighted
  // again. A row chosen with the arrow keys stays until then.
  const [highlighted, setHighlighted] = useState(firstValue);
  const [shownFirst, setShownFirst] = useState(firstValue);
  if (shownFirst !== firstValue) {
    setShownFirst(firstValue);
    setHighlighted(firstValue);
  }
  const noMatches =
    query !== "" &&
    groups.every(({ items }) => items.length === 0) &&
    search === undefined;

  return (
    <div
      data-slot="new-tab-screen"
      className="flex h-full min-h-0 w-full flex-col items-center overflow-y-auto px-6 pt-24 pb-6"
    >
      <Command
        label="New tab"
        shouldFilter={false}
        value={highlighted}
        onValueChange={setHighlighted}
        className="h-auto w-full max-w-140 shrink-0 overflow-visible bg-transparent"
      >
        <CommandInput
          aria-label="Search or jump to"
          placeholder="Search or jump to…"
          value={query}
          onValueChange={onQueryChange}
          autoFocus={autoFocus}
        />
        <CommandList className="max-h-none overflow-visible">
          {openError && (
            <p
              role="alert"
              className="px-3 py-1.5 text-sm text-destructive wrap-anywhere"
            >
              {openError}
            </p>
          )}
          {noMatches && (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              No matches for "{query}"
            </p>
          )}
          {groups.map(({ group, heading, items }) => {
            if (group === "channels" && noJoinedChannels) {
              return (
                <div
                  key={group}
                  data-slot="new-tab-browse"
                  className="flex gap-2 px-2 py-3"
                >
                  <Button variant="outline" onClick={onBrowseChannels}>
                    Browse channels
                  </Button>
                  <Button variant="outline" onClick={onBrowseProjects}>
                    Browse projects
                  </Button>
                </div>
              );
            }
            if (group === "channels" && channelsError) {
              return (
                // The same inset as a CommandGroup, so the text starts under the headings.
                <div key={group} className="p-1">
                  <SidebarItemsError
                    message="Couldn't load channels."
                    onRetry={channelsError.onTryAgain}
                  />
                </div>
              );
            }
            if (items.length === 0) {
              const state =
                group === "people"
                  ? search?.peopleState
                  : group === "projects"
                    ? search?.projectsState
                    : undefined;
              if (!state) return null;
              const kind = group === "people" ? "people" : "projects";
              return (
                <CommandGroup key={group} heading={heading}>
                  {state.state === "pending" ? (
                    <Skeleton
                      className="m-2 h-4 w-32 max-w-full"
                      role="status"
                      aria-label={`Loading ${kind}`}
                    />
                  ) : state.state === "error" ? (
                    <SidebarItemsError
                      message={`Couldn't load ${kind}.`}
                      className="text-destructive"
                      onRetry={state.retry}
                    />
                  ) : (
                    <p className="px-2 py-1.5 text-sm text-muted-foreground">
                      No matching {kind}
                    </p>
                  )}
                </CommandGroup>
              );
            }
            return (
              <CommandGroup key={group} heading={heading}>
                {items.map((item) => (
                  <CommandItem
                    key={item.id}
                    value={`${group}:${item.id}`}
                    onSelect={() => onSelectItem?.(group, item)}
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
                      {item.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {item.title}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            );
          })}
          {search && (
            <>
              <CommandSeparator />
              <CommandGroup>
                <CommandItem value="search-threads" onSelect={onSearchThreads}>
                  <SearchIcon />
                  <span className="min-w-0 flex-1 truncate">
                    Search threads for "{query}"
                  </span>
                </CommandItem>
              </CommandGroup>
            </>
          )}
        </CommandList>
      </Command>
    </div>
  );
}
