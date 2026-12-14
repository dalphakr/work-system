import { mime } from "@work-system/protocol/plugin-file-mime";
import { fileCommands } from "@work-system/protocol/projects";
import { CommandError, callCommand } from "../../api.ts";
import type { Session } from "../../feature";
import { createUuid } from "../../uuid.ts";
import {
  readOriginal,
  uploadFile,
} from "../conversations/attachment-transfer.ts";
import {
  chooseProjectFiles,
  type ProjectFile,
  readSelectedBundle,
} from "./file-select";

export function answerWidgetFiles(session: Session) {
  const selected = new Map<string, ProjectFile>();
  const uploads = new Map<string, File["type"]>();
  let selecting = false;
  return {
    async select(signal: AbortSignal) {
      if (selecting) throw new Error("Files are being selected.");
      selecting = true;
      try {
        const files = await chooseProjectFiles(session, "remote", signal);
        return {
          files: files.map((file) => {
            selected.set(file.uri, file);
            return {
              fileId: file.uri,
              fileName: file.path.split("/").at(-1),
              mimeType: file.bundle ? "application/zip" : mime(file.path),
            };
          }),
        };
      } finally {
        selecting = false;
      }
    },
    async upload(file: File, signal: AbortSignal) {
      const id = createUuid();
      await uploadFile(callCommand, session, id, file, () => {}, signal);
      const fileId = "attachment://" + id;
      uploads.set(fileId, file.type || mime(file.name));
      return { fileId };
    },
    async read(uri: string, signal: AbortSignal) {
      const file = selected.get(uri);
      if (file) {
        if (file.bundle) return readSelectedBundle(file, session, signal);
        const raw = await callCommand(
          fileCommands.read,
          { projectId: file.projectId, path: file.path },
          signal,
        );
        return {
          contents: [
            {
              uri,
              mimeType: mime(file.path),
              ...(raw.encoding === "base64"
                ? { blob: raw.content }
                : { text: raw.content }),
            },
          ],
        };
      }
      const type = uploads.get(uri);
      if (!type)
        throw new CommandError(
          "not_found",
          "File not selected in this widget.",
          404,
        );
      const { blob } = await readOriginal(
        callCommand,
        session,
        uri.slice("attachment://".length),
        signal,
        "remote",
        50 * 1024 * 1024,
      );
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192)
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { contents: [{ uri, mimeType: type, blob: btoa(binary) }] };
    },
  };
}
