import {
  attachmentChunkBytes,
  conversationCommands as c,
  maxAttachmentBytes,
} from "@work-system/protocol/conversations";
import type { Session, Workspace } from "./api";
import { native } from "./native";
import { readSlots } from "./read-slots";

// Prefer the WebView's byte codecs on newer phones. The ES2023 fallback
// remains necessary on older iOS versions and Android WebViews.
const byteCodec = Uint8Array as typeof Uint8Array & {
  fromBase64?: (text: string) => Uint8Array<ArrayBuffer>;
};

export function toBase64(bytes: Uint8Array) {
  const view = bytes as Uint8Array & { toBase64?: () => string };
  if (typeof view.toBase64 === "function") return view.toBase64();
  let value = "";
  for (let i = 0; i < bytes.byteLength; i += 0x4000)
    value += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
  return btoa(value);
}
export function fromBase64(text: string) {
  if (typeof byteCodec.fromBase64 === "function")
    return byteCodec.fromBase64(text);
  const binary = atob(text);
  const data = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i);
  return data;
}
export function escapeLabel(name: string) {
  return name.replace(/[\\[\]]/g, "\\$&").replace(/[\r\n]+/g, " ");
}
export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  return bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(1)} MB`
    : `${Math.ceil(bytes / 1024)} KB`;
}

export type Upload = {
  id: string;
  file: File;
  offset: number;
  ready: boolean;
  error?: string;
};
export async function upload(
  api: Workspace,
  me: Session,
  upload: Upload,
  signal: AbortSignal,
  progress: (offset: number) => void,
) {
  const { id, file } = upload;
  if (file.size > maxAttachmentBytes)
    throw new Error("Choose a file no larger than 100 MB.");
  let offset = upload.offset;
  do {
    signal.throwIfAborted();
    const slice = file.slice(offset, offset + attachmentChunkBytes);
    const part = new Uint8Array(await slice.arrayBuffer());
    const ack = await api.call(
      c.upload,
      {
        id,
        name: file.name,
        size: file.size,
        offset,
        data: toBase64(part),
        expectedMemberId: me.member.id,
        expectedWorkspaceId: me.workspace.id,
      },
      signal,
    );
    if (
      ack.id !== id ||
      ack.received < offset + part.length ||
      ack.received > file.size ||
      (ack.received === file.size && !ack.ready)
    )
      throw new Error("The upload was not confirmed.");
    offset = ack.received;
    progress(offset);
  } while (offset < file.size);
}

export type AttachmentBytes = {
  id: string;
  name: string;
  bytes: Uint8Array<ArrayBuffer>;
  preview: string | null;
};

// The native client has five network workers. Leave capacity for chat and
// account traffic even when several inline images come into view together.
const readers = 3;
const readPart = readSlots(readers);

export async function download(
  api: Workspace,
  id: string,
  signal: AbortSignal,
  progress?: (bytes: number, total: number) => void,
  cached?: AttachmentBytes,
): Promise<AttachmentBytes> {
  const info = await readPart(api, signal, () =>
    api.call(c.attachment, { id }, signal),
  );
  if (
    info.id !== id ||
    !info.ready ||
    info.size > maxAttachmentBytes ||
    info.size < 0
  )
    throw new Error("This attachment isn't available.");
  // A completed attachment is immutable. Re-authorize it on each refresh,
  // but keep playback and PDF position when the original is already open.
  if (
    cached?.id === id &&
    cached.name === info.name &&
    cached.bytes.byteLength === info.size &&
    cached.preview === info.preview
  )
    return cached;
  const bytes = new Uint8Array(info.size);
  const requests = new AbortController();
  const stop = () => requests.abort();
  let next = 0;
  let received = 0;
  const worker = async () => {
    while (next < bytes.length) {
      const offset = next;
      next += attachmentChunkBytes;
      const size = Math.min(attachmentChunkBytes, bytes.length - offset);
      // Keep the server's per-chunk authorization. Write each response to
      // its absolute position rather than relying on arrival order.
      const result = await readPart(api, requests.signal, () =>
        api.call(c.download, { id, offset }, requests.signal),
      );
      requests.signal.throwIfAborted();
      if (result.data.length !== Math.ceil(size / 3) * 4)
        throw new Error("The download is incomplete.");
      const part = fromBase64(result.data);
      if (part.length !== size) throw new Error("The download is incomplete.");
      bytes.set(part, offset);
      received += size;
      progress?.(received, bytes.length);
    }
  };
  signal.throwIfAborted();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const count = Math.min(
      readers,
      Math.ceil(bytes.length / attachmentChunkBytes),
    );
    await Promise.all(Array.from({ length: count }, worker));
    signal.throwIfAborted();
    api.lifetime.signal.throwIfAborted();
    return { id, name: info.name, bytes, preview: info.preview };
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

let exporting = false;
export async function exportCopy(name: string, bytes: Uint8Array) {
  if (exporting) throw new Error("Finish saving the previous file first.");
  exporting = true;
  try {
    for (
      let offset = 0;
      offset < Math.max(bytes.length, 1);
      offset += attachmentChunkBytes
    ) {
      await native("exportPart", {
        offset,
        data: toBase64(bytes.subarray(offset, offset + attachmentChunkBytes)),
      });
    }
    return await native<boolean>("export", {
      name: name.split(/[/\\]/).pop() || "File",
      size: bytes.byteLength,
    });
  } catch (error) {
    await native("abortExport").catch(() => {});
    throw error;
  } finally {
    exporting = false;
  }
}
