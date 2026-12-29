import { pluginCommands as c } from "@work-system/protocol/plugins";
import type { z } from "zod";
import type { SidebarProps } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import { createUuid } from "../../uuid.ts";
import { uploadFile } from "../conversations/attachment-transfer.ts";

type Client = Pick<SidebarProps, "session" | "command">;
export type PackageUpload = { file: File; uploadId: string };
export function selectPackage(file: File): PackageUpload {
  return { file, uploadId: createUuid() };
}

async function uploadPackage(
  { command, session }: Client,
  { file, uploadId }: PackageUpload,
  signal: AbortSignal,
) {
  if (isIPad()) throw Error("Plugin installation is unavailable on iPad.");
  if (!/\.zip$/i.test(file.name)) throw new Error("Choose a .zip file.");
  await uploadFile(command, session, uploadId, file, () => {}, signal);
  signal.throwIfAborted();
  return uploadId;
}

export type InstallSource =
  | { source: "directory"; name: string; packageHash: string }
  | { source: "package"; uploadId: string; packageHash: string }
  | { projectId: string; path: string; commitSha: string };
type Metadata = z.output<typeof c.inspect.output>;
export type InspectedPlugin = { metadata: Metadata; source: InstallSource };

export async function inspectPackage(
  client: Client,
  selection: PackageUpload,
  signal: AbortSignal,
): Promise<InspectedPlugin> {
  const uploadId = await uploadPackage(client, selection, signal);
  const metadata = await client.command(
    c.inspect,
    { source: "package", uploadId },
    signal,
  );
  if (
    metadata.source !== "package" ||
    !/^[0-9a-f]{64}$/.test(metadata.packageHash)
  )
    throw new Error("The server did not verify this package.");
  return {
    metadata,
    source: { source: "package", uploadId, packageHash: metadata.packageHash },
  };
}

export async function stagePackage(
  client: Client,
  pluginId: string,
  selection: PackageUpload,
  signal: AbortSignal,
) {
  const uploadId = await uploadPackage(client, selection, signal);
  return client.command(c.updates, { pluginId, uploadId }, signal);
}
