import type { Channel } from "./api";
import { matchesRecipients, recentFirst } from "./foundation-state";

// Only the exact-member read includes closed groups. The open list can
// supply a preview, but cannot establish a match or prove there are none.
export function groupChoices(
  self: string,
  ids: string[],
  exact: Channel[] | undefined,
  open: Channel[] | undefined,
) {
  if (!exact) return undefined;
  const matches = exact.filter((room) => matchesRecipients(room, self, ids));
  if (!matches.length) return matches;
  const byId = new Map(open?.map((room) => [room.id, room]));
  return matches
    .map((room) => {
      const source = byId.get(room.id);
      return room.latestPost === undefined &&
        source &&
        matchesRecipients(source, self, ids)
        ? { ...room, latestPost: source.latestPost }
        : room;
    })
    .sort(recentFirst);
}

export function groupTitle(room: Channel, self: string) {
  return (
    room.groupName ||
    room.participants
      .filter((p) => p.id !== self)
      .map((p) => p.name)
      .sort((a, b) => a.localeCompare(b))
      .join(", ")
  );
}

export type GroupAttempt = {
  memberIds: string[];
  name: string;
  channelId: string;
};

// dm.createGroup deduplicates by channelId alone. Never reuse an old ID
// for a different set of people or a different submitted name.
function groupAttempt(
  ids: string[],
  draft: string,
  previous: GroupAttempt | undefined,
  newId: () => string,
): GroupAttempt {
  const memberIds = [...ids].sort();
  const name = draft.trim();
  if (
    previous &&
    previous.name === name &&
    previous.memberIds.length === memberIds.length &&
    memberIds.every((id, index) => previous.memberIds[index] === id)
  )
    return previous;
  return { memberIds, name, channelId: newId() };
}

export function validGroupName(name: string) {
  return name.length <= 80 && !/[#\r\n]/.test(name);
}

export function groupRequest(
  choices: Channel[] | undefined,
  action: "create" | { open: string },
  ids: string[],
  draft: string,
  previous: GroupAttempt | undefined,
  newId: () => string,
) {
  if (!choices || ids.length < 2) return;
  if (action !== "create") {
    if (!choices.some((room) => room.id === action.open)) return;
    return { kind: "open", input: { channelId: action.open } } as const;
  }
  if (!validGroupName(draft)) return;
  return {
    kind: "create",
    input: groupAttempt(ids, draft, previous, newId),
  } as const;
}
