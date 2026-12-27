import { z } from "zod";
import { serverPluginCapability } from "./account.ts";
import { defineCommand } from "./command.ts";
import { conversationCommands, selectedFileMention } from "./conversations.ts";
import { fileAnchor, pluginDataAnchor, textAnchor } from "./file-comments.ts";
import {
  gitCommitSha as pluginCommitSha,
  gitRefOrigin as pluginRefOrigin,
} from "./git-ref.ts";
import { githubAuthor } from "./github-author.ts";
import { companionGrant, sidecarFor } from "./plugin-companions.ts";
import { pathsWithFolders, relativeFilePath } from "./projects.ts";

export { pluginCommitSha, pluginRefOrigin };

const id = z.string().min(1).max(180);
export const pluginName = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/);
export const pluginEntry = z.enum(["global", "thread", "file", "preview"]);
export const pluginFileType = z.object({
  extension: z.string().regex(/^[a-z0-9]{1,20}$/),
  kind: z.enum(["file", "folder"]),
  name: z.string().min(1),
  icon: z.string().nullable().default(null),
  sidecarFor: sidecarFor.optional(),
  template: relativeFilePath.nullable().default(null),
  preferred: z.boolean().optional(),
  required: z.array(relativeFilePath).default([]),
});
/** Match the observed project tree before applying a workspace default. */
export function matchingProjectFileTypes<
  T extends Pick<
    z.output<typeof pluginFileType>,
    "kind" | "extension" | "required"
  >,
>(
  types: readonly T[],
  path: string,
  kind: T["kind"],
  paths: readonly string[],
): T[] {
  const entries = pathsWithFolders(paths);
  if (!entries.has(path) || paths.includes(path) !== (kind === "file"))
    return [];
  return types.filter(
    (type) =>
      type.kind === kind &&
      path.toLowerCase().endsWith(`.${type.extension}`) &&
      (kind === "file" ||
        type.required.every((child) => entries.has(`${path}/${child}`))),
  );
}

export const pluginCsp = z.object({
  connectDomains: z.array(z.string()),
  resourceDomains: z.array(z.string()),
  frameDomains: z.array(z.string()),
});
const object = z.record(z.string(), z.unknown());
export const pluginEntrypoint = z.object({
  type: pluginEntry,
  header: z.boolean().optional(),
  toolName: id.nullable(),
  screen: z.object({ path: relativeFilePath, csp: pluginCsp }).optional(),
  resourceUri: z.string().startsWith("ui://"),
  extensions: z.array(z.string()).default([]),
});
export function observedGlobalStatus(
  entries: readonly { type: z.output<typeof pluginEntry> }[],
): "present" | "absent" {
  return entries.some((entry) => entry.type === "global")
    ? "present"
    : "absent";
}
const globalStatus = z.enum(["unverified", "present", "absent"]);
const displayOptions = z
  .array(
    z.strictObject({
      key: z
        .string()
        .regex(/^[a-z][a-zA-Z0-9]{0,47}$/)
        .refine((k) => k !== "constructor" && k !== "prototype"),
      label: z.string().trim().min(1).max(80),
      description: z.string().trim().min(1).max(240),
      default: z.boolean(),
    }),
  )
  .max(24)
  .refine(
    (options) => new Set(options.map((o) => o.key)).size === options.length,
    "Duplicate display option.",
  )
  .optional();
export const pluginMetadata = z.object({
  displayOptions,
  name: pluginName,
  displayName: z.string(),
  description: z.string(),
  version: z.string(),
  requiresOAuth: z.boolean().optional(),
  icon: z.string().nullable(),
  fileTypes: z.array(pluginFileType),
  menu: z.array(
    z.object({
      title: z.string(),
      path: z.string(),
      icon: z.string().nullable(),
    }),
  ),
  entrypoints: z.array(pluginEntrypoint),
  globalStatus: globalStatus.optional(),
  runOn: z.enum(["server", "device"]).nullable(),
  envKeys: z.array(z.string()),
  skillCount: z.number().int(),
  csp: pluginCsp,
});
export const pluginItem = pluginMetadata.extend({
  id,
  activeReleaseId: id,
  latestReleaseId: id,
  status: z.enum(["enabled", "disabled", "error"]),
  addedBy: id.nullable(),
  source: z.enum(["included", "project", "package", "remote"]),
  canManage: z.boolean(),
  builtIn: z.boolean().default(false),
  updateAvailable: z.boolean(),
});
export const pluginSource = z.object({
  projectId: id,
  path: z.union([z.literal(""), relativeFilePath]),
  commitSha: pluginCommitSha.optional(),
});
const directoryHash = z.string().regex(/^[0-9a-f]{64}$/);
const directoryVersion = z
  .string()
  .regex(/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/)
  .max(32);
export const directoryPlugin = z.strictObject({
  name: pluginName,
  displayName: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(300),
  category: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[ -~]+$/),
  version: directoryVersion,
  icon: z
    .string()
    .max(32768)
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/)
    .optional(),
  extensions: z.array(pluginFileType.shape.extension).max(160),
  editable: z.array(pluginFileType.shape.extension).max(160).optional(),
  conditional: z.array(pluginFileType.shape.extension).max(160).optional(),
  size: z
    .number()
    .int()
    .positive()
    .max(100 * 1024 * 1024),
  sha256: directoryHash,
});
export type DirectoryPlugin = z.output<typeof directoryPlugin>;
export const pluginDirectory = z
  .strictObject({
    schemaVersion: z.literal(1),
    release: directoryVersion,
    plugins: z
      .array(
        directoryPlugin.refine((row) => {
          const writers = [...(row.editable ?? []), ...(row.conditional ?? [])];
          return (
            new Set(writers).size === writers.length &&
            writers.every((ext) => row.extensions.includes(ext)) &&
            new Set(row.extensions).size === row.extensions.length
          );
        }),
      )
      .max(200),
  })
  .refine(
    ({ plugins }) =>
      new Set(plugins.map((row) => row.name)).size === plugins.length,
  );
const directorySource = z.strictObject({
  source: z.literal("directory"),
  name: pluginName,
  packageHash: directoryHash,
});
const packageUpload = z.strictObject({
  source: z.literal("package"),
  uploadId: z.uuid(),
  packageHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export const remoteMcpUrl = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return !url.username && !url.password && !url.hash;
  }, "Use an HTTPS service URL without credentials or a fragment.");
