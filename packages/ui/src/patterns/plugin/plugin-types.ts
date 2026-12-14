import type { ReactNode } from "react";

/** What the host shows of a plugin in its tabs, menus, and states (07 화면). */
export type PluginIdentity = {
  /** The name in plugin.json. Unique in the workspace (PK-05). */
  name: string;
  /** The title of its tabs and the label of its menu items. */
  displayName: string;
  /** The plugin's 16px icon, usually an img of its packaged SVG. Without it the puzzle icon shows. */
  icon?: ReactNode;
};

/** The current member's OAuth connection to a remote MCP server (PX-06). */
export type PluginConnection = {
  /** Older hosts only supplied the account label. */
  connected?: boolean;
  /** A provider may omit the label even after a successful connection. */
  account: string | null;
};

export function getPluginConnectionStatus(connection?: PluginConnection) {
  if (!connection) return;
  const { account, connected = account !== null } = connection;
  if (!connected) return { connected, label: "Not connected" };
  return {
    connected,
    label: account === null ? "Connected" : `Connected as ${account}`,
  };
}
