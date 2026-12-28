import type { Channel } from "./api";

type Membership = Pick<Channel, "type" | "joined" | "archived">;

export function ordinary(ch: Pick<Channel, "type">) {
  return ch.type === "workspace" || ch.type === "project";
}

export function canLeave(ch: Membership) {
  return (
    ch.joined && (ordinary(ch) || (!ch.archived && ch.type === "group_dm"))
  );
}

export function canAdd(ch: Membership & Pick<Channel, "canPost">) {
  return !ch.archived && ch.canPost && canLeave(ch);
}

export function canUnarchive(
  ch: Pick<Channel, "type" | "archived"> & { canManage?: boolean },
) {
  return ch.archived && ordinary(ch) && ch.canManage === true;
}

// channel.list with archived:true includes active rooms. A missing directory
// or an empty one is not evidence that archived rooms are available.
export function onlyArchived(
  rows: readonly Pick<Channel, "type" | "projectId" | "archived">[] | undefined,
  scope: "workspace" | "all" | { projectId: string },
) {
  let found = false;
  for (const row of rows ?? []) {
    if (!ordinary(row)) continue;
    if (scope === "workspace" && row.type !== "workspace") continue;
    if (typeof scope === "object" && row.projectId !== scope.projectId)
      continue;
    if (!row.archived) return false;
    found = true;
  }
  return found;
}

// Keep the channel marker with the start of the name when a sentence wraps.
export function channelReference(name: string) {
  return `#\u00a0${name}`;
}

export function channelNameError(name: string, taken: boolean) {
  if (taken) return "A channel with this name already exists.";
  if (name.includes("#")) return "Channel names can’t include #.";
  return undefined;
}
