import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@work-system/ui/components/ui/avatar";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { nameInitials } from "@work-system/ui/lib/initials";
import { cn } from "@work-system/ui/lib/utils";
import { Command as CommandPrimitive } from "cmdk";
import { SearchIcon, XIcon } from "lucide-react";
import type * as React from "react";

export interface PickablePerson {
  id: string;
  name: string;
  email: string;
  avatarSrc?: string;
}

export type PickablePeople =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | { state: "ready"; people: PickablePerson[] };

export interface PeoplePickerProps {
  people: PickablePeople;
  /** The picked people, in the order they were picked. */
  selectedIds: string[];
  onSelectedIdsChange?: (ids: string[]) => void;
  /** Search text. Leave it out to let the picker keep it. */
  query?: string;
  onQueryChange?: (query: string) => void;
  /** ⌘Enter, the Dialog's primary button. */
  onSubmit?: () => void;
  /** People the server turned away, by ID, with the reason shown on their row. They stay picked. */
  unavailable?: Readonly<Record<string, string>>;
  /** Shown when nobody can be picked. */
  emptyText: string;
  inputRef?: React.Ref<HTMLInputElement>;
  /** The height of the list, such as `h-72`. */
  listClassName?: string;
}

// The list filters by name and email, as typed.
function matchesPerson(_value: string, search: string, keywords?: string[]) {
  const query = search.toLowerCase();
  const matched = keywords?.some((keyword) =>
    keyword.toLowerCase().includes(query),
  );
  return matched ? 1 : 0;
}

/**
 * Picks people from a searchable list, with the picked ones as Badges inside
 * the search field. New message and Add people of a group DM use it (05 DM-04, DM-16).
 * Like the share Dialog, nothing boxes the field and the list (P-184, P-193).
 */
export function PeoplePicker({
  people,
  selectedIds,
  onSelectedIdsChange,
  query,
  onQueryChange,
  onSubmit,
  unavailable = {},
  emptyText,
  inputRef,
  listClassName = "h-72",
}: PeoplePickerProps) {
  const candidates = people.state === "ready" ? people.people : [];
  const selectedPeople = selectedIds.flatMap((id) => {
    const person = candidates.find((candidate) => candidate.id === id);
    return person ? [person] : [];
  });

  function toggle(id: string) {
    if (selectedIds.includes(id)) {
      onSelectedIdsChange?.(selectedIds.filter((selected) => selected !== id));
    } else {
      onSelectedIdsChange?.([...selectedIds, id]);
    }
  }

  function handleCommandKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      // Keeps cmdk from also picking the highlighted person.
      event.preventDefault();
      onSubmit?.();
    }
  }

  function handleInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace" && event.currentTarget.value === "") {
      onSelectedIdsChange?.(selectedIds.slice(0, -1));
    }
  }

  // A click on the field outside a Badge types into the search, as in one input.
  function handleFieldMouseDown(event: React.MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) {
      event.preventDefault();
      event.currentTarget.querySelector("input")?.focus();
    }
  }

  return (
    <Command
      label="People"
      filter={matchesPerson}
      // The list reaches 8px into the Dialog padding, so item text lines up with the title
      // while the hover background keeps its inset (05 검색과 목록을 담은 Dialog).
      className="overflow-visible rounded-none! bg-transparent p-0"
      onKeyDown={handleCommandKeyDown}
    >
      {/* The search field of CommandInput, grown to hold the picked people before the text. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the field forwards clicks to its input. */}
      <div
        data-slot="people-picker-field"
        className="flex min-h-8 w-full min-w-0 cursor-text flex-wrap items-center gap-1 rounded-lg border border-input/30 bg-input/30 py-1 pr-1 pl-2"
        onMouseDown={handleFieldMouseDown}
      >
        <SearchIcon
          aria-hidden
          className="mr-1 size-4 shrink-0 text-muted-foreground opacity-50"
        />
        {selectedPeople.map((person) => (
          <Badge
            key={person.id}
            data-slot="people-picker-chip"
            // Outline on the background stands out from the filled search field.
            variant={unavailable[person.id] ? "destructive" : "outline"}
            className={cn(
              "max-w-full pr-1",
              !unavailable[person.id] && "border-input bg-background",
            )}
          >
            <span className="truncate">{person.name}</span>
            <button
              type="button"
              aria-label={`Remove ${person.name}`}
              className="flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3"
              onClick={() => toggle(person.id)}
            >
              <XIcon />
            </button>
          </Badge>
        ))}
        <CommandPrimitive.Input
          ref={inputRef}
          data-slot="command-input"
          aria-label="Search people"
          placeholder={selectedPeople.length > 0 ? undefined : "Search people"}
          value={query}
          onValueChange={onQueryChange}
          onKeyDown={handleInputKeyDown}
          className="h-6 min-w-16 flex-1 bg-transparent text-sm outline-hidden placeholder:text-muted-foreground"
        />
      </div>
      <CommandList className={cn("-mx-2 mt-2 max-h-none", listClassName)}>
        {people.state === "loading" && <PeopleSkeleton />}
        {people.state === "error" && (
          <div
            role="alert"
            className="flex flex-col items-center gap-2 py-6 text-sm"
          >
            <p>Couldn't load people.</p>
            <Button variant="outline" size="sm" onClick={people.onRetry}>
              Try again
            </Button>
          </div>
        )}
        {people.state === "ready" && candidates.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {emptyText}
          </p>
        )}
        {candidates.length > 0 && (
          <>
            <CommandEmpty>No people found</CommandEmpty>
            <CommandGroup className="px-0">
              {candidates.map((person) => (
                <CommandItem
                  key={person.id}
                  value={person.id}
                  keywords={[person.name, person.email]}
                  data-checked={selectedIds.includes(person.id)}
                  onSelect={() => toggle(person.id)}
                >
                  <Avatar size="sm">
                    {person.avatarSrc && (
                      <AvatarImage src={person.avatarSrc} alt="" />
                    )}
                    <AvatarFallback>{nameInitials(person.name)}</AvatarFallback>
                  </Avatar>
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span
                      className="max-w-1/2 shrink-0 truncate"
                      title={person.name}
                    >
                      {person.name}
                    </span>
                    <span
                      className="min-w-0 truncate text-muted-foreground"
                      title={person.email}
                    >
                      {person.email}
                    </span>
                  </span>
                  {unavailable[person.id] && (
                    <span className="ml-auto shrink-0 text-paragraph-mini text-destructive">
                      {unavailable[person.id]}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </Command>
  );
}

const skeletonRows = [
  { name: "w-16", email: "w-32" },
  { name: "w-20", email: "w-28" },
  { name: "w-14", email: "w-36" },
];

function PeopleSkeleton() {
  return (
    <div role="status" aria-label="Loading people" className="py-1">
      {skeletonRows.map((row) => (
        <div key={row.name} className="flex items-center gap-2 px-2 py-1.5">
          <Skeleton className="size-6 shrink-0 rounded-full" />
          <Skeleton className={`h-4 ${row.name}`} />
          <Skeleton className={`h-4 ${row.email}`} />
        </div>
      ))}
    </div>
  );
}