const remoteSource = z.strictObject({
  source: z.literal("remote"),
  url: remoteMcpUrl,
  name: pluginName.optional(),
  displayName: z.string().trim().min(1).max(180).optional(),
});
const connectionTarget = z.union([
  z.strictObject({ url: remoteMcpUrl }),
  z.strictObject({ pluginId: id }),
]);
const remoteConnection = z.object({
  connected: z.boolean(),
  accountLabel: z.string().nullable(),
});
const installOptions = {
  runOn: z.enum(["server", "device"]).optional(),
  env: z.record(z.string(), z.string()).default({}),
};
const positive = z.number().int().positive();
const filePosition = {
  lines: z
    .object({ start: positive, end: positive })
    .refine((r) => r.start <= r.end)
    .optional(),
  heading: z.string().min(1).optional(),
  block: z.string().min(1).optional(),
  page: positive.optional(),
};
const previewSize = z
  .object({ width: positive.optional(), height: positive.optional() })
  .refine((s) => s.width !== undefined || s.height !== undefined);
const embedMarkdown = z.string().min(1).max(8192);
const remoteFolderEmbed = z.strictObject({
  markdown: embedMarkdown,
  revision: pluginCommitSha,
  releaseId: z.uuid(),
});
const remoteFileEmbed = remoteFolderEmbed.extend({
  kind: pluginFileType.shape.kind,
});
export const pluginOpenInput = z
  .object({
    // Transport only. Never part of a signed grant or an entrypoint argument.
    cachedEditor: z
      .strictObject({
        releaseId: id,
        uri: z.string().startsWith("ui://").max(8192),
        sha256: z.hash("sha256"),
      })
      .optional(),
    pluginId: id,
    entrypoint: pluginEntry,
    path: z.string().max(2048).default("/"),
    // 07 PB-08: window.openai.requestModal opens a UI template of the same
    // plugin with the opener's entrypoint and connected target.
    modal: z
      .strictObject({
        template: z.string().min(1).max(2048).optional(),
        params: object
          .default({})
          .refine((params) => JSON.stringify(params).length <= 16384),
      })
      .optional(),
    fileSource: z.enum(["remote", "local"]).optional(),
    threadId: id.optional(),
    attachmentId: z.uuid().optional(),
    parentViewId: z.string().min(1).max(65536).optional(),
    referenceId: z.hash("sha256").optional(),
    remoteFolderEmbed: remoteFolderEmbed.optional(),
    remoteFileEmbed: remoteFileEmbed.optional(),
    projectId: id.optional(),
    filePath: relativeFilePath.optional(),
    // The host disambiguates local registrations that share an extension.
    fileKind: pluginFileType.shape.kind.optional(),
    ...filePosition,
    size: previewSize.optional(),
    ref: pluginCommitSha.optional(),
    refOrigin: pluginRefOrigin.optional(),
  })
  .strict();
export const pluginOpenResult = z.object({
  displayOptions,
  editor: z
    .object({ sha256: z.hash("sha256"), reused: z.boolean() })
    .optional(),
  viewId: z.string().min(1).max(65536),
  pluginId: id,
  releaseId: id,
  entrypoint: pluginEntry,
  header: z.boolean().optional(),
  toolName: id.nullable(),
  input: object,
  result: object.nullable(),
  resource: z.object({
    uri: z.string(),
    mimeType: z.string(),
    text: z.string(),
    deferred: z.array(z.string()).optional(),
  }),
  csp: pluginCsp,
  hostContext: z.object({
    writable: z.boolean().optional(),
    canComment: z.boolean().optional(),
    attachment: z.boolean().optional(),
    size: previewSize.optional(),
    workspace: z.object({ id, name: z.string() }),
    member: z.object({ id, name: z.string() }),
    path: z.string(),
    threadId: id.optional(),
    file: z
      .object({
        name: z.string(),
        resourceUri: z.string(),
        writable: z.boolean(),
        ...filePosition,
        canComment: z.boolean().default(false),
        attachment: z.literal(false).default(false),
        ref: pluginCommitSha.optional(),
        refOrigin: pluginRefOrigin.optional(),
        projectId: id,
        path: relativeFilePath,
        kind: pluginFileType.shape.kind.optional(),
      })
      .or(
        z.object({
          name: z.string(),
          resourceUri: z.string(),
          writable: z.literal(false),
          canComment: z.literal(false).default(false),
          attachment: z.literal(true).default(true),
          ...filePosition,
          attachmentId: z.uuid(),
        }),
      )
      .optional(),
  }),
});
const view = z.object({ viewId: z.string().min(1).max(65536) });
export const pluginToolInput = view
  .extend({ name: id, arguments: object.default({}) })
  .strict();
export const pluginResourceInput = view
  .extend({ uri: z.string().min(1).max(4096) })
  .strict();
export const pluginHostCommand = z
  .object({ name: id, input: object.default({}) })
  .strict();
