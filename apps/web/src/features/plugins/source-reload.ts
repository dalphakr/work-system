import type { ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import { pluginFileRevision } from "@work-system/protocol/plugins";

interface FileGrant {
  viewId: string;
  hostViewId?: string;
  hostContext: { file?: { resourceUri: string } };
}

/** Check access and bind the new checkout to its own grant before retiring the old editor. */
export async function prepareSourceReload(
  original: FileGrant,
  replacement: FileGrant,
  read: (uri: string) => Promise<ReadResourceResult>,
  signal: AbortSignal,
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
  const response = await read(uri);
  signal.throwIfAborted();
  return pluginFileRevision.parse(
    response.contents.find((item) => item.uri === uri)?._meta,
  );
}
