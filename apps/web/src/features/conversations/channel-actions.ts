import type { ConversationChannel } from "@work-system/protocol/conversations";

/**
 * 01 C-03, C-07, C-10; 06 FC-04: participants can leave any workspace or
 * project channel—including default channels like general and archived
 * channels—while file comment channels and 1:1 / self DMs cannot be left.
 */
export function canLeaveChannel(channel: {
  joined: boolean;
  type: ConversationChannel["type"];
  isDefault?: boolean;
}) {
  return (
    channel.joined &&
    (channel.type === "workspace" || channel.type === "project")
  );
}