export const pluginFileRevision = z.object({
  etag: z.string().min(1),
  revision: z.number().int().nonnegative(),
});
const fileLocation = z.strictObject({
  type: z.literal("file"),
  projectId: id,
  path: relativeFilePath,
  source: z.enum(["local", "remote"]),
  ref: pluginCommitSha.optional(),
  refOrigin: pluginRefOrigin.optional(),
});
const openTarget = z.union([
  z.string(),
  z.object({ threadId: id }),
  fileLocation,
]);
const element = z.enum([
  "chip",
  "link",
  "image",
  "button",
  "threadRow",
  "fileRow",
  "commentHighlight",
]);
const point = { x: z.number(), y: z.number() };
const gesture = z.enum([
  "click",
  "longPress",
  "modifierClick",
  "middleClick",
  "keyboard",
]);
const empty = z.strictObject({});
const picker = z.strictObject({ pickerId: id });
const rectangle = z.strictObject({
  ...point,
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
const linkResult = z.discriminatedUnion("found", [
  z.strictObject({
    found: z.literal(false),
    conversation: z.literal(true).optional(),
  }),
  z.strictObject({
    found: z.literal(true),
    kind: z.enum(["file", "thread", "member", "app", "link"]),
    name: z.string().min(1),
    icon: z.string().min(1),
  }),
]);
export const pluginCommentAnchor = z.union([
  z.strictObject({ text: textAnchor }),
  pluginDataAnchor,
]);
const selection = z.strictObject({
  anchor: pluginCommentAnchor,
  quote: z.string().min(1),
});
const commentInput = z.object({
  body: z.string().min(1),
  anchor: fileAnchor.optional(),
  isPrivate: z.boolean().default(false),
});
const comment = z.object({
  id,
  authorId: id.nullable(),
  authorName: z.string().nullish(),
  githubAuthor: githubAuthor.nullish(),
  createdAt: z.string(),
  firstLine: z.string(),
  body: z.string(),
  replyCount: z.number().int(),
  isPrivate: z.boolean(),
  anchor: fileAnchor.nullable(),
  viaPlugin: z.string().nullable(),
});
const frameComment = comment.extend({ anchor: pluginCommentAnchor.nullable() });
const assetId = z.uuid();
const assetOperations = z
  .array(assetId)
  .min(1)
  .refine(
    (ids) => new Set(ids).size === ids.length,
    "Duplicate asset operation.",
  );
const hash256 = z.string().regex(/^[0-9a-f]{64}$/);
const baseEtag = z.string().min(1).max(512);
const pendingFile = z.strictObject({
  revision: pluginFileRevision.shape.revision,
  ifMatch: baseEtag.nullable(),
  contentHash: hash256,
});
const pendingChild = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("write"),
    path: relativeFilePath,
    ifMatch: baseEtag.nullable(),
    contentHash: hash256,
  }),
  z.strictObject({
    action: z.literal("delete"),
    path: relativeFilePath,
    ifMatch: baseEtag,
  }),
]);
export const pluginPendingSave = z.union([
  pendingFile,
  z
    .array(pendingChild)
    .min(1)
    .refine(
      (items) => new Set(items.map((i) => i.path)).size === items.length,
      "Duplicate write path.",
    ),
]);
const editing = z.strictObject({
  dirty: z.boolean(),
  revision: pluginFileRevision.shape.revision.optional(),
  digest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  pending: pluginPendingSave.optional(),
});
const assetBase = {
  revision: z.int().min(0).max(2147483647),
  ifMatch: z.string().min(1).max(512),
  sourceKey: hash256,
};
export const pluginAssetCheck = z.discriminatedUnion("phase", [
  z.strictObject({
    ...assetBase,
    phase: z.literal("prepare"),
    operationId: assetId,
    contentHash: hash256,
  }),
  z.strictObject({
    ...assetBase,
    phase: z.literal("commit"),
    operationIds: assetOperations,
    documentHash: hash256,
  }),
  z.strictObject({ phase: z.literal("cancel"), operationId: assetId }),
]);
const assetPath = relativeFilePath.refine(
  (path) => path.startsWith("assets/"),
  "Expected a document asset path.",
);
const editRevision = pluginFileRevision.shape.revision;
const referenceFolder = z.strictObject({
  pluginId: z.uuid(),
  releaseId: z.uuid(),
});
const confirmedFolder = referenceFolder.extend({
  required: z.array(relativeFilePath),
});
export const pluginLocalReferenceCheck = z.strictObject({
  parentViewId: view.shape.viewId,
  documentUri: z.string(),
  targetUri: z.string(),
  folder: confirmedFolder.optional(),
  referenceId: hash256,
  sourceKey: hash256,
  etag: z.string(),
  revision: editRevision,
  generation: z.int().positive(),
});
const assetSelection = z.strictObject({
  selectionEpoch: z.int().positive(),
  revision: editRevision,
});
const write = z
  .object({
    uri: z.string().startsWith("ws-file://"),
    ifMatch: z.string().nullable().optional(),
    revision: pluginFileRevision.shape.revision.optional(),
    text: z.string().optional(),
    blob: z.string().optional(),
    assetOperationIds: assetOperations.optional(),
  })
  .refine(
    (v) =>
      !v.assetOperationIds ||
      (v.text !== undefined &&
        !!v.ifMatch &&
        v.revision !== undefined &&
        v.revision > 0),
    "An asset write requires text, the original etag and its next revision.",
  )
  .refine(
    (v) => (v.text === undefined) !== (v.blob === undefined),
    "Supply text or blob.",
  );
