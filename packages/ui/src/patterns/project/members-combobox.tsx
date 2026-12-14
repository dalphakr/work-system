import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@work-system/ui/components/ui/combobox";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";

export type ProjectMemberOption = {
  id: string;
  person: ThreadPerson;
  /** Why the member can't be picked, for example `GitHub not connected` (PJ-08). */
  unavailable?: string;
};

export type MembersComboboxProps = {
  inputId: string;
  options: ProjectMemberOption[];
  value: string[];
  onValueChange: (memberIds: string[]) => void;
  /** A member who stays picked, such as the creator of a new project (PJ-04). */
  lockedId?: string;
};

/** Picks several workspace members as chips. New project and Add members use it. */
export function MembersCombobox({
  inputId,
  options,
  value,
  onValueChange,
  lockedId,
}: MembersComboboxProps) {
  const anchor = useComboboxAnchor();
  const optionOf = (memberId: string) =>
    options.find((option) => option.id === memberId);
  const nameOf = (memberId: string) =>
    optionOf(memberId)?.person.name ?? memberId;
  return (
    <Combobox
      multiple
      items={options.map((option) => option.id)}
      itemToStringLabel={nameOf}
      value={value}
      onValueChange={(memberIds: string[]) =>
        onValueChange(
          lockedId === undefined || memberIds.includes(lockedId)
            ? memberIds
            : [lockedId, ...memberIds],
        )
      }
    >
      <ComboboxChips ref={anchor}>
        {value.map((memberId) => (
          <ComboboxChip key={memberId} showRemove={memberId !== lockedId}>
            {nameOf(memberId)}
          </ComboboxChip>
        ))}
        <ComboboxChipsInput id={inputId} placeholder="Add members" />
      </ComboboxChips>
      <ComboboxContent anchor={anchor}>
        <ComboboxEmpty>No members found</ComboboxEmpty>
        <ComboboxList>
          {(memberId: string) => {
            const option = optionOf(memberId);
            return (
              <ComboboxItem
                key={memberId}
                value={memberId}
                disabled={
                  memberId === lockedId || option?.unavailable !== undefined
                }
              >
                {option && <PersonAvatar person={option.person} size="xs" />}
                <span className="min-w-0 flex-1 truncate">
                  {nameOf(memberId)}
                </span>
                {option?.unavailable && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {option.unavailable}
                  </span>
                )}
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
