import {
  pluginCommands as c,
  pluginName,
  remoteMcpUrl,
} from "@work-system/protocol/plugins";
import type { SidebarProps } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";

export type RemoteSource = {
  source: "remote";
  url: string;
  name?: string;
  displayName?: string;
};

export async function inspectRemote(
  command: SidebarProps["command"],
  url: string,
  name: string | undefined,
  signal: AbortSignal,
) {
  if (isIPad()) throw Error("Plugin installation is unavailable on iPad.");
  const address = remoteMcpUrl.safeParse(url.trim());
  if (!address.success)
    throw new Error(
      "Enter an HTTPS service URL without credentials or a fragment.",
    );
  const requestedName = name?.trim();
  if (requestedName && !pluginName.safeParse(requestedName).success)
    throw new Error(
      "Use 2–40 lowercase letters, numbers or hyphens, starting with a letter.",
    );
  const source: RemoteSource = {
    source: "remote",
    url: address.data,
    ...(requestedName ? { name: requestedName } : {}),
  };
  const metadata = await command(c.inspect, source, signal);
  if (metadata.source !== "remote")
    throw new Error("The server did not verify this MCP address.");
  return {
    metadata,
    source: {
      ...source,
      name: metadata.name,
      displayName: metadata.displayName,
    },
  };
}

export function canAddRemote(metadata: {
  requiresOAuth?: boolean;
  connection?: { connected: boolean };
}) {
  return !metadata.requiresOAuth || metadata.connection?.connected === true;
}

export function remoteConnection(connection?: {
  connected: boolean;
  accountLabel: string | null;
}) {
  return {
    connected: connection?.connected === true,
    account: connection?.accountLabel ?? null,
  };
}
