import { Avatar, AvatarFallback } from "@work-system/ui/components/ui/avatar";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@work-system/ui/components/ui/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { ThreadAvatar } from "@work-system/ui/patterns/thread/thread-parts";
import { CloudIcon, SearchIcon, UserPlusIcon } from "lucide-react";

export interface ChannelMember {
  id: string;
  name: string;
  email: string;
  avatarSrc?: string;
}

/** A cloud agent that can be mentioned in the channel (P-249). */
export interface ChannelAgent {
  id: string;
  alias: string;
  /** For example `ChatGPT Dot`. */
  service: string;
  status: "connected" | "pending" | "disconnected";
}

const agentStatusNotes = {
  pending: "Not connected yet",
  disconnected: "Disconnected",
};

export interface MembersDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** People only. Agents aren't counted. */
  memberCount: number;
  /** Members that match the search. */
  members: ChannelMember[];
  /** Cloud agents that match the search, under the members. */
  agents?: ReadonlyArray<ChannelAgent>;
  query: string;
  onQueryChange?: (query: string) => void;
  /**
   * People who can view the channel and haven't joined (01 C-08). Leave it
   * out to hide `Add people`.
   */
  candidates?: ChannelCandidate[];
  onAddPerson?: (memberId: string) => void;
  /**
   * A group DM's `Add people`, which opens AddPeopleDialog of patterns/dm
   * instead of the Combobox (05 DM-16). Leave `candidates` out with it.
   */
  onAddPeople?: () => void;
}

/** Members of a channel (01 참여자 Dialog, C-08). */
export function MembersDialog({
  open,
  onOpenChange,
  memberCount,
  members,
  agents = [],
  query,
  onQueryChange,
  candidates,
  onAddPerson,
  onAddPeople,
}: MembersDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="members-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            Members <span className="text-muted-foreground">{memberCount}</span>
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div className="flex items-center gap-2">
            <InputGroup className="flex-1">
              <InputGroupAddon>
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput
                aria-label="Search members"
                placeholder="Search members"
                value={query}
                onChange={(event) => onQueryChange?.(event.target.value)}
              />
            </InputGroup>
            {candidates ? (
              <AddPeople candidates={candidates} onAddPerson={onAddPerson} />
            ) : null}
            {onAddPeople && !candidates ? (
              <Button variant="outline" onClick={onAddPeople}>
                <UserPlusIcon />
                Add people
              </Button>
            ) : null}
          </div>
          <div
            data-slot="members-list"
            className="flex h-80 flex-col overflow-y-auto"
          >
            {members.length === 0 && agents.length === 0 ? (
              <p className="py-6 text-center text-paragraph-small text-muted-foreground">
                No members match "{query}"
              </p>
            ) : null}
            {members.map((member) => (
              <Item key={member.id} size="sm" className="flex-nowrap">
                <ItemMedia>
                  <ThreadAvatar
                    person={{ name: member.name, avatarSrc: member.avatarSrc }}
                    size="floating"
                  />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="block w-full truncate">
                    {member.name}
                  </ItemTitle>
                  <ItemDescription className="truncate">
                    {member.email}
                  </ItemDescription>
                </ItemContent>
              </Item>
            ))}
            {agents.length > 0 ? (
              <section
                aria-labelledby="members-dialog-agents"
                data-slot="members-agents"
                className="flex flex-col"
              >
                <h3
                  id="members-dialog-agents"
                  className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground"
                >
                  Agents
                </h3>
                {agents.map((agent) => (
                  <Item key={agent.id} size="sm" className="flex-nowrap">
                    <ItemMedia>
                      <Avatar size="sm">
                        <AvatarFallback aria-label={agent.alias}>
                          <CloudIcon />
                        </AvatarFallback>
                      </Avatar>
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle className="block w-full truncate">
                        {agent.alias}
                      </ItemTitle>
                      <ItemDescription className="truncate">
                        {agent.status === "connected"
                          ? agent.service
                          : `${agent.service} · ${agentStatusNotes[agent.status]}`}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                ))}
              </section>
            ) : null}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

type ChannelCandidate = ChannelMember & { disabled?: boolean };

/** `Add people` opens a Combobox of the people who can join (01 참여자 Dialog). */
function AddPeople({
  candidates,
  onAddPerson,
}: {
  candidates: ChannelCandidate[];
  onAddPerson?: (memberId: string) => void;
}) {
  return (
    <Combobox
      items={candidates}
      itemToStringLabel={(person: ChannelMember) => person.name}
      value={null}
      onValueChange={(person: ChannelCandidate | null) => {
        if (person && !person.disabled) {
          onAddPerson?.(person.id);
        }
      }}
    >
      <ComboboxTrigger render={<Button variant="outline" />}>
        <UserPlusIcon />
        Add people
      </ComboboxTrigger>
      <ComboboxContent align="end" className="w-72">
        <ComboboxInput showTrigger={false} placeholder="Search people" />
        <ComboboxEmpty>No people found</ComboboxEmpty>
        <ComboboxList>
          {(person: ChannelCandidate) => (
            <ComboboxItem
              key={person.id}
              value={person}
              disabled={person.disabled}
            >
              <ThreadAvatar
                person={{ name: person.name, avatarSrc: person.avatarSrc }}
                size="floating"
              />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{person.name}</span>
                <span className="truncate text-paragraph-mini text-muted-foreground">
                  {person.email}
                </span>
              </span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
