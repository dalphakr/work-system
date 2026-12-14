import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import { PopoverContent } from "@work-system/ui/components/ui/popover";
import type { IssueMember } from "@work-system/ui/patterns/issue/issue-types";
import { UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { PersonAvatar } from "./person-avatar";

export type MemberPickerOption = {
  member: IssueMember;
  /** Short state after the name, for example "Approved". */
  description?: string;
  /** Picked members get a check. */
  checked: boolean;
  /** A button at the end of the row, for example Request again. */
  action?: ReactNode;
};

export type MemberPickerContentProps = {
  options: MemberPickerOption[];
  onSelect?: (memberId: string) => void;
  /** A first row that picks nobody, such as No assignee. */
  noneOption?: { label: string; checked: boolean; onSelect?: () => void };
  /** Placeholder of the search input. */
  placeholder: string;
  /** Shown instead of the list when there is no one to pick. */
  emptyMessage: string;
  /** Width of the popover. The reviewer popover needs room for the review state. */
  width?: "default" | "wide";
  /** Shown in place of the member rows while they load or after they fail to load. */
  listState?: ReactNode;
};

/**
 * Popover content for picking project members: a search input and the members
 * with their avatar and name. The reviewer and assignee popovers use it.
 */
export function MemberPickerContent({
  options,
  onSelect,
  noneOption,
  placeholder,
  emptyMessage,
  width = "default",
  listState,
}: MemberPickerContentProps) {
  return (
    <PopoverContent
      align="end"
      className={width === "wide" ? "w-80 p-0" : "w-64 p-0"}
    >
      <Command>
        <CommandInput placeholder={placeholder} />
        {listState !== undefined ? (
          <CommandList>{listState}</CommandList>
        ) : (
          <CommandList>
            <CommandEmpty>
              {options.length === 0 ? emptyMessage : "No matching members"}
            </CommandEmpty>
            <CommandGroup>
              {noneOption !== undefined && (
                <CommandItem
                  value={noneOption.label}
                  data-checked={noneOption.checked}
                  onSelect={() => noneOption.onSelect?.()}
                >
                  <span className="flex size-5 shrink-0 items-center justify-center">
                    <UserRound className="text-muted-foreground" />
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    {noneOption.label}
                  </span>
                </CommandItem>
              )}
              {options.map((option) => (
                <CommandItem
                  key={option.member.id}
                  value={option.member.name}
                  data-checked={option.checked}
                  onSelect={() => onSelect?.(option.member.id)}
                >
                  <PersonAvatar person={option.member} size="xs" />
                  <span className="min-w-0 flex-1 truncate">
                    {option.member.name}
                  </span>
                  {option.description !== undefined && (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                  {option.action}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        )}
      </Command>
    </PopoverContent>
  );
}
