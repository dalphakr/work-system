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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { GroupDmAvatar } from "@work-system/ui/patterns/dm/dm-conversation";
import { MemberPickerContent } from "@work-system/ui/patterns/pr/member-picker";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import {
  ChevronDownIcon,
  FolderClosedIcon,
  HashIcon,
  XIcon,
} from "lucide-react";
import type * as React from "react";

/** Values follow the search.threads command (05 SR-05, SR-06). */
export type SearchThreadType = "all" | "top_level" | "issue" | "pr";
export type SearchDate = "any" | "week" | "month" | "year";
export type SearchSort = "relevance" | "newest" | "oldest";

export interface SearchScopeOption {
  id: string;
  /**
   * The location text of 05 용어 without the hash, which the icon shows
   * (`Project A > 논의`, `전체 공지`), the DM's name, or the project name.
   */
  label: string;
  kind: "channel" | "dm" | "group-dm" | "self" | "project";
  /** The other person of a 1:1 DM, or the viewer for the self chat. */
  person?: ThreadPerson;
}

export interface SearchAuthorOption extends ThreadPerson {
  id: string;
}

export interface SearchFiltersProps {
  /** Channels, DMs, and projects for In. */
  scopeOptions: SearchScopeOption[];
  scopeStatus?: React.ReactNode;
  /** The chosen channel, DM, or project. */
  scopeId?: string;
  onScopeChange?: (scopeId: string | undefined) => void;
  /** Members for From. */
  authorOptions: SearchAuthorOption[];
  authorStatus?: React.ReactNode;
  authorId?: string;
  onAuthorChange?: (authorId: string | undefined) => void;
  type: SearchThreadType;
  onTypeChange?: (type: SearchThreadType) => void;
  date: SearchDate;
  onDateChange?: (date: SearchDate) => void;
  sort: SearchSort;
  onSortChange?: (sort: SearchSort) => void;
}

const typeOptions: { value: SearchThreadType; label: string }[] = [
  { value: "all", label: "All" },
  { value: "top_level", label: "Top-level threads" },
  { value: "issue", label: "Issues" },
  { value: "pr", label: "Pull requests" },
];

const dateOptions: { value: SearchDate; label: string }[] = [
  { value: "any", label: "Any time" },
  { value: "week", label: "Past week" },
  { value: "month", label: "Past month" },
  { value: "year", label: "Past year" },
];

const sortOptions: { value: SearchSort; label: string }[] = [
  { value: "relevance", label: "Most relevant" },
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
];

const scopeGroups: {
  label: string;
  kinds: SearchScopeOption["kind"][];
}[] = [
  { label: "Channels", kinds: ["channel"] },
  { label: "Direct messages", kinds: ["self", "dm", "group-dm"] },
  { label: "Projects", kinds: ["project"] },
];

