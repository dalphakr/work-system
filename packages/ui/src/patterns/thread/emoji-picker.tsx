import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import { SearchIcon } from "lucide-react";
import type * as React from "react";

export interface EmojiOption {
  /** The Unicode emoji (01 T-30). */
  emoji: string;
  /** The gemoji description, such as `thumbs up`. The button's accessible name. */
  description: string;
  /** Aliases and tags that also match a search, such as `+1` and `approve`. */
  keywords?: readonly string[];
}

export interface EmojiGroup {
  /** The gemoji category, such as `Smileys & Emotion`. */
  label: string;
  emojis: readonly EmojiOption[];
}

export interface EmojiPickerContentProps {
  groups: readonly EmojiGroup[];
  /** The viewer's most recently used emoji. The first eight fill the top row. */
  recent?: readonly EmojiOption[];
  /** Emoji the viewer already left on the post. They show as pressed, and picking one removes it (01 T-30). */
  selected?: readonly string[];
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (emoji: string) => void;
  /** A reaction is being saved. The emoji can't be picked until it finishes. */
  busy?: boolean;
  /** Why the last reaction failed, under the grid (P-257). */
  error?: string;
}

const columns = 8;

function matches(option: EmojiOption, query: string) {
  return [option.description, ...(option.keywords ?? [])].some((word) =>
    word.toLowerCase().includes(query),
  );
}

/**
 * The reaction picker of 01 T-30 and the composer section: a search input over an emoji grid,
 * with recently used emoji on the top row. Put it in a PopoverContent opened from Add reaction.
 */
export function EmojiPickerContent({
  groups,
  recent = [],
  selected = [],
  query,
  onQueryChange,
  onSelect,
  busy = false,
  error,
}: EmojiPickerContentProps) {
  const search = query.trim().toLowerCase();
  const results = search
    ? groups.flatMap((group) =>
        group.emojis.filter((option) => matches(option, search)),
      )
    : [];
  const sections: EmojiGroup[] = search
    ? [{ label: "Search results", emojis: results }]
    : [{ label: "Recent", emojis: recent.slice(0, columns) }, ...groups];

  // Arrow keys move through the grid as rows of eight, and Arrow Down leaves the search input.
  const moveFocus = (
    event: React.KeyboardEvent<HTMLInputElement | HTMLButtonElement>,
  ) => {
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -columns,
      ArrowDown: columns,
    };
    const step = steps[event.key];
    if (step === undefined) return;
    const items = Array.from(
      event.currentTarget
        .closest('[data-slot="emoji-picker"]')
        ?.querySelectorAll<HTMLButtonElement>(
          '[data-slot="emoji-picker-item"]',
        ) ?? [],
    );
    const current = items.findIndex((item) => item === event.target);
    // From the search input only Arrow Down moves, to the first emoji.
    if (current === -1 && event.key !== "ArrowDown") return;
    const next = current === -1 ? 0 : current + step;
    if (next < 0 || next >= items.length) return;
    event.preventDefault();
    items[next]?.focus();
  };

  const grid = (emojis: readonly EmojiOption[]) => (
    <div className="grid grid-cols-8">
      {emojis.map((option) => (
        <Button
          key={option.emoji}
          data-slot="emoji-picker-item"
          variant={selected.includes(option.emoji) ? "secondary" : "ghost"}
          size="icon"
          aria-label={option.description}
          aria-pressed={selected.includes(option.emoji)}
          disabled={busy}
          className="text-lg"
          onClick={() => onSelect(option.emoji)}
          onKeyDown={moveFocus}
        >
          {option.emoji}
        </Button>
      ))}
    </div>
  );

  return (
    <div data-slot="emoji-picker" className="flex flex-col gap-2">
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          aria-label="Search emoji"
          placeholder="Search emoji"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            const first = results[0];
            if (event.key === "Enter" && first && !busy) {
              event.preventDefault();
              onSelect(first.emoji);
              return;
            }
            moveFocus(event);
          }}
        />
      </InputGroup>
      <div className="-mx-1 h-64 overflow-y-auto px-1">
        {search && results.length === 0 ? (
          <Empty className="h-full min-h-0 p-0">
            <EmptyHeader>
              <EmptyTitle>No emoji found</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          sections
            .filter((section) => section.emojis.length > 0)
            .map((section) => (
              <section key={section.label} aria-label={section.label}>
                <h3 className="sticky top-0 bg-popover px-1 py-1.5 text-xs font-medium text-muted-foreground">
                  {section.label}
                </h3>
                {grid(section.emojis)}
              </section>
            ))
        )}
      </div>
      {error && (
        <p role="alert" className="px-1 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
