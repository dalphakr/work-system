import {
  type DataContextLocation,
  formatDataContextLocation,
} from "@work-system/protocol/context";
import type { PrivateThread } from "./private-store.ts";
import { assignedBranch, branch, type Projects } from "./projects.ts";

// The Issue key at the start of a branch Work System assigned, `issue/{key}`
// or `{key}-{title}` (03 BR-03).
const issueKey = /^(?:issue\/)?([a-z][a-z0-9]*-\d+)(?:-|$)/;

export type DeviceLocation = {
  workspaceId?: string;
  workspaceName?: string;
  projects: Projects;
  sessionCache?: string;
};

export function withDataChannelLocation(
  context: string | undefined,
  location: DataContextLocation,
) {
  const rendered = formatDataContextLocation(location);
  const opening = '<work_system_context version="1">\n';
  return context?.startsWith(opening)
    ? `${opening}${rendered}\n${context.slice(opening.length)}`
    : `${rendered}${context ? `\n${context}` : ""}`;
}

export type RunLocation = Awaited<ReturnType<typeof runLocation>>;

const contextOpening = '<work_system_context version="1">\n';
const escapeAttribute = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

// 04 8-5 item 2 and 8-7: where the run works on this device. A file's
// comment channel names the project and the file path, never its contents
// (06 FC-08). Without a current Issue only the real branch name is written
// (7-2). A data channel's <location> already names the RDB (08 DC-07), so the
// device's fields join that element. A run sent without assembled context
// keeps its plain prompt.
export function withRunLocation(
  context: string | undefined,
  location: RunLocation,
) {
  if (!context?.startsWith(contextOpening)) return context;
  const file = location.channel.type === "file";
  const fields: [string, string | null | undefined][] = [
    ["workspace", location.workspace.name],
    ["project", location.project?.name ?? location.project?.id],
    file
      ? ["channel_type", "file"]
      : ["channel", location.channel.name ? `#${location.channel.name}` : null],
    ["path", file ? location.channel.name : null],
    ["cwd", location.workFolder],
    ["branch", location.branch],
    ["current_issue", location.currentIssue],
    ["cache", location.sessionCache],
  ];
  const attributes = fields
    .filter((field): field is [string, string] => !!field[1])
    .map(([name, value]) => `${name}="${escapeAttribute(value)}"`)
    .join(" ");
  const rest = context.slice(contextOpening.length);
  return rest.startsWith("<location ")
    ? `${contextOpening}<location ${attributes} ${rest.slice("<location ".length)}`
    : `${contextOpening}<location ${attributes} />\n${rest}`;
}

// Where a run works, for context_get_location (04 7-8, command table
// context.getLocation). Everything comes from this device, so it answers
// while the server can't be reached (9-10).
export async function runLocation(t: PrivateThread, device: DeviceLocation) {
  const mappings = await device.projects.listMappings();
  const linkedProjects = [];
  for (const m of mappings) {
    const resolved = await device.projects
      .resolve(m.projectId)
      .catch(() => null);
    if (resolved)
      linkedProjects.push({
        projectId: m.projectId,
        name: m.name ?? m.repository,
        localFolder: resolved.root,
      });
  }
  const mapping = mappings.find((m) => m.projectId === t.projectId);
  const folder = linkedProjects.find((p) => p.projectId === t.projectId);
  // 7-2: the run works on the checked-out branch, which may have no Issue.
  const checkedOut = folder
    ? (await branch(folder.localFolder).catch(() => "")) || null
    : null;
  const key =
    checkedOut && assignedBranch.safeParse(checkedOut).success
      ? issueKey.exec(checkedOut)?.[1]
      : undefined;
  return {
    workspace: {
      id: device.workspaceId ?? null,
      name: device.workspaceName ?? null,
    },
    project: t.projectId
      ? {
          id: t.projectId,
          name: mapping ? (mapping.name ?? mapping.repository) : null,
        }
      : null,
    channel: {
      id: t.channelId,
      name: t.channelDisplay?.name ?? null,
      type: t.channelDisplay?.type ?? null,
    },
    aiThread: { id: t.id },
    workFolder: t.cwd,
    branch: checkedOut,
    currentIssue: key ? key.toUpperCase() : null,
    linkedProjects,
    sessionCache: device.sessionCache ?? null,
  };
}
