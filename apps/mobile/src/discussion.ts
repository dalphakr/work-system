import {
  type DataChannelAddress,
  dataChannelCommands,
  type RowAnchor,
} from "@work-system/protocol/data-channels";
import {
  type FileAddress,
  type FileAnchor,
  fileCommentCommands,
} from "@work-system/protocol/file-comments";
import type { Workspace } from "./api";

export type Discussion =
  | { kind: "file"; file: FileAddress; anchor?: FileAnchor }
  | { kind: "data"; data: DataChannelAddress; anchor?: RowAnchor };

/** A missing channel is a valid result. Opening the reader cannot create it. */
export function readDiscussion(
  api: Workspace,
  target: Discussion,
  signal?: AbortSignal,
) {
  return target.kind === "file"
    ? api.call(fileCommentCommands.get, target.file, signal)
    : api.call(dataChannelCommands.get, target.data, signal);
}

/** Resolve only on Send. Include the address so a new comment remains
 * unambiguous even if requests reach different workspace processes.
 * Replies use their existing channelId and parentThreadId instead. */
export async function commentDestination(
  api: Workspace,
  target: Discussion,
  signal?: AbortSignal,
) {
  if (target.kind === "file") {
    const { channelId } = await api.call(
      fileCommentCommands.ensure,
      target.file,
      signal,
    );
    return {
      channelId,
      file: target.file,
      ...(target.anchor && { fileAnchor: target.anchor }),
    };
  }
  // The server resolves a data discussion and posts the message atomically.
  return {
    data_channel: target.data,
    ...(target.anchor && { row_anchor: target.anchor }),
  };
}