/** The filter row of the Threads section: In, From, Type, Date, and the sort Select (05 검색 화면). */
export function SearchFilters({
  scopeOptions,
  scopeStatus,
  scopeId,
  onScopeChange,
  authorOptions,
  authorStatus,
  authorId,
  onAuthorChange,
  type,
  onTypeChange,
  date,
  onDateChange,
  sort,
  onSortChange,
}: SearchFiltersProps) {
  const scope = scopeOptions.find((option) => option.id === scopeId);
  const author = authorOptions.find((option) => option.id === authorId);
  const typeLabel = typeOptions.find((option) => option.value === type)?.label;
  const dateLabel = dateOptions.find((option) => option.value === date)?.label;

  return (
    <div
      data-slot="search-filters"
      className="flex flex-wrap items-center justify-between gap-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <FilterButton
          name="In"
          value={
            scope?.label ??
            (scopeId &&
              (scopeId.startsWith("project:") ? "1 project" : "1 channel"))
          }
          onClear={() => onScopeChange?.(undefined)}
        >
          <PopoverContent align="start" className="w-72 p-0">
            <Command>
              <CommandInput placeholder="Search channels, people, and projects" />
              <CommandList>
                {scopeStatus == null && <CommandEmpty>No matches</CommandEmpty>}
                {scopeGroups.map((group) => {
                  const options = scopeOptions.filter((option) =>
                    group.kinds.includes(option.kind),
                  );
                  if (options.length === 0) return null;
                  return (
                    <CommandGroup key={group.label} heading={group.label}>
                      {options.map((option) => (
                        <CommandItem
                          key={option.id}
                          value={option.id}
                          keywords={[option.label]}
                          data-checked={option.id === scopeId}
                          onSelect={() => onScopeChange?.(option.id)}
                        >
                          <ScopeIcon option={option} />
                          <span className="min-w-0 flex-1 truncate">
                            {option.label}
                          </span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  );
                })}
                {scopeStatus}
              </CommandList>
            </Command>
          </PopoverContent>
        </FilterButton>
        <FilterButton
          name="From"
          value={author?.name ?? (authorId ? "1 person" : undefined)}
          onClear={() => onAuthorChange?.(undefined)}
        >
          <MemberPickerContent
            placeholder="Search people"
            emptyMessage="No people found"
            listState={authorStatus}
            onSelect={(id) => onAuthorChange?.(id)}
            options={authorOptions.map((option) => ({
              member: option,
              checked: option.id === authorId,
            }))}
          />
        </FilterButton>
        <MenuFilterButton
          name="Type"
          value={type === "all" ? undefined : typeLabel}
          options={typeOptions}
          selected={type}
          onSelect={onTypeChange}
          onClear={() => onTypeChange?.("all")}
        />
        <MenuFilterButton
          name="Date"
          value={date === "any" ? undefined : dateLabel}
          options={dateOptions}
          selected={date}
          onSelect={onDateChange}
          onClear={() => onDateChange?.("any")}
        />
      </div>
      <Select
        value={sort}
        onValueChange={(next) => {
          const option = sortOptions.find(
            (candidate) => candidate.value === next,
          );
          if (option) onSortChange?.(option.value);
        }}
        items={sortOptions}
      >
        <SelectTrigger size="sm" aria-label="Sort">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          <SelectGroup>
            {sortOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

function ScopeIcon({ option }: { option: SearchScopeOption }) {
  if (option.kind === "channel") return <HashIcon />;
  if (option.kind === "project") return <FolderClosedIcon />;
  if (option.kind === "group-dm" || option.person === undefined) {
    return <GroupDmAvatar size="xs" />;
  }
  return <PersonAvatar person={option.person} size="xs" />;
}

/**
 * A filter button. Without a value it shows the filter name. With one it shows
 * the value and an x that clears it.
 */
function FilterButton({
  name,
  value,
  onClear,
  children,
}: {
  name: string;
  value?: string;
  onClear: () => void;
  /** PopoverContent with the options. */
  children: React.ReactNode;
}) {
  return (
    <span className="flex items-center">
      <Popover>
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              aria-label={value ? `${name}: ${value}` : name}
              className={
                value ? "max-w-60 rounded-r-none border-r-0" : undefined
              }
            />
          }
        >
          <span className="truncate">{value ?? name}</span>
          {value === undefined && <ChevronDownIcon />}
        </PopoverTrigger>
        {children}
      </Popover>
      {value !== undefined && <ClearButton name={name} onClear={onClear} />}
    </span>
  );
}

function MenuFilterButton<Value extends string>({
  name,
  value,
  options,
  selected,
  onSelect,
  onClear,
}: {
  name: string;
  value?: string;
  options: { value: Value; label: string }[];
  selected: Value;
  onSelect?: (value: Value) => void;
  onClear: () => void;
}) {
  return (
    <span className="flex items-center">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              aria-label={value ? `${name}: ${value}` : name}
              className={value ? "rounded-r-none border-r-0" : undefined}
            />
          }
        >
          {value ?? name}
          {value === undefined && <ChevronDownIcon />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48">
          <DropdownMenuRadioGroup
            value={selected}
            onValueChange={(next) => {
              const option = options.find(
                (candidate) => candidate.value === next,
              );
              if (option) onSelect?.(option.value);
            }}
          >
            {options.map((option) => (
              <DropdownMenuRadioItem
                key={option.value}
                value={option.value}
                closeOnClick
              >
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {value !== undefined && <ClearButton name={name} onClear={onClear} />}
    </span>
  );
}

function ClearButton({ name, onClear }: { name: string; onClear: () => void }) {
  return (
    <Button
      variant="outline"
      size="icon-sm"
      aria-label={`Clear ${name}`}
      className="rounded-l-none"
      onClick={onClear}
    >
      <XIcon />
    </Button>
  );
}