export const pluginFileItem = z.object({
  name: z.string(),
  projectIdentifier: z.string(),
  changeKind: z.enum(["added", "modified", "deleted", "renamed"]).optional(),
  projectId: id,
  projectName: z.string(),
  kind: pluginFileType.shape.kind,
  modifiedAt: z.iso.datetime(),
  location: fileLocation,
  path: relativeFilePath,
  resourceUri: z.string().startsWith("ws-file://"),
  source: z.enum(["local", "remote"]),
});
// A SQLite value crosses JSON as itself, except a blob (07 CF-23).
export const pluginSqliteValue = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.strictObject({ type: z.literal("blob"), base64: z.base64() }),
]);
// 07 CF-23: one file inside the custom file linked to the frame, the SQL and
// its parameters. A list binds `?` in order, a record binds named parameters.
export const pluginSqliteRequest = z.strictObject({
  uri: z.string().startsWith("ws-file://").max(32768),
  sql: z.string().min(1).max(1_000_000),
  params: z
    .union([
      z.array(pluginSqliteValue).max(32766),
      z.record(z.string().min(1).max(256), pluginSqliteValue),
    ])
    .optional(),
});
export const pluginSqliteQueryResult = z.strictObject({
  columns: z.array(z.string()),
  rows: z.array(z.array(pluginSqliteValue)),
});
export const pluginSqliteExecResult = z.strictObject({
  changes: z.number().int().nonnegative(),
});
// The host binds the request to its live view (07 local.customFile.sqlite*).
// A device view's ID is the signed view token, longer than a record ID.
export const localCustomFileSqlite = pluginSqliteRequest.extend({
  viewId: view.shape.viewId,
});
export const pluginBridge = {
  "work-system/editing": editing,
  "work-system/command": pluginHostCommand,
  "work-system/open": z.object({
    target: openTarget,
    element,
    gesture,
  }),
  "work-system/contextMenu": z.object({
    target: openTarget,
    element,
    ...point,
  }),
  // The opener chooses a fresh ID before awaiting the selection. The host
  // binds it to this frame and its actual input for the lifetime of the menu.
  "work-system/picker.open": picker.extend({
    kind: z.enum(["member", "file", "app"]),
    query: z.string(),
    rect: rectangle,
  }),
  "work-system/picker.update": picker.extend({ query: z.string() }),
  "work-system/picker.key": picker.extend({
    key: z.enum([
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Enter",
      "Tab",
      "Escape",
      "Backspace",
    ]),
  }),
  "work-system/picker.close": picker,
  "work-system/links.resolve": z.strictObject({
    targets: z.array(z.string()).max(200),
  }),
  "work-system/embed.create": z.strictObject({ markdown: z.string().min(1) }),
  "work-system/notifications/embed-size-changed": z.strictObject({
    id,
    height: z.number().nonnegative(),
  }),
  "work-system/assets.selection": assetSelection,
  "work-system/assets.dropStart": assetSelection.extend({
    operationId: assetId,
    ...point,
  }),
  "work-system/notifications/assets-paste-ready": z.strictObject({
    inputId: assetId,
    operationId: assetId,
    revision: editRevision,
  }),
  "work-system/assets.paste": z.strictObject({
    operationId: assetId,
    revision: editRevision,
    data: z.string().min(1),
    mimeType: z.string().min(1),
  }),
  "work-system/assets.cancel": z.strictObject({ operationId: assetId }),
  "work-system/notifications/assets-dropped": z.union([
    z.strictObject({
      operationId: assetId,
      revision: editRevision,
      ...point,
      paths: z.array(assetPath).min(1),
    }),
    z.strictObject({
      operationId: assetId,
      error: z.strictObject({ code: z.string().min(1), message: z.string() }),
    }),
  ]),
  "work-system/notifications/page-changed": z.strictObject({ page: positive }),
  "work-system/notifications/scrolling": z
    .object({ scrolling: z.boolean() })
    .strict(),
  "work-system/notifications/query-invalidated": z.object({}).strict(),
  "work-system/resolveConflict": z.discriminatedUnion("choice", [
    z.object({
      choice: z.literal("overwrite"),
      etag: pluginFileRevision.shape.etag,
    }),
    z.object({
      choice: z.enum(["keepEditing", "recreate", "reload", "discard"]),
    }),
  ]),

  "openai/resources/write": write,
  "work-system/resources/delete": z.object({
    uri: z.string().startsWith("ws-file://"),
    ifMatch: z.string().min(1),
  }),
  "work-system/resources/writeBatch": z.object({
    operations: z
      .array(
        z.union([
          write.safeExtend({ type: z.literal("write") }),
          z.object({
            type: z.literal("delete"),
            uri: z.string().startsWith("ws-file://"),
            ifMatch: z.string().min(1),
          }),
        ]),
      )
      .min(1),
  }),
  "work-system/sqlite.query": pluginSqliteRequest,
  "work-system/sqlite.exec": pluginSqliteRequest,
  "work-system/comments.list": empty,
  "work-system/comments.create": commentInput.extend({
    // Older packages send the persisted text shape. Normalize it at ingress.
    anchor: pluginCommentAnchor
      .or(textAnchor.transform((text) => ({ text })))
      .optional(),
  }),
  "work-system/comments.open": z.strictObject({
    threadIds: z.array(id).min(1),
    gesture,
    ...point,
  }),
  "work-system/comments.setOutdated": z.strictObject({
    threadIds: z.array(id),
  }),
  "work-system/comments.compose": selection,
  "work-system/comments.selection": empty,
  "work-system/notifications/comments-changed": empty,
  "work-system/notifications/anchor-selected": z.strictObject({
    threadId: id,
    anchor: pluginCommentAnchor,
  }),
};
export const pluginBridgeResults = {
  "work-system/assets.selection": empty,
  "work-system/assets.dropStart": z.strictObject({ accepted: z.boolean() }),
  "work-system/assets.paste": z.strictObject({
    operationId: assetId,
    path: assetPath,
  }),
  "work-system/assets.cancel": empty,
  "work-system/resolveConflict": z.strictObject({ saved: z.boolean() }),
  "work-system/sqlite.query": pluginSqliteQueryResult,
  "work-system/sqlite.exec": pluginSqliteExecResult,
  "work-system/picker.open": z.strictObject({
    markdown: z.string().min(1).nullable(),
  }),
  "work-system/picker.update": empty,
  "work-system/picker.key": empty,
  "work-system/picker.close": empty,
  "work-system/links.resolve": z.strictObject({
    items: z.array(linkResult).max(200),
  }),
  "work-system/embed.create": z.strictObject({ id, url: z.string().min(1) }),
  "work-system/comments.list": z.strictObject({
    comments: z.array(frameComment),
  }),
  "work-system/comments.create": frameComment,
  "work-system/comments.open": empty,
  "work-system/comments.setOutdated": empty,
  "work-system/comments.compose": empty,
  "work-system/comments.selection": z.strictObject({
    selection: selection.nullable(),
  }),
};
export const pluginDevView = pluginOpenInput
  .omit({ cachedEditor: true })
  .extend({
    deviceId: id,
    releaseId: id,
    fileTypes: z.array(pluginFileType).max(128).default([]),
  })
  .strict();
const installed = z.object({ pluginId: id });
const release = installed.extend({ releaseId: id });
const ok = z.object({ ok: z.literal(true) });
export const catalogDevice = z.strictObject({
  deviceId: z.hash("sha256"),
  deviceKey: z.hash("sha256"),
});
const deviceRuntimeInput = catalogDevice.extend({ pluginId: z.uuid() });
export const devicePluginTool = z.object({
  name: id,
  description: z.string().optional(),
  inputSchema: object,
  _meta: object.optional(),
  annotations: object.optional(),
});
export const toolCatalogProof = catalogDevice.extend({
  toolCatalogId: z.uuid(),
});
// MCP tool annotations a plugin declares. The model sees them with the tool
// (v0.1 04, rule 9-16) and the approval card shows destructiveHint (15-2).
// A malformed hint is dropped by itself so the well-formed ones still reach
// the Agent.
const annotationTypes: Record<string, string> = {
  title: "string",
  readOnlyHint: "boolean",
  destructiveHint: "boolean",
  idempotentHint: "boolean",
  openWorldHint: "boolean",
};
export const pluginToolAnnotations = z.preprocess(
  (value) =>
    value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value).filter(
            ([key, hint]) => annotationTypes[key] === typeof hint,
          ),
        )
      : value,
  z.object({
    title: z.string().optional(),
    readOnlyHint: z.boolean().optional(),
    destructiveHint: z.boolean().optional(),
    idempotentHint: z.boolean().optional(),
    openWorldHint: z.boolean().optional(),
  }),
);
export const offeredTool = z.strictObject({
  pluginId: z.uuid(),
  pluginName,
  releaseId: z.uuid(),
  toolName: id,
  resource: z.string().nullable(),
  runOn: z.enum(["device", "server"]),
  description: z.string().optional(),
  inputSchema: object,
  annotations: pluginToolAnnotations.optional(),
});
export const pluginRun = z
  .object({
    id: z.uuid(),
    threadId: id,
    parentThreadId: id.optional(),
    answerId: z.uuid(),
    catalog: toolCatalogProof.optional(),
    tools: z.array(
      z
        .object({ pluginId: z.uuid(), releaseId: z.uuid(), toolName: id })
        .strict(),
    ),
  })
  .strict();
