import type { ConversationChannel } from "@work-system/protocol/conversations";

export function channelTabTitle(
  title: string,
  room?: Pick<ConversationChannel, "name" | "type">,
  workspaceName?: string,
) {
  if (!room) return "Channel";
  if (room.type !== "workspace" && room.type !== "project") return room.name;
  const name = room.name.replace(/^(?:#\s*)+/, "");
  if (room.type === "workspace" && workspaceName)
    return `${workspaceName} | ${name}`;
  if (room.type === "project" && title.endsWith(` | ${room.name}`))
    return title.slice(0, -room.name.length) + name;
  return name;
}
