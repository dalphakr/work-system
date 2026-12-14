import { Button } from "@work-system/ui/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@work-system/ui/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import { formatDateSeparator } from "@work-system/ui/lib/date-time";
import type { ReactElement, ReactNode } from "react";

/** A visited place: the same icon and title as its tab, and the time of the latest visit. */
export type HistoryEntry = {
  id: string;
  title: string;
  /** A 16px icon, as in the tab list. */
  icon: ReactNode;
  /** The visit time, such as 3:42 PM. */
  time: string;
};

export type HistoryDay = {
  id?: string;
  /** Today, Yesterday, or a date such as Tuesday, November 10th. formatHistoryDay makes it. */
  label: string;
  entries: HistoryEntry[];
};

export type HistoryPopoverProps = {
  /** The History button of the App Menu, from Sidebar's renderHistoryButton. */
  trigger: ReactElement;
  /** Sidebar's onOpenHistory opens it too, for ⌘Y and Show history in the button's menu. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The typed text. The caller filters the entries by title with it. */
  query: string;
  onQueryChange?: (query: string) => void;
  /** Up to 50 places the member can still open, newest first, one per place (02 S-23). */
  days: HistoryDay[];
  /** Goes to a main tab showing the place, or opens it in a new main tab. */
  onSelectEntry?: (entry: HistoryEntry) => void;
  onClearHistory?: () => void;
  hasHistory?: boolean;
};

/** The 360 wide Popover under the History button with the whole history (02 S-23). */
export function HistoryPopover({
  trigger,
  open,
  onOpenChange,
  ...list
}: HistoryPopoverProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align="start"
        data-slot="history-popover"
        className="w-90 gap-0 p-0"
      >
        <HistoryList {...list} />
      </PopoverContent>
    </Popover>
  );
}

export function HistoryList({
  query,
  onQueryChange,
  days,
  onSelectEntry,
  onClearHistory,
  hasHistory = days.length > 0 || query !== "",
}: Omit<HistoryPopoverProps, "trigger" | "open" | "onOpenChange">) {
  const empty = days.length === 0;
  return (
    <>
      <Command label="History" shouldFilter={false} className="h-auto">
        <CommandInput
          aria-label="Search history"
          placeholder="Search history"
          value={query}
          onValueChange={onQueryChange}
        />
        <CommandList className="max-h-96">
          {empty && (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">
              {!hasHistory ? "No history yet" : `No matches for "${query}"`}
            </p>
          )}
          {days.map((day) => (
            <CommandGroup key={day.id ?? day.label} heading={day.label}>
              {day.entries.map((entry) => (
                <CommandItem
                  key={entry.id}
                  value={entry.id}
                  onSelect={() => onSelectEntry?.(entry)}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
                    {entry.icon}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                  <CommandShortcut className="tracking-normal">
                    {entry.time}
                  </CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </Command>
      <div className="border-t border-border p-1">
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start"
          disabled={!hasHistory}
          onClick={onClearHistory}
        >
          Clear history
        </Button>
      </div>
    </>
  );
}

/** The label of a day group: Today, Yesterday, or a date such as Tuesday, November 10th. */
export function formatHistoryDay(day: Date, now: Date) {
  const startOfDay = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const daysAgo = Math.round((startOfDay(now) - startOfDay(day)) / 86_400_000);
  if (daysAgo === 0) {
    return "Today";
  }
  if (daysAgo === 1) {
    return "Yesterday";
  }
  return formatDateSeparator(day);
}