const widgetResult = z.object({
  content: z.array(z.unknown()),
  structuredContent: object.optional(),
  _meta: object.optional(),
  isError: z.boolean().optional(),
});
export const widgetLookup = z
  .object({ plugin: z.string(), resource: z.string(), result: z.string() })
  .strict();
export const runToolArgs = z.strictObject({
  pluginId: z.uuid(),
  toolName: id,
  input: z.record(z.string(), z.json()),
});
/** A value a member enters in a plugin tool's input form (07 PB-09). */
export const pluginInputValue = z.union([
  z.string().max(100_000),
  z.number(),
  z.boolean(),
  z.array(z.string().max(100_000)).max(128),
]);
/** A plugin tool's request for the member's input while it runs (07 PB-09). */
export const pluginInputRequest = z.object({
  requestId: z.uuid(),
  pluginId: z.uuid(),
  displayName: z.string(),
  message: z.string(),
  requestedSchema: z.record(z.string(), z.json()),
  expiresAt: z.string(),
});
export const pluginInputAnswer = z.strictObject({
  requestId: z.uuid(),
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.record(z.string(), pluginInputValue).optional(),
});
// Bound the optional first File response independently of the download limit.
export const inlineAttachmentBytes = 16 * 1024;
const attachmentOpening = z.object({
  file: conversationCommands.attachment.output,
  text: z.string().max(inlineAttachmentBytes),
});
export type AttachmentOpening = z.output<typeof attachmentOpening>;

const resolvedFileViewer = z.object({
  viewer: z
    .object({
      pluginId: z.uuid(),
      releaseId: z.uuid(),
      preview: z.object({ header: z.boolean() }).nullable(),
    })
    .nullable(),
});

const remoteEmbedRequest = view.extend({ markdown: embedMarkdown }).strict();
const remoteEmbedTarget = resolvedFileViewer.extend({
  viewer: resolvedFileViewer.shape.viewer.unwrap(),
  projectId: id,
  filePath: relativeFilePath,
  resourceUri: z.string(),
});

const installedIconRef = z.strictObject({
  pluginId: z.uuid(),
  releaseId: z.uuid(),
  expectedMemberId: id.optional(),
});

const mentionSourceChannel = z.strictObject({
  channelId: id,
  pluginId: z.uuid(),
  releaseId: z.uuid(),
});
const mentionSourceView = z.strictObject({
  viewId: id,
  pluginId: z.uuid(),
  releaseId: z.uuid(),
});
const mentionSource = z.union([mentionSourceChannel, mentionSourceView]);
export const pluginMentionItem = z.object({
  type: z.literal("resource_link"),
  name: z.string().min(1),
  uri: z.string().startsWith("plugin://"),
});
const fileListByExtension = z.object({
  extension: pluginFileType.shape.extension,
  kind: pluginFileType.shape.kind.optional(),
});
// Only a Global view can ask for the union of its own regular file types.
// The standalone, Agent-readable command still requires one extension.
const declaredFiles = z.strictObject({
  kind: z.literal("file"),
  extensions: z.literal("declared"),
});
export const pluginGlobalFileListInput = z.union([
  fileListByExtension,
  declaredFiles,
]);
// Additional constraints on regular project files outside a folder document.
// The bound folder and its members keep their original resource contract.
const folderUri = z.string().startsWith("ws-file://").max(32768);
const folderAsset = z.object({
  uri: folderUri,
  path: relativeFilePath,
  projectId: id,
  repository: z.string().min(1),
  required: z.array(relativeFilePath).min(1),
  extensions: z.array(pluginFileType.shape.extension).min(1),
});
export function folderAssetPath(path: string, folders: readonly string[]) {
  if (!relativeFilePath.safeParse(path).success) return false;
  const parts = path.normalize("NFKC").toLowerCase().split("/");
  return parts.every(
    (part, index) =>
      !!part &&
      !part.startsWith(".") &&
      !part.endsWith(".") &&
      part.trim() === part &&
      !/[:\\\p{Cf}\p{Cc}\p{Cs}]/u.test(part) &&
      part !== "node_modules" &&
      !/\.(?:app|bundle|plugin|kext|framework|xpc|workflow|action|appex)$/.test(
        part,
      ) &&
      (index === parts.length - 1 ||
        !folders.includes(listedFileExtension(part))),
  );
}

function localListInput<T extends Record<string, z.ZodType>>(fields: T) {
  const scope = { ...view.shape, folderUri: folderUri.optional(), ...fields };
  return z.union([
    fileListByExtension.extend(scope).strict(),
    declaredFiles.extend(scope),
  ]);
}
export const pluginLocalFileListInput = localListInput({
  expectedMemberId: id,
});

export function listedFileExtension(path: string) {
  const dot = path.lastIndexOf(".");
  return dot > path.lastIndexOf("/") ? path.slice(dot + 1).toLowerCase() : "";
}

