import { pluginItem } from "@work-system/protocol/plugins";

type Item = ReturnType<typeof pluginItem.parse>;

const screens = {
  markdown: { file: "viewer.html", preview: "preview.html" },
  "text-editor": { file: "file.html", preview: "preview.html" },
  pdf: { file: "file.html", preview: "preview.html" },
  media: { file: "viewer.html", preview: "viewer.html" },
} as const;

// The installation address may have a collision suffix. The server marks only
// bundled sources as builtIn and derives static screen URIs from the package.
export function iPadBuiltin(item: Item) {
  if (
    item.builtIn !== true ||
    item.source !== "included" ||
    item.status !== "enabled" ||
    item.runOn !== null ||
    !item.id ||
    !item.activeReleaseId ||
    !item.entrypoints.length
  )
    return;
  const key = item.entrypoints[0]?.resourceUri.split("/")[2];
  if (
    key !== "markdown" &&
    key !== "text-editor" &&
    key !== "pdf" &&
    key !== "media"
  )
    return;
  for (const { type, screen, resourceUri, toolName } of item.entrypoints) {
    if (type === "thread" || !screen || toolName !== null) return;
    const path = type === "global" ? "global.html" : screens[key][type];
    if (screen.path !== path || resourceUri !== `ui://${key}/${path}`) return;
  }
  return key;
}

function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input);
}

// Apply before returning raw results to sidebar, history and file consumers.
export function filterIPadCommandResult(name: string, result: unknown) {
  if (
    name !== "plugin.list" ||
    !record(result) ||
    !Array.isArray(result.plugins)
  )
    return result;
  return {
    ...result,
    plugins: result.plugins.filter((row) => {
      const parsed = pluginItem.safeParse(row);
      return parsed.success && !!iPadBuiltin(parsed.data);
    }),
  };
}

export function iPadScreen(
  item: Item,
  input: {
    pluginId: string;
    entrypoint: string;
    path?: string;
    filePath?: string;
    fileKind?: string;
    modal?: unknown;
    threadId?: string;
    cachedEditor?: { releaseId: string; uri: string };
    remoteFileEmbed?: { releaseId: string };
    remoteFolderEmbed?: unknown;
  },
) {
  if (
    !iPadBuiltin(item) ||
    input.pluginId !== item.id ||
    (input.path !== undefined && input.path !== "/") ||
    input.modal ||
    input.threadId ||
    input.fileKind === "folder" ||
    input.remoteFolderEmbed ||
    (input.remoteFileEmbed &&
      input.remoteFileEmbed.releaseId !== item.activeReleaseId)
  )
    return;
  const ext = input.filePath?.split(".").at(-1)?.toLowerCase();
  return item.entrypoints.find(
    (entry) =>
      entry.type === input.entrypoint &&
      (!ext || entry.extensions.includes(ext)) &&
      (!input.cachedEditor ||
        (input.cachedEditor.releaseId === item.activeReleaseId &&
          input.cachedEditor.uri === entry.resourceUri)),
  );
}

// Raw command input, including restored tabs and JSON from a guest, cannot
// certify an installation. The gateway supplies this after a catalog lookup.
// This property never goes over the wire.
const checked = Symbol("checked built-in command");
export function checkedIPadInput(
  name: string,
  input: { pluginId: string; releaseId?: string },
  item: Item,
) {
  if (
    !iPadBuiltin(item) ||
    input.pluginId !== item.id ||
    (input.releaseId !== undefined && input.releaseId !== item.activeReleaseId)
  )
    throw Error("The built-in app is unavailable.");
  return Object.freeze(
    Object.defineProperty({ ...input }, checked, { value: name }),
  );
}

const viewCommands = new Set([
  "plugin.localFileScope",
  "plugin.confirmLocalReferences",
  "plugin.verifyView",
  "plugin.mediaUrl",
  "plugin.selectFile",
  "plugin.resolveDocumentLink",
  "plugin.resolveRemoteFileEmbed",
  "plugin.resolveRemoteDocumentEmbed",
  "plugin.resolveLinks",
  "plugin.viewStatus",
  "plugin.setEditing",
  "plugin.finishWrite",
  "plugin.closeView",
  "plugin.comments.list",
  "plugin.comments.create",
  "plugin.runLocalDocumentQuery",
  "plugin.runLocalDocumentMetric",
  "plugin.listLocalDocumentDropdownOptions",
  "local.customFile.listByExtension",
  "local.plugin.read",
  "local.plugin.write",
  "local.plugin.readDraft",
  "local.plugin.keepDraft",
  "local.plugin.discardDraft",
  "local.plugin.writeBatch",
  "local.plugin.prepareAssets",
  "local.plugin.cancelAssets",
  "local.plugin.sourceStatus",
  "local.plugin.resolveDocumentLink",
  "local.plugin.resolveDocumentReference",
  "local.plugin.mediaUrl",
  "local.plugin.closeView",
  "local.plugin.noteDocumentEdit",
  "local.plugin.runDocumentQuery",
  "local.plugin.runDocumentMetric",
  "local.plugin.listDocumentDropdownOptions",
]);

const hostReads = new Set([
  "customFile.list",
  "member.list",
  "plugin.list",
  "projects.files.listTree",
  "docQuery.run",
  "docQuery.runMetric",
  "docQuery.listDropdownOptions",
]);

/** The caller selects the platform. Unknown plugin operations fail closed. */
export function allowIPadCommand(name: string, input: unknown): boolean {
  if (!/^(?:local\.)?(?:plugin|pluginToolResult|customFile)\./.test(name))
    return true;
  switch (name) {
    case "plugin.list":
    case "plugin.resolveAttachment":
    case "plugin.resolveProjectFile":
      return true;
    case "plugin.get":
    case "plugin.setDefaultForExtension":
    case "plugin.installationIcon":
    case "plugin.fileTypeIcon":
    case "plugin.open":
    case "local.plugin.openServerHead":
      return record(input) && checked in input && input[checked] === name;
  }
  if (!record(input) || typeof input.viewId !== "string" || !input.viewId)
    return false;
  if (name === "plugin.hostCommand")
    return typeof input.name === "string" && hostReads.has(input.name);
  if (name === "plugin.readResource")
    return (
      typeof input.uri === "string" &&
      /^(?:ws-file|attachment|ws-inline-data):\/\//.test(input.uri)
    );
  return viewCommands.has(name);
}
