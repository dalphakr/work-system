import { agentToolName } from "./agent-tool-name.ts";

// One source of truth for server discovery, delegated post reads and
// journals written before the server started advertising this metadata.
export const trackContextMeta = "work-system/track-context";
export const trackedPostCommands = [
  "thread.get",
  "thread.listReplies",
  "thread.listShares",
  "thread.listInChannel",
  "thread.listSent",
  "thread.listFollowed",
  "thread.listFiles",
  "file.listMentions",
  "notification.get",
  "notification.list",
  "later.list",
  "dm.list",
  "search.threads",
  "agentRun.list",
  "attachment.get",
  "attachment.read",
  "pluginToolResult.get",
  "thread.listAgentRoots",
] as const;

const tracked = new Set<string>([
  ...trackedPostCommands,
  "context.getThread",
  "context.getChannel",
  "context.assemble",
]);
export const tracksContext = (command: string) => tracked.has(command);

// Some providers qualify the name, others put the server in a separate
// field. Old log entries only have the bare name. Never match by substring.
const prefix = "mcp__work_system__";
const normalize = (name: string) => name.replaceAll(".", "_").toLowerCase();
const legacy = new Set(["thread_search", "list_threads"]);
for (const command of tracked) {
  legacy.add(normalize(agentToolName(command)));
  legacy.add(normalize(command));
  legacy.add(normalize(command.replace(/([a-z])([A-Z])/g, "$1_$2")));
}

export function isTrackedTool(
  name: unknown,
  server?: unknown,
  registered?: ReadonlySet<string>,
): name is string {
  if (typeof name !== "string") return false;
  const qualified = name.toLowerCase().startsWith(prefix);
  if (!qualified && server && server !== "work_system") return false;
  const bare = qualified ? name.slice(prefix.length) : name;
  return !!registered?.has(bare) || legacy.has(normalize(bare));
}