export const pluginCommands = {
  getMentionSource: defineCommand({
    name: "plugin.getMentionSource",
    description:
      "Find the active installation's declared read-only composer search",
    input: mentionSource,
    output: z.object({ searchTool: z.string().nullable() }),
  }),
  searchMentions: defineCommand({
    name: "plugin.searchMentions",
    description: "Search the selected app for links from a writable channel",
    input: z.union([
      mentionSourceChannel.extend({ query: z.string().max(4096) }),
      mentionSourceView.extend({ query: z.string().max(4096) }),
    ]),
    output: z.object({ items: z.array(pluginMentionItem) }),
  }),
  callRunTool: defineCommand({
    name: "plugin.callRunTool",
    description: "Call an installed server tool offered to this run",
    input: runToolArgs.extend({ callId: id }),
    output: widgetResult.passthrough(),
  }),
  toolCatalog: defineCommand({
    name: "plugin.getToolCatalog",
    description: "Get the installed model tools offered to this device",
    // Devices that set annotations receive each tool's annotations. Older
    // devices parse tools strictly, so they get the same catalog as before.
    input: catalogDevice.extend({ annotations: z.literal(true).optional() }),
    output: z.strictObject({
      toolCatalogId: z.uuid(),
      tools: z.array(offeredTool),
    }),
  }),
  createResult: defineCommand({
    name: "pluginToolResult.create",
    description: "Record a tool result for the delegated run",
    input: z
      .object({
        id: z.uuid(),
        pluginId: z.uuid(),
        toolName: id,
        input: object,
        result: widgetResult,
      })
      .strict(),
    output: z.object({ id: z.uuid() }),
  }),
  getResult: defineCommand({
    name: "pluginToolResult.get",
    description: "Read a widget result visible at its original post",
    input: widgetLookup.extend({
      parentViewId: z.string().max(65536).optional(),
    }),
    output: z.object({ id: z.uuid(), input: object, result: widgetResult }),
    agentReadable: true,
  }),
  resolveLinks: defineCommand({
    name: "plugin.resolveLinks",
    description: "Resolve workspace references for a live plugin view",
    input: view
      .extend({
        targets: z
          .array(
            z.discriminatedUnion("kind", [
              z.strictObject({
                kind: z.enum(["thread", "member", "app", "attachment"]),
                id,
              }),
              z.strictObject({
                kind: z.literal("file"),
                id: z.string().startsWith("ws-file://").max(65536),
              }),
            ]),
          )
          .max(200),
      })
      .strict(),
    output: pluginBridgeResults["work-system/links.resolve"],
  }),
  reserveThreadPrompt: defineCommand({
    name: "plugin.reserveThreadPrompt",
    description: "Reserve a user prompt from the installed Thread view",
    input: view
      .extend({
        requestId: z.uuid(),
        threadId: id,
        parentThreadId: id.optional(),
        body: z.string().min(1).max(100_000),
      })
      .strict(),
    output: z.object({ requestId: z.uuid(), promptId: z.uuid() }),
  }),
  widget: defineCommand({
    name: "plugin.openWidget",
    description: "Load the current UI and saved result for a widget",
    input: widgetLookup.extend({
      parentViewId: z.string().max(65536).optional(),
    }),
    output: z.object({
      id: z.uuid(),
      pluginId: z.uuid(),
      releaseId: z.uuid(),
      input: object,
      result: widgetResult,
      unboundExpiresAt: z.iso.datetime().optional(),
      resource: z.object({
        uri: z.string(),
        mimeType: z.string(),
        text: z.string(),
      }),
      csp: pluginCsp,
    }),
  }),

  localFileScope: defineCommand({
    name: "plugin.localFileScope",
    description:
      "Check the local projects and file types readable by this Global or File view",
    input: localListInput({ projectIds: z.array(id) }),
    output: z.object({
      workspaceId: id,
      memberId: id,
      documentUri: z.string().optional(),
      folderAsset: folderAsset.optional(),
      types: z.array(
        pluginFileType.pick({ extension: true, kind: true, required: true }),
      ),
      projects: z.array(
        z.object({
          id,
          identifier: z.string(),
          name: z.string(),
          repository: z.string(),
        }),
      ),
    }),
  }),
  confirmLocalReferences: defineCommand({
    name: "plugin.confirmLocalReferences",
    description:
      "Attest to file references observed on the parent document's device",
    input: catalogDevice.extend({
      viewId: view.shape.viewId,
      documentUri: z.string().min(1).max(4096),
      sourceKey: hash256,
      etag: z.string().min(1).max(512),
      revision: editRevision,
      generation: z.int().positive().max(2147483647),
      targets: z
        .array(
          z.strictObject({
            uri: z.string().min(1).max(4096),
            embed: z.boolean(),
            folder: referenceFolder.optional(),
          }),
        )
        .max(200),
    }),
    output: z.object({
      items: z.array(
        z.object({
          referenceId: hash256,
          folder: confirmedFolder.optional(),
          resourceUri: z.string(),
          projectId: id,
          filePath: relativeFilePath,
        }),
      ),
    }),
  }),
  verifyView: defineCommand({
    name: "plugin.verifyView",
    description: "Verify a live project file view for the signed-in local host",
    input: view
      .extend({
        uri: z.string().min(1).max(32768),
        operation: z.enum(["read", "media", "write", "delete"]),
        purpose: z.enum(["saveImage", "companions", "folderAssets"]).optional(),
        documentDevice: catalogDevice.optional(),
        asset: pluginAssetCheck.optional(),
        save: z
          .strictObject({
            writeId: z.uuid(),
            sourceKey: hash256,
            pending: pluginPendingSave,
          })
          .optional(),
      })
      .strict(),
    output: z.object({
      workspaceId: id,
      memberId: id,
      resourceUri: z.string(),
      projectId: id,
      filePath: relativeFilePath,
      ref: pluginCommitSha.nullable(),
      localHeadRepository: z.string().optional(),
      writable: z.boolean(),
      fileSource: z.literal("local"),
      companions: companionGrant.optional(),
      folderAsset: folderAsset.optional(),
      writeRoot: z
        .object({
          uri: z.string().startsWith("ws-file://"),
          kind: z.enum(["file", "folder"]),
        })
        .optional(),
      referenceChecks: z.array(pluginLocalReferenceCheck).optional(),
    }),
  }),
  mediaUrl: defineCommand({
    name: "plugin.mediaUrl",
    description: "Issue a short-lived stream URL for a visible media resource",
    input: view.extend({ uri: z.string().min(1).max(32768) }).strict(),
    output: z.object({
      url: z.url(),
      expiresAt: z.iso.datetime(),
      byteSize: z.int().nonnegative().optional(),
    }),
  }),
  selectFile: defineCommand({
    name: "plugin.selectFile",
    description: "Record a file explicitly chosen in the host file picker",
    input: view
      .extend({
        uri: z.string().max(32768),
        fileSource: z.enum(["local", "remote"]),
      })
      .strict(),
    output: ok.extend({ mimeType: z.string() }),
  }),
  installationIcon: defineCommand({
    name: "plugin.installationIcon",
    description: "Read the declared icon of the active installation release",
    input: installedIconRef,
    output: z
      .object({ mimeType: z.string().startsWith("image/"), data: z.base64() })
      .nullable(),
  }),
  fileTypeIcon: defineCommand({
    name: "plugin.fileTypeIcon",
    description: "Read the declared SVG icon for an installed file type",
    input: installedIconRef.extend({
      kind: pluginFileType.shape.kind,
      extension: pluginFileType.shape.extension,
      viewId: view.shape.viewId.optional(),
    }),
    output: z.object({
      mimeType: z.literal("image/svg+xml"),
      data: z.base64(),
    }),
  }),
  resolveRemoteFolderEmbed: defineCommand({
    name: "plugin.resolveRemoteFolderEmbed",
    description:
      "Resolve an embedded custom folder declared in the current remote document",
    input: remoteEmbedRequest,
    output: remoteEmbedTarget.extend({
      remoteFolderEmbed,
    }),
  }),
  resolveDocumentLink: defineCommand({
    name: "plugin.resolveDocumentLink",
    description:
      "Resolve a declared link in the current remote Markdown document",
    input: remoteEmbedRequest,
    output: z.discriminatedUnion("found", [
      z.strictObject({ found: z.literal(false) }),
      z.strictObject({
        found: z.literal(true),
        uri: z.string(),
        filePath: relativeFilePath,
        name: z.string(),
        kind: z.enum(["file", "folder"]),
      }),
    ]),
  }),
  resolveRemoteFileEmbed: defineCommand({
    name: "plugin.resolveRemoteFileEmbed",
    description:
      "Resolve a file or custom folder embedded in the current remote Markdown document",
    input: remoteEmbedRequest,
    output: remoteEmbedTarget.extend({
      page: positive.optional(),
      remoteFileEmbed,
    }),
  }),
  resolveRemoteDocumentEmbed: defineCommand({
    name: "plugin.resolveRemoteDocumentEmbed",
    description:
      "Resolve a .canvas or .base file embedded in the current remote Markdown document, which the host previews itself",
    input: remoteEmbedRequest,
    output: z.strictObject({
      projectId: id,
      filePath: relativeFilePath,
      resourceUri: z.string(),
    }),
  }),
  resolveProjectFile: defineCommand({
    name: "plugin.resolveProjectFile",
    description:
      "Select the workspace File and Preview viewer for a readable remote project path",
    input: z.strictObject({
      projectId: id,
      filePath: relativeFilePath,
      kind: pluginFileType.shape.kind,
      ref: pluginCommitSha.optional(),
      refOrigin: pluginRefOrigin.optional(),
      parentViewId: pluginOpenInput.shape.parentViewId,
    }),
    output: resolvedFileViewer,
  }),
  resolveAttachment: defineCommand({
    name: "plugin.resolveAttachment",
    description:
      "Resolve the workspace File and Preview viewer for an authorized attachment",
    input: z.strictObject({
      attachmentId: z.uuid(),
      includeSmallText: z.literal(true).optional(),
    }),
    output: resolvedFileViewer.extend({
      opening: attachmentOpening.optional(),
    }),
  }),
  viewStatus: defineCommand({
    name: "plugin.viewStatus",
    description: "Recheck a host view after access or installation changes",
    input: view.strict(),
    output: z.object({
      state: z.enum(["active", "save_only"]),
      writable: z.boolean(),
      canComment: z.boolean(),
      attachment: z.boolean(),
    }),
  }),
  setEditing: defineCommand({
    name: "plugin.setEditing",
    description: "Record unsaved changes for an editable host view",
    input: view
      .extend({ ...editing.shape, sourceKey: hash256.optional() })
      .strict(),
    output: ok,
  }),
  finishWrite: defineCommand({
    name: "plugin.finishWrite",
    description: "Release a received file write",
    input: view.extend({ writeId: z.uuid() }).strict(),
    output: ok,
  }),
  closeView: defineCommand({
    name: "plugin.closeView",
    description: "Close a plugin view and revoke its resource grants",
    input: view.strict(),
    output: z.object({ ok: z.literal(true) }),
  }),
  inputRequests: defineCommand({
    name: "plugin.inputRequests",
    description:
      "List the input a plugin tool asks you for in a view or an Agent's call",
    input: z.union([view.strict(), z.strictObject({ callId: id })]),
    output: z.object({ requests: z.array(pluginInputRequest) }),
  }),
  answerInput: defineCommand({
    name: "plugin.answerInput",
    description: "Answer the input a plugin tool asks you for",
    input: pluginInputAnswer,
    output: ok,
  }),
  list: defineCommand({
    name: "plugin.list",
    description: "List workspace plugins",
    input: z.object({}),
    output: z.object({
      plugins: z.array(pluginItem),
      serverPlugins: serverPluginCapability.optional(),
    }),
    agentReadable: true,
  }),
  get: defineCommand({
    name: "plugin.get",
    description: "Read a workspace plugin",
    input: installed,
    output: pluginItem.extend({
      addedByName: z.string().nullable().optional(),
      addedAt: z.string().optional(),
      projectId: id.nullable().optional(),
      projectName: z.string().nullable().optional(),
      projectPath: z.string().nullable().optional(),
      serverPlugins: serverPluginCapability.optional(),
      fileTypes: z.array(pluginFileType.extend({ isDefault: z.boolean() })),
      prepareError: z
        .object({ code: z.literal("invalid_plugin"), message: z.string() })
        .optional(),
      remoteUrl: remoteMcpUrl.optional(),
      connection: remoteConnection.optional(),
      tools: z.array(object),
      skills: z.array(z.string()),
      releases: z.array(
        z.object({
          id,
          version: z.string(),
          packageHash: z.string(),
          source: z.enum(["project", "package", "remote", "included"]),
          commitSha: z.string(),
          toolCount: z.int().nonnegative().optional(),
          createdByName: z.string().nullable().optional(),
          createdAt: z.string(),
        }),
      ),
    }),
    agentReadable: true,
  }),
  connect: defineCommand({
    name: "plugin.connect",
    description: "Start your MCP authorization",
    input: connectionTarget,
    output: z.object({ authorizationUrl: z.url() }),
  }),
  disconnect: defineCommand({
    name: "plugin.disconnect",
    description: "Cancel or remove your MCP connection",
    input: connectionTarget,
    output: ok,
  }),
  completeConnection: defineCommand({
    name: "plugin.completeConnection",
    description: "Complete your MCP authorization",
    input: z.strictObject({
      state: z.string().min(32).max(512),
      code: z.string().min(1).max(4096).optional(),
      error: z.string().max(256).optional(),
      iss: z.string().max(2048).optional(),
    }),
    output: remoteConnection,
  }),
  browse: defineCommand({
    name: "plugin.browse",
    description: "Browse installable plugins from dalphakr/work-system-plugin",
    input: z.strictObject({}),
    output: pluginDirectory,
  }),
  listCandidates: defineCommand({
    name: "plugin.listCandidates",
    description: "Find plugins on the project default branch",
    input: pluginSource.pick({ projectId: true }),
    output: z.object({ paths: z.array(z.string()) }),
  }),
  inspect: defineCommand({
    name: "plugin.inspect",
    description: "Inspect a project folder or uploaded ZIP before adding it",
    input: z.union([
      pluginSource.strict(),
      packageUpload,
      directorySource,
      remoteSource,
    ]),
    output: pluginMetadata.extend({
      connection: remoteConnection.optional(),
      source: z.enum(["project", "package", "remote", "included"]),
      packageHash: pluginCommitSha,
      projectId: id.nullable(),
      path: z.string(),
      commitSha: z.string(),
    }),
  }),
  add: defineCommand({
    name: "plugin.add",
    description: "Install an immutable plugin release",
    input: z.union([
      pluginSource.extend(installOptions).strict(),
      packageUpload.extend(installOptions),
      directorySource.extend(installOptions),
      remoteSource,
    ]),
    output: pluginItem,
  }),
  updates: defineCommand({
    name: "plugin.checkForUpdates",
    description: "Check a source project or uploaded ZIP for a plugin update",
    input: installed.extend({ uploadId: z.uuid().optional() }).strict(),
    output: z.object({ releaseId: id, changed: z.boolean() }),
  }),
  activate: defineCommand({
    name: "plugin.setActiveRelease",
    description: "Activate or restore a release",
    input: release,
    output: release,
  }),
  enabled: defineCommand({
    name: "plugin.setEnabled",
    description: "Enable or disable a plugin",
    input: installed.extend({ enabled: z.boolean() }),
    output: pluginItem,
  }),
  setRunOn: defineCommand({
    name: "plugin.setRunOn",
    description: "Change where a plugin runs",
    input: installed.extend({
      runOn: z.enum(["server", "device"]),
      env: z.record(z.string(), z.string()).optional(),
    }),
    output: pluginItem,
  }),
  restart: defineCommand({
    name: "plugin.restart",
    description: "Restart an isolated plugin process",
    input: installed,
    output: ok,
  }),
  secrets: defineCommand({
    name: "plugin.setSecrets",
    description: "Replace the plugin environment secrets",
    input: installed.extend({ env: z.record(z.string(), z.string()) }),
    output: ok,
  }),
  remove: defineCommand({
    name: "plugin.remove",
    description: "Remove a workspace plugin",
    input: installed,
    output: ok,
  }),
  defaultExtension: defineCommand({
    name: "plugin.setDefaultForExtension",
    description: "Select the workspace default plugin for a file type",
    input: installed.extend({
      extension: pluginFileType.shape.extension,
      kind: pluginFileType.shape.kind,
    }),
    output: ok,
  }),
  deviceRuntime: defineCommand({
    name: "plugin.getDeviceRuntime",
    description:
      "Get the active package and the current member's runtime settings",
    input: deviceRuntimeInput,
    output: z.object({
      pluginId: z.uuid(),
      releaseId: z.uuid(),
      pluginName: z.string(),
      globalStatus: globalStatus.optional(),
      source: z.string(),
      addedBy: z.string(),
      downloadUrl: z.string(),
      env: z.record(z.string(), z.string()),
      missingEnv: z.array(z.string()),
    }),
  }),
  deviceCatalog: defineCommand({
    name: "plugin.reportDeviceCatalog",
    description:
      "Record the tools observed after permission and validation on this device",
    input: deviceRuntimeInput.extend({
      releaseId: z.uuid(),
      tools: z.array(devicePluginTool).max(10000),
    }),
    output: ok.extend({
      globalStatus: globalStatus.exclude(["unverified"]).optional(),
    }),
  }),
  skills: defineCommand({
    name: "plugin.getSkills",
    description:
      "List the skills of the workspace's enabled plugins for this device's Agent runs",
    input: catalogDevice.extend({
      cachedReleaseIds: z.array(z.uuid()).max(1000),
    }),
    output: z.object({
      plugins: z.array(
        z.object({
          pluginId: z.uuid(),
          releaseId: z.uuid(),
          pluginName: z.string(),
          skills: z.array(
            z.object({
              path: relativeFilePath,
              name: z.string(),
              description: z.string(),
            }),
          ),
          // Omitted for a release the device already has in its cache.
          files: z
            .array(z.object({ path: relativeFilePath, data: z.base64() }))
            .optional(),
        }),
      ),
    }),
  }),
  memberSecrets: defineCommand({
    name: "plugin.setMemberSecrets",
    description: "Replace your own device plugin settings",
    input: installed.extend({ env: z.record(z.string(), z.string()) }).strict(),
    output: ok,
  }),
  bindDeviceView: defineCommand({
    name: "plugin.bindDeviceView",
    description:
      "Authorize an installed device view for this session and release",
    input: pluginOpenInput.omit({ cachedEditor: true }).extend({
      ...deviceRuntimeInput.shape,
      releaseId: z.uuid(),
    }),
    output: view.extend({ hostContext: pluginOpenResult.shape.hostContext }),
  }),
  bindDevView: defineCommand({
    name: "plugin.bindDevView",
    description:
      "Bind a local Dev view to the signed-in session for host reads",
    input: pluginDevView.extend({ headDevice: catalogDevice.optional() }),
    output: view.extend({ hostContext: pluginOpenResult.shape.hostContext }),
  }),
  commentsList: defineCommand({
    name: "plugin.comments.list",
    description: "Read visible comments on the file bound to this view",
    input: view
      .extend({ workingCopyCommentPath: relativeFilePath.optional() })
      .strict(),
    output: z.object({ comments: z.array(comment) }),
  }),
  commentsCreate: defineCommand({
    name: "plugin.comments.create",
    description: "Comment on the file bound to this plugin view",
    input: view
      .extend(commentInput.shape)
      .extend({
        requestId: z.uuid().optional(),
        file_mentions: z.array(selectedFileMention).optional(),
      })
      .strict(),
    output: comment,
  }),
  open: defineCommand({
    name: "plugin.open",
    description: "Open an authorized plugin view",
    input: pluginOpenInput.extend({ headDevice: catalogDevice.optional() }),
    output: pluginOpenResult,
  }),
  callTool: defineCommand({
    name: "plugin.callTool",
    description: "Call an app-visible tool from its bound view",
    input: pluginToolInput,
    output: object,
  }),
  readResource: defineCommand({
    name: "plugin.readResource",
    description: "Read an MCP resource for a plugin view",
    input: pluginResourceInput,
    output: object,
  }),
  hostCommand: defineCommand({
    name: "plugin.hostCommand",
    description: "Run a scoped host read for a plugin view",
    input: view.extend(pluginHostCommand.shape).strict(),
    output: z.unknown(),
  }),
  getTemplate: defineCommand({
    name: "plugin.getTemplate",
    description:
      "Read an active file or folder template for a writable project",
    input: z.strictObject({
      projectId: id,
      extension: pluginFileType.shape.extension,
      kind: pluginFileType.shape.kind,
      pluginId: z.uuid().optional(),
      releaseId: z.uuid().optional(),
    }),
    output: z.object({
      pluginId: z.uuid(),
      releaseId: z.uuid(),
      files: z.array(z.object({ path: relativeFilePath, data: z.string() })),
    }),
  }),
  listFiles: defineCommand({
    name: "customFile.list",
    description: "List custom files across visible projects",
    input: fileListByExtension,
    output: z.object({ items: z.array(pluginFileItem) }),
    agentReadable: true,
  }),
};
