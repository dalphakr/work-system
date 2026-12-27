import type { ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import { pluginFileRevision } from "@work-system/protocol/plugins";

import { folderMembers } from "./file-session.ts";

interface FileGrant {
  viewId: string;
  hostViewId?: string;
  hostContext: { file?: { resourceUri: string; kind?: "file" | "folder" } };
}

/** Check access and bind the new checkout to its own grant before retiring the old editor. */
export async function prepareSourceReload(
  original: FileGrant,
  replacement: FileGrant,
  read: (uri: string) => Promise<ReadResourceResult>,
  signal: AbortSignal,
  sourceUri?: string,
) {
  signal.throwIfAborted();
  const uri = original.hostContext.file?.resourceUri;
  if (
    !uri ||
    replacement.hostContext.file?.resourceUri !== uri ||
    (original.hostViewId ?? original.viewId) ===
      (replacement.hostViewId ?? replacement.viewId)
  )
    throw new Error("The new source requires a fresh view of the same file.");
  let response = await read(uri);
  signal.throwIfAborted();
  const source = sourceUri ?? uri;
  if (original.hostContext.file?.kind === "folder") {
    if (
      replacement.hostContext.file.kind !== "folder" ||
      !folderMembers(uri, response).has(source)
    )
      throw new Error("The new source is missing the open document.");
    response = await read(source);
  } else if (source !== uri || replacement.hostContext.file.kind === "folder") {
    throw new Error("The new source changed file type.");
  }
  signal.throwIfAborted();
  return pluginFileRevision.parse(
    response.contents.find((item) => item.uri === source)?._meta,
  );
}
