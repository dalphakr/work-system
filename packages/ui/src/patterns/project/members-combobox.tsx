import { Avatar, AvatarFallback } from "@work-system/ui/components/ui/avatar";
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
import { CloudIcon } from "lucide-react";

type ProjectMemberIdentity =
  | { kind?: "person"; person: ThreadPerson }
  | { kind: "agent"; alias: string };

export type ProjectMemberOption = ProjectMemberIdentity & {
  id: string;
  /** Why the member can't be picked, for example `GitHub not connected` (PJ-08). */
  unavailable?: string;
};

export function ProjectMemberAvatar({
  member,
  size,
}: {
  member: ProjectMemberIdentity;
  size?: "xs";
}) {
  if (member.kind !== "agent")
    return <PersonAvatar person={member.person} size={size} />;
  return (
    <Avatar size={size}>
      <AvatarFallback>
        <CloudIcon aria-hidden />
      </AvatarFallback>
    </Avatar>
  );
}

export type MembersComboboxProps = {
  inputId: string;
  options: ProjectMemberOption[];
  value: string[];
  onValueChange: (memberIds: string[]) => void;
  /** A member who stays picked, such as the creator of a new project (PJ-04). */
  lockedId?: string;
  disabled?: boolean;
};

/** Picks several workspace members as chips. New project and Add members use it. */
export function MembersCombobox({
  inputId,
  options,
  value,
  onValueChange,
  lockedId,
  disabled,
}: MembersComboboxProps) {
  const anchor = useComboboxAnchor();
  const optionOf = (memberId: string) =>
    options.find((option) => option.id === memberId);
  const nameOf = (memberId: string) => {
    const option = optionOf(memberId);
    return option?.kind === "agent"
      ? `@${option.alias} Cloud agent`
      : (option?.person.name ?? memberId);
  };
  return (
    <Combobox
      multiple
      disabled={disabled}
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
        {value.map((memberId) => {
          const option = optionOf(memberId);
          return (
            <ComboboxChip
              key={memberId}
              showRemove={memberId !== lockedId}
              className="max-w-full"
            >
              {option?.kind === "agent" && (
                <>
                  <CloudIcon className="size-3 shrink-0" aria-hidden />
                  <span className="sr-only">Cloud agent</span>
                </>
              )}
              <span className="truncate" title={nameOf(memberId)}>
                {option?.kind === "agent"
                  ? `@${option.alias}`
                  : nameOf(memberId)}
              </span>
            </ComboboxChip>
          );
        })}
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
                {option && <ProjectMemberAvatar member={option} size="xs" />}
                <span
                  className="min-w-0 flex-1 truncate"
                  title={nameOf(memberId)}
                >
                  {option?.kind === "agent"
                    ? `@${option.alias}`
                    : nameOf(memberId)}
                </span>
                {option?.kind === "agent" ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    Cloud agent
                  </span>
                ) : (
                  option?.unavailable && (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {option.unavailable}
                    </span>
                  )
                )}
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
