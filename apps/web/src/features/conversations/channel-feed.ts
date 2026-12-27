export {
  channelFeedItems,
  type FileActivity,
  isChannelReadPost,
} from "@work-system/protocol/channel-feed";

import { CommandError, refusedInput } from "../../api.ts";

// 0.1.1221 sends only the Zod message, without its issue path, on the wire.
export function rejectsThreadFeedOption(error: unknown) {
  return (
    error instanceof CommandError &&
    error.status === 400 &&
    error.code === "invalid_input" &&
    refusedInput(error) === 'Invalid option: expected one of "events"|"hidden"'
  );
}
