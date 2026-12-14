import { queryOptions } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import type { ScreenProps } from "../../feature";
import { hasLocalRuntime } from "../local/client";
import { privateOriginal } from "../local/private-original";
import {
  type AttachmentSource,
  localAttachmentMissing,
} from "./attachment-transfer";
import { attachmentMetaKey } from "./data";

/** Draft validation and the inline card must resolve the same original. */
export function attachmentMeta(
  p: Pick<ScreenProps, "session" | "command">,
  id: string,
  preferLocal: boolean,
  source?: AttachmentSource,
) {
  const deviceOnly = source === "local";
  const probe = source !== "remote" && preferLocal && hasLocalRuntime();
  const key = attachmentMetaKey(p, id, probe);
  return queryOptions({
    queryKey: deviceOnly ? [...key, "device"] : key,
    networkMode: probe || deviceOnly ? "always" : "online",
    queryFn: async ({ signal }) => {
      if (probe || deviceOnly) {
        try {
          const file = await privateOriginal(p.session, id);
          return { file, source: "local" as const };
        } catch (error) {
          // A saved device upload never needs to disclose its ID to the server.
          // Older drafts have no origin, so try this account's local store first.
          if (deviceOnly || !localAttachmentMissing(error)) throw error;
        }
      }
      signal.throwIfAborted();
      const file = await p.command(c.attachment, { id }, signal);
      return { file, source: "remote" as const };
    },
    retry: false,
  });
}
