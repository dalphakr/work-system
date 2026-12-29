import { pluginOpenInput } from "@work-system/protocol/plugins";
import { z } from "zod";
import type { connectHost } from "../markdown/bridge.ts";
import {
  discardMarkdownDraft,
  keepMarkdownDraft,
  readMarkdownDraft,
  readMarkdownFile,
  resourceUri,
  writeMarkdownFile,
} from "../markdown/file-resource.ts";
import {
  type FileSnapshot,
  type FileState,
  MarkdownFileSync,
} from "../markdown/file-sync.ts";
import manifest from "./plugin.json" with { type: "json" };

export const extensions = manifest.extensions["work-system"].fileTypes.map(
  ({ extension }) => extension,
);
export const appInfo = {
  name: manifest.interface.displayName,
  version: manifest.version,
};
// The host sends a file descriptor, not a strict plugin.open request. Read
// only the fields consumed by the guest, including validated line ranges.
export const linkedFile = z.object({
  lines: pluginOpenInput.shape.lines,
  name: z.string().min(1),
  resourceUri,
  ref: z.string().optional(),
  refOrigin: z.object({ kind: z.string() }).optional(),
  attachment: z.boolean().optional(),
  writable: z.boolean().optional(),
  canComment: z.boolean().optional(),
});
export const toolInput = z.object({
  arguments: z.object({ file: linkedFile }),
});
export const workspace = z.object({
  readerLayout: z.literal("ipad").optional(),
  file: linkedFile.optional(),
  writable: z.boolean().optional(),
  canComment: z.boolean().optional(),
  attachment: z.boolean().optional(),
  fileMenu: z.boolean().optional(),
  displayOptions: z
    .object({
      lineNumbers: z.boolean().optional(),
      minimap: z.boolean().optional(),
    })
    .optional(),
});
export const context = z.object({
  theme: z.enum(["light", "dark"]).optional(),
  "work-system/context": workspace.optional(),
  "work-system/saveBanner": z.boolean().optional(),
});
export type LinkedFile = z.output<typeof linkedFile>;
export type Workspace = z.output<typeof workspace>;
export type Host = ReturnType<typeof connectHost>;

export function access(file: LinkedFile, scope: Workspace, preview: boolean) {
  const project =
    !preview &&
    !scope.attachment &&
    !file.attachment &&
    file.resourceUri.startsWith("ws-file://");
  const extension = file.name.split(".").pop()?.toLowerCase();
  return {
    project,
    writable:
      project &&
      file.ref === undefined &&
      !file.refOrigin &&
      (scope.writable ?? file.writable) === true &&
      !!extension &&
      file.name.includes(".") &&
      extensions.includes(extension),
    canComment: project && (scope.canComment ?? file.canComment) === true,
  };
}

// Monaco normalizes a model to one EOL. Never let that normalization
// become a write to a mixed or CR-only source, including a recovered draft.
export function unsupportedEol(text: string) {
  return (
    /\r(?!\n)/.test(text) || (text.includes("\r\n") && /(?<!\r)\n/.test(text))
  );
}

function validate(text: string) {
  if (text.includes("\0") || /[\ud800-\udfff]/u.test(text))
    throw new Error("The file is not valid UTF-8 text.");
}
function safeSnapshot(file: FileSnapshot) {
  validate(file.text);
  return unsupportedEol(file.text) ? { ...file, revision: undefined } : file;
}
function validateEdit(text: string) {
  validate(text);
  if (unsupportedEol(text)) throw new Error("Unsupported line endings.");
}

// Attachments and some repository files are returned as base64 even for
// source code. Decode strictly and retain the BOM in the sync snapshot.
const blobs = z.looseObject({
  contents: z.array(
    z.looseObject({
      uri: resourceUri,
      blob: z.string().optional(),
      text: z.string().optional(),
    }),
  ),
});
function decodeResource(value: unknown, uri: string) {
  const result = blobs.safeParse(value);
  if (!result.success) return value;
  for (const item of result.data.contents) {
    if (item.uri !== uri || item.blob === undefined) continue;
    if (item.text !== undefined) throw new Error("Ambiguous file contents.");
    const data = atob(item.blob);
    const bytes = Uint8Array.from(data, (c) => c.charCodeAt(0));
    item.text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    // A binary resource has no host text write contract.
    delete item._meta;
  }
  return result.data;
}

export function textSync(
  host: Pick<Host, "request">,
  uri: string,
  writable: boolean,
  change: (state: FileState) => void,
) {
  let active = true;
  const reader: Pick<Host, "request"> = {
    request: async (method, params) =>
      decodeResource(await host.request(method, params), uri),
  };
  const read = async () => safeSnapshot(await readMarkdownFile(reader, uri));
  // Reconfirm a failed dirty notification on an explicit save retry.
  // A newer edit supersedes the retry and must confirm its own revision.
  let failedEdit: object | undefined;
  let latestEdit: object | undefined;
  const sync = new MarkdownFileSync(
    {
      read,
      async readDraft() {
        const result = await readMarkdownDraft(reader, uri);
        const file =
          result.file === undefined && result.draft
            ? await read()
            : result.file && safeSnapshot(result.file);
        if (result.draft) {
          validateEdit(result.draft.text);
          if (file && (!file.etag || file.revision === undefined))
            throw new Error("Cannot restore a draft to an unsupported file.");
        }
        return { ...result, file };
      },
      async write(input) {
        validateEdit(input.text);
        if (input.ifMatch === undefined)
          throw new Error("Missing file version.");
        if (failedEdit) await host.request("work-system/editing", failedEdit);
        else await sync.waitForQueryEdit();
        if (!active) throw new Error("The file was closed.");
        return writeMarkdownFile(host, uri, input);
      },
      async keepDraft(draft) {
        validateEdit(draft.text);
        return keepMarkdownDraft(host, uri, draft);
      },
      discardDraft: (draft) => discardMarkdownDraft(host, uri, draft),
      async editing(edit) {
        latestEdit = edit;
        failedEdit = undefined;
        try {
          await host.request("work-system/editing", edit);
        } catch (error) {
          if (active && edit.dirty && edit === latestEdit) failedEdit = edit;
          throw error;
        }
      },
      readOnlyNotice() {
        void host.request("work-system/readOnlyNotice", {}).catch(() => {});
      },
    },
    writable,
    change,
  );
  return {
    sync,
    async overwrite(etag: string) {
      // A conflict may be an external replacement by a binary or mixed-EOL file.
      const fresh = await read().catch(() => undefined);
      if (
        !active ||
        !fresh ||
        fresh.etag !== etag ||
        fresh.revision === undefined
      )
        return false;
      return sync.resolve("overwrite", etag);
    },
    dispose(revoke = false) {
      active = false;
      if (revoke) sync.setWritable(false);
      sync.dispose();
    },
  };
}
