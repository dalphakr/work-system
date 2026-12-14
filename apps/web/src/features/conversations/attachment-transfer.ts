import {
  attachmentChunkBytes,
  conversationCommands as c,
  maxAttachmentBytes,
} from "@work-system/protocol/conversations";
import { z } from "zod";
import { CommandError, type callCommand } from "../../api.ts";
import type { Session } from "../../feature";
import { LocalCommandError, localCommand } from "../local/client.ts";
import {
  privateOriginal,
  privateOriginalPart,
} from "../local/private-original.ts";

export type AttachmentSource = "local" | "remote";

export function localAttachmentMissing(error: unknown) {
  return (
    error instanceof LocalCommandError &&
    ["not_found", "unknown_command", "runtime_unavailable"].includes(error.code)
  );
}

export async function beginLocalUpload(
  session: Session,
  requestId: string,
  file: File,
) {
  return z.object({ id: z.uuidv7() }).parse(
    await localCommand("local.agent.attachment.begin", {
      requestId,
      name: file.name,
      size: file.size,
      expectedMemberId: session.member.id,
      expectedWorkspaceId: session.workspace.id,
    }),
  );
}

export async function uploadFile(
  command: typeof callCommand,
  session: Session,
  id: string,
  file: File,
  onProgress: (bytes: number) => void,
  signal: AbortSignal,
  source: AttachmentSource = "remote",
) {
  if (file.size > maxAttachmentBytes)
    throw new Error(`${file.name} is over 100 MB.`);
  let offset = 0;
  do {
    signal.throwIfAborted();
    const piece = new Uint8Array(
      await file.slice(offset, offset + attachmentChunkBytes).arrayBuffer(),
    );
    let text = "";
    for (let i = 0; i < piece.length; i += 8192)
      text += String.fromCharCode(...piece.subarray(i, i + 8192));
    const part = {
      expectedMemberId: session.member.id,
      expectedWorkspaceId: session.workspace.id,
      id,
      name: file.name,
      size: file.size,
      offset,
      data: btoa(text),
    };
    const result =
      source === "local"
        ? c.upload.output.parse(
            await localCommand("local.agent.attachment.upload", part),
          )
        : await command(c.upload, part, signal);
    signal.throwIfAborted();
    if (
      result.received < offset + piece.length ||
      result.received > file.size ||
      result.id !== id
    )
      throw new Error("Invalid upload acknowledgment.");
    offset = result.received;
    onProgress(offset);
    if (result.ready) return;
    if (piece.length === 0) throw new Error("Incomplete empty file.");
  } while (offset < file.size);
  throw new Error("Incomplete upload.");
}
export async function readOriginal(
  command: typeof callCommand,
  session: Session,
  id: string,
  signal: AbortSignal,
  source: AttachmentSource,
  maxBytes = Infinity,
) {
  signal.throwIfAborted();
  const file =
    source === "local"
      ? await privateOriginal(session, id)
      : await command(c.attachment, { id }, signal);
  if (file.size > maxBytes)
    throw new CommandError(
      "too_large",
      "File exceeds the download limit.",
      413,
    );
  if (!file.ready) throw new Error("Upload is incomplete.");
  const parts: ArrayBuffer[] = [];
  let offset = 0;
  while (offset < file.size) {
    signal.throwIfAborted();
    const part =
      source === "local"
        ? await privateOriginalPart(session, id, offset)
        : await command(c.download, { id, offset }, signal);
    const binary = atob(part.data);
    if (!binary.length || binary.length > file.size - offset)
      throw new Error("Invalid file response.");
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    parts.push(bytes.buffer);
    offset += bytes.length;
  }
  signal.throwIfAborted();
  return {
    file,
    blob: new Blob(parts, { type: file.preview ?? "application/octet-stream" }),
  };
}
