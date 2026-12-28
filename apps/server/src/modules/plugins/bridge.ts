import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { installationSecret } from "@work-system/db/connection";
import { session, user, workspaces } from "@work-system/db/schema/account";
import { fileChannels } from "@work-system/db/schema/file-comments";
import {
  pluginReceivedWrites,
  pluginSelectedFiles,
  plugins,
  pluginViews,
} from "@work-system/db/schema/plugins";
import { projectPulls } from "@work-system/db/schema/projects";
import { sessionRegistrations } from "@work-system/db/schema/session-registration";
import {
  compileDocumentQueryWithFiles,
  parseDocumentQueries,
} from "@work-system/markdown/document-queries";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  documentQueryVariables,
  fileDocumentMetricInput,
  fileDropdownOptionsInput,
  listDropdownOptions,
  type listLocalDocumentDropdownOptions,
  runDocMetric,
  runDocQuery,
  type runLocalDocumentMetric,
  type runLocalDocumentQuery,
} from "@work-system/protocol/doc-query";
import { deferInlineData } from "@work-system/protocol/plugin-inline-data";
import {
  matchingProjectFileTypes,
  pluginCommands,
  pluginDevView,
  pluginFileRevision,
  pluginGlobalFileListInput,
  type pluginLocalReferenceCheck,
  pluginOpenInput,
} from "@work-system/protocol/plugins";
import { fileCommands, issueIdentifier } from "@work-system/protocol/projects";
import type {
  ReaderRequest,
  ReaderSource,
} from "@work-system/protocol/reader-document";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
} from "../../registry.ts";
import { currentRequest, requests } from "../account/request.ts";
import { actingAgentName } from "../agent-runs/acting-agent.ts";
import { findThread, requireThread } from "../conversations/access.ts";
import { listProjects, requireProject } from "../projects/access.ts";
import { issueContext } from "../projects/issues.ts";
import { projectQueryFiles } from "../structured-data/document-query-files.ts";
import { readableBuiltin } from "../structured-data/rdb.ts";
import { verifyAssets } from "./assets.ts";
import { attachmentTarget, readableAttachment } from "./attachment-scope.ts";
import { companionPolicy } from "./companions.ts";
import { assertRuntimeCaller, observedCatalog } from "./device-runtime.ts";
import type { FileIndex } from "./file-index.ts";
import { readableFile, readableReference } from "./file-scope.ts";
import {
  checkRemoteFile,
  fileProject,
  fileUri,
  hostResource,
  listCustomFiles,
  listedFileTypes,
  mime,
  parseFileUri,
  projectFileViewer,
  projectTree,
  readBoundMarkdown,
  registered,
} from "./files.ts";
import { folderAssetScope } from "./folder-assets.ts";
import { isBuiltin } from "./included.ts";
import { askMember, cancelViewInputs } from "./input-requests.ts";
import { requireLocalEmbed } from "./local-references.ts";
import { appVisible, type Tool, uiTemplates } from "./package.ts";
import {
  checkSave,
  finishSave,
  pendingSaveOnly,
  recordEditing,
} from "./pending-save.ts";
import { conversationReadScope, scopedCommand } from "./reads.ts";
import {
  bindProjectRef,
  bindRefOrigin,
  effectiveOrigin,
} from "./ref-origin.ts";
import {
  forbidden,
  installation,
  listActiveFileTypes,
  missing,
  readReleaseFile,
  recognizedTypes,
  releaseInfo,
} from "./releases.ts";
import { withInstalledClient } from "./remote.ts";
import { connectionRequired } from "./remote-client.ts";
import { requireRemoteFileEmbed } from "./remote-file-reference.ts";
import { connectionStatus } from "./remote-oauth.ts";
import { dataRoot } from "./sandbox.ts";

type Dev = z.output<typeof pluginDevView>;
type Open = z.output<typeof pluginOpenInput>;
const installedBound = pluginOpenInput.extend({
  runtimeDeviceId: z.hash("sha256").optional(),
  registrationDevice: z.hash("sha256").optional(),
  workspaceId: z.string(),
  memberId: z.string(),
  releaseId: z.uuid(),
  issued: z.number(),
  instanceId: z.uuid().optional(),
  originSession: z.string().optional(),
  folder: z.boolean().optional(),
  ancestors: z.array(z.string()).optional(),
  pullId: z.string().optional(),
});
const devBound = pluginDevView.extend({
  workspaceId: z.string(),
  memberId: z.string(),
  issued: z.number(),
  instanceId: z.uuid().optional(),
  originSession: z.string().optional(),
  folder: z.boolean().optional(),
  ancestors: z.array(z.string()).optional(),
  pullId: z.string().optional(),
  deviceSession: z.string(),
});
const bound = z.union([devBound, installedBound]);
export type Bound = z.infer<typeof bound>;
async function signature(body: string) {
  const key = await installationSecret(dataRoot(), "plugin-views.secret");
  return createHmac("sha256", key).update(body).digest();
}
async function issue(
  ctx: CommandContext,
  input: Bound,
  parent?: { instanceId: string; ancestors: string[] },
) {
  const instanceId = randomUUID();
  const sessionId = requests.getStore()?.sessionId;
  const originSession = sessionId && legacyKey(sessionId);
  const installedPluginId =
    "deviceSession" in input ? undefined : input.pluginId;
  if (installedPluginId) {
    const [active] = await ctx.db
      .select({ enabled: plugins.enabled })
      .from(plugins)
      .where(eq(plugins.id, installedPluginId))
      .for("share");
    if (!active?.enabled) throw forbidden();
  }
  await ctx.db.insert(pluginViews).values({
    id: instanceId,
    workspaceId: ctx.actor.workspaceId,
    sessionId,
    installedPluginId,
    parentTicket: input.parentViewId,
    parentInstanceId: parent?.instanceId,
  });
  const body = Buffer.from(
    JSON.stringify({
      ...input,
      parentViewId: undefined,
      ancestors: undefined,
      instanceId,
      originSession,
    }),
  ).toString("base64url");
  return `${body}.${(await signature(body)).toString("base64url")}`;
}
async function signedView(viewId: string, ctx: CommandContext) {
  const [body, mac, ...extra] = viewId.split(".");
  if (!body || !mac || extra.length) throw forbidden();
  const given = Buffer.from(mac, "base64url"),
    expected = await signature(body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    throw forbidden();
  const input = bound.parse(
    JSON.parse(Buffer.from(body, "base64url").toString()),
  );
  if (
    input.memberId !== ctx.actor.memberId ||
    input.workspaceId !== ctx.actor.workspaceId
  )
    throw forbidden();
  const sessionId = requests.getStore()?.sessionId;
  if (
    (input.originSession &&
      (!sessionId || legacyKey(sessionId) !== input.originSession)) ||
    ("deviceSession" in input && sessionId !== input.deviceSession)
  )
    throw forbidden();
  return input;
}
function legacyKey(viewId: string) {
  return createHash("sha256").update(viewId).digest("hex");
}
async function activeTicket(viewId: string, ctx: CommandContext) {
  const input = await signedView(viewId, ctx);
  const [row] = await ctx.db
    .select({
      id: pluginViews.id,
      savingOnly: pluginViews.savingOnly,
      parent: pluginViews.parentTicket,
      expiresAt: session.expiresAt,
    })
    .from(pluginViews)
    .leftJoin(session, eq(session.id, pluginViews.sessionId))
    .where(eq(pluginViews.id, input.instanceId ?? legacyKey(viewId)));
  if (
    input.instanceId
      ? !row || (row.expiresAt && row.expiresAt <= new Date())
      : !!row
  )
    throw forbidden();
  return { input, savingOnly: row?.savingOnly ?? false, parent: row?.parent };
}
async function verify(registry: Registry, viewId: string, ctx: CommandContext) {
  return verifyTicket(registry, ctx, await activeTicket(viewId, ctx));
}
type Ticket = Awaited<ReturnType<typeof activeTicket>>;
async function verifyTicket(
  registry: Registry,
  ctx: CommandContext,
  ticket: Ticket,
) {
  if (ticket.savingOnly) {
    await target(registry, ticket.input, ctx);
    throw pendingSaveOnly();
  }
  const parent = ticket.parent
    ? await checkParent(registry, ctx, ticket.input, ticket.parent, true)
    : undefined;
  return {
    input: { ...ticket.input, ancestors: parent?.ancestors },
    parentScopes: parent?.scopes ?? [],
    referenceChecks: parent?.referenceChecks ?? [],
  };
}
export async function closeView(viewId: string, ctx: CommandContext) {
  const input = await signedView(viewId, ctx);
  cancelViewInputs(viewId);
  if (input.instanceId)
    await ctx.db
      .delete(pluginViews)
      .where(eq(pluginViews.id, input.instanceId));
  else
    await ctx.db
      .insert(pluginViews)
      .values({ id: legacyKey(viewId), workspaceId: ctx.actor.workspaceId })
      .onConflictDoNothing();
  return { ok: true as const };
}
export async function retireViews(ctx: CommandContext, pluginId: string) {
  await ctx.db
    .update(pluginViews)
    .set({ savingOnly: true })
    .where(
      and(
        eq(pluginViews.installedPluginId, pluginId),
        sql`(${pluginViews.dirty} or exists(select 1 from ${pluginReceivedWrites} w where w.instance_id=${pluginViews.id}))`,
      ),
    );
  await ctx.db
    .delete(pluginViews)
    .where(
      and(
        eq(pluginViews.installedPluginId, pluginId),
        eq(pluginViews.savingOnly, false),
      ),
    );
}
export async function viewStatus(
  registry: Registry,
  ctx: CommandContext,
  id: string,
) {
  const ticket = await activeTicket(id, ctx);
  const { input, savingOnly } = ticket;
  const t = savingOnly
    ? await target(registry, input, ctx)
    : (await ticketView(registry, ctx, ticket)).t;
  return {
    state: savingOnly ? ("save_only" as const) : ("active" as const),
    writable: !!t.file?.writable,
    canComment: !savingOnly && !!t.file?.canComment,
    attachment: !!t.attachment,
  };
}
export async function setEditing(
  registry: Registry,
  ctx: CommandContext,
  request: z.output<typeof pluginCommands.setEditing.input>,
) {
  const { viewId, dirty } = request;
  const ticket = await activeTicket(viewId, ctx);
  const { input, savingOnly } = ticket;
  if (!input.instanceId || !input.originSession) throw forbidden();
  if (savingOnly && !dirty) return closeView(viewId, ctx);
  const { t } = await ticketView(registry, ctx, ticket);
  if (!t.file?.writable) throw forbidden();
  await recordEditing(ctx, input.instanceId, !!input.folder, request);
  return { ok: true as const };
}
export async function finishWrite(
  ctx: CommandContext,
  viewId: string,
  writeId: string,
) {
  const input = await signedView(viewId, ctx);
  if (!input.instanceId || !input.originSession) throw forbidden();
  return finishSave(ctx, input.instanceId, writeId);
}
export async function localFileScope(
  registry: Registry,
  ctx: CommandContext,
  request: z.output<typeof pluginCommands.localFileScope.input>,
) {
  const { viewId, projectIds } = request;
  if (ctx.actor.agentId) throw forbidden();
  const { input } = await verify(registry, viewId, ctx);
  if (
    !input.originSession ||
    !input.instanceId ||
    input.ref ||
    input.attachmentId ||
    input.threadId ||
    ("extensions" in request && input.entrypoint !== "global")
  )
    throw forbidden();

  const localFile =
    input.entrypoint === "file" &&
    input.fileSource === "local" &&
    !!input.projectId &&
    !!input.filePath &&
    !input.referenceId &&
    !input.remoteFileEmbed &&
    !input.remoteFolderEmbed;
  if (
    !localFile &&
    (input.entrypoint !== "global" || input.projectId || input.filePath)
  )
    throw forbidden();

  let types: Dev["fileTypes"];
  let documentUri: string | undefined;
  let folderAsset: Awaited<ReturnType<typeof folderAssetScope>> | undefined;
  if (request.folderUri && !localFile) throw forbidden();
  if ("deviceSession" in input) {
    if (localFile) throw forbidden();
    types = input.fileTypes;
  } else {
    const { p, r, t } = await view(registry, ctx, input);
    if (localFile) {
      if (p.activeReleaseId !== r.id || !t.file) throw forbidden();
      if (t.file.folder) {
        if (request.folderUri !== t.file.resourceUri || request.kind !== "file")
          throw forbidden();
        folderAsset = await folderAssetScope(ctx, {
          input,
          t,
          activeReleaseId: p.activeReleaseId,
          fileTypes: r.catalog.metadata.fileTypes,
        });
      } else if (request.folderUri) throw forbidden();
      // Keep the open file on its original grant. Listed siblings are read-only.
      documentUri = t.file.resourceUri;
    }
    types = r.catalog.metadata.fileTypes;
    if (p.activeReleaseId !== input.releaseId) {
      // A retained screen cannot gain newly declared types or keep a withdrawn grant.
      const active = await view(registry, ctx, {
        ...input,
        releaseId: p.activeReleaseId,
      });
      types = types.flatMap((type) => {
        const current = active.r.catalog.metadata.fileTypes.find(
          (t) => t.extension === type.extension && t.kind === type.kind,
        );
        return current
          ? [
              {
                ...type,
                required: [...new Set([...type.required, ...current.required])],
              },
            ]
          : [];
      });
    }
  }
  const selected = listedFileTypes(types, request)
    .filter((type) => !localFile || type.kind === "file")
    .map(({ extension, kind, required }) => ({ extension, kind, required }));
  const requested = new Set(projectIds);
  const projects =
    selected.length && requested.size
      ? (await listProjects(ctx, false, false))
          .filter(
            (p) =>
              requested.has(p.id) && (!localFile || p.id === input.projectId),
          )
          .map(({ id, identifier, name, repository }) => ({
            id,
            identifier,
            name,
            repository,
          }))
      : [];
  return {
    workspaceId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
    types: selected,
    projects,
    ...(documentUri && { documentUri }),
    ...(folderAsset && { folderAsset }),
  };
}

async function checkDocumentDevice(
  ctx: CommandContext,
  input: Bound,
  deviceId: string,
) {
  if ("deviceSession" in input) throw forbidden();
  if (input.runtimeDeviceId === deviceId) return;
  if (!input.registrationDevice || input.registrationDevice !== deviceId)
    throw forbidden();
  if (
    (await installation(ctx, input.pluginId)).activeReleaseId !==
    input.releaseId
  )
    throw missing();
}
export async function verifyFileView(
  registry: Registry,
  ctx: CommandContext,
  request: z.output<typeof pluginCommands.verifyView.input>,
) {
  const ticket = await activeTicket(request.viewId, ctx);
  const { input, savingOnly } = ticket;
  const image = request.purpose === "saveImage";
  if (
    (request.asset && !image) ||
    (request.save &&
      (image || !["write", "delete"].includes(request.operation)))
  )
    throw forbidden();
  if (
    image &&
    (input.ref ||
      input.attachmentId ||
      input.entrypoint === "preview" ||
      input.fileSource !== "local")
  )
    throw new CommandError(
      "read_only",
      "Only a local writable file can insert an image.",
      403,
    );
  const write = request.operation === "write" || request.operation === "delete";
  // A pinned commit is read-only.
  if (!input.originSession || input.attachmentId || (input.ref && write))
    throw forbidden();
  const scope = savingOnly
    ? {
        input,
        t: await target(registry, input, ctx),
        fileTypes: [],
        referenceChecks: [],
      }
    : await ticketView(registry, ctx, ticket);
  if (savingOnly && !write) throw pendingSaveOnly();
  if (request.documentDevice) {
    assertRuntimeCaller(ctx, request.documentDevice);
    if (
      request.operation !== "read" ||
      input.entrypoint !== "file" ||
      input.fileSource !== "local" ||
      request.uri !== scope.t.file?.resourceUri
    )
      throw forbidden();
    await checkDocumentDevice(ctx, input, request.documentDevice.deviceId);
  }
  if (scope.t.file && input.fileSource !== "local") throw forbidden();
  let file: Awaited<ReturnType<typeof readableFile>>;
  try {
    file = await readableFile(registry, ctx, scope, request.uri, "local");
  } catch (error) {
    if (write && error instanceof CommandError && error.code === "not_found")
      throw forbidden();
    throw error;
  }
  if (write && !file.writable) throw forbidden();
  const picker = request.purpose === "folderAssets";
  if (
    picker &&
    (request.operation !== "read" ||
      request.documentDevice ||
      request.uri !== scope.t.file?.resourceUri)
  )
    throw forbidden();
  const folderAsset = picker
    ? await folderAssetScope(ctx, scope)
    : scope.t.file?.folder &&
        !("deviceSession" in input) &&
        !file.writable &&
        input.entrypoint === "file" &&
        !input.ref &&
        file.path !== scope.t.file.path &&
        !file.path.startsWith(`${scope.t.file.path}/`)
      ? await folderAssetScope(ctx, scope, file.path)
      : undefined;
  if (folderAsset && request.uri !== file.resourceUri) throw forbidden();
  const companions =
    request.purpose === "companions"
      ? companionPolicy(ctx, scope, request, file.project)
      : undefined;
  if (write && !image && input.instanceId && input.filePath)
    await checkSave(
      ctx,
      input.instanceId,
      input.filePath,
      !!input.folder,
      file.path,
      request,
    );
  if (image) {
    if (savingOnly)
      throw new CommandError(
        "plugin_unavailable",
        "The plugin is no longer available.",
        409,
      );
    if (
      request.operation !== "write" ||
      !file.writable ||
      input.folder ||
      file.path !== input.filePath
    )
      throw forbidden();
    if (
      !("deviceSession" in input) &&
      (await installation(ctx, input.pluginId)).activeReleaseId !==
        input.releaseId
    )
      throw new CommandError(
        "plugin_unavailable",
        "The active plugin release changed.",
        409,
      );
    if (!request.asset || !input.instanceId) throw forbidden();
    await verifyAssets(ctx, input.instanceId, file.resourceUri, request.asset);
  }
  return {
    ...(folderAsset && { folderAsset }),
    ...(companions && { companions }),
    ...(scope.referenceChecks.length && {
      referenceChecks: scope.referenceChecks,
    }),
    workspaceId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
    projectId: file.project.id,
    filePath: file.path,
    resourceUri: file.resourceUri,
    fileSource: "local" as const,
    ref: input.ref ?? null,
    ...(input.refOrigin?.kind === "local-head" && {
      localHeadRepository: file.project.repository,
    }),
    writable: file.writable,
    ...(file.writable &&
      scope.t.file && {
        writeRoot: {
          uri: scope.t.file.resourceUri,
          kind: scope.t.file.folder ? ("folder" as const) : ("file" as const),
        },
      }),
  };
}
export async function selectFile(
  registry: Registry,
  ctx: CommandContext,
  request: z.output<typeof pluginCommands.selectFile.input>,
) {
  const scope = await verifiedView(registry, ctx, request.viewId);
  const { input, t } = scope;
  if (
    !input.instanceId ||
    !input.originSession ||
    input.ref ||
    input.entrypoint === "preview" ||
    t.attachment
  )
    throw forbidden();
  const dest = parseFileUri(request.uri);
  if (dest.ref) throw missing();
  const project = await fileProject(ctx, dest.identifier);
  if (
    t.file &&
    (t.file.projectId !== project.id ||
      (input.fileSource ?? "remote") !== request.fileSource)
  )
    throw missing();
  if (
    t.file?.folder &&
    input.fileSource === "local" &&
    !("deviceSession" in input)
  ) {
    if (
      request.uri !== fileUri(project.identifier, dest.path) ||
      dest.path === t.file.path
    )
      throw forbidden();
    await folderAssetScope(ctx, scope, dest.path);
  }
  if (request.fileSource === "remote") {
    const { paths } = await projectTree(registry, ctx, project.id);
    if (
      !paths.includes(dest.path) &&
      !matchingProjectFileTypes(
        await listActiveFileTypes(ctx),
        dest.path,
        "folder",
        paths,
      ).length
    )
      throw missing();
    await verifiedView(registry, ctx, request.viewId);
    await requireProject(ctx, project.id);
  }
  await ctx.db
    .insert(pluginSelectedFiles)
    .values({
      instanceId: input.instanceId,
      projectId: project.id,
      path: dest.path,
      source: request.fileSource,
    })
    .onConflictDoNothing();
  return { ok: true as const, mimeType: mime(dest.path) };
}
async function checkParent(
  registry: Registry,
  ctx: CommandContext,
  input: Omit<Open, "pluginId" | "path"> & {
    pullId?: string;
    pluginId?: string;
    releaseId?: string;
  },
  parentId: string,
  existing = false,
) {
  if (input.entrypoint !== "preview") throw forbidden();
  const parent = await verifiedView(registry, ctx, parentId);
  if (!parent.input.instanceId || !parent.input.originSession)
    throw forbidden();
  const t = await target(registry, input, ctx);
  const uri = t.file?.resourceUri ?? t.attachment?.resourceUri;
  if (!uri) throw missing();
  const referenceChecks = [...parent.referenceChecks];
  let confirmedFolder = false;
  const remoteEmbed =
    input.remoteFileEmbed ??
    (input.remoteFolderEmbed && {
      ...input.remoteFolderEmbed,
      kind: "folder" as const,
    });
  if (remoteEmbed) {
    if (
      "fileTypes" in input ||
      !input.pluginId ||
      input.releaseId !== remoteEmbed.releaseId ||
      !t.file ||
      parent.input.ref !== input.ref ||
      !isDeepStrictEqual(effectiveOrigin(parent.input), effectiveOrigin(input))
    )
      throw missing();
    await requireRemoteFileEmbed(
      registry,
      ctx,
      parent,
      remoteEmbed,
      { ...t.file, page: input.page },
      input.pluginId,
      existing,
    );
  } else if (input.referenceId) {
    if (
      !t.file ||
      parent.input.ref !== input.ref ||
      !isDeepStrictEqual(
        effectiveOrigin(parent.input),
        effectiveOrigin(input),
      ) ||
      input.fileSource !== "local" ||
      t.file.projectId !== parent.t.file?.projectId
    )
      throw missing();
    const selection =
      input.pluginId && input.releaseId && !("fileTypes" in input)
        ? { pluginId: input.pluginId, releaseId: input.releaseId }
        : undefined;
    const check = await requireLocalEmbed(
      ctx,
      parent,
      parentId,
      uri,
      input.referenceId,
      selection,
    );
    referenceChecks.push(check);
    confirmedFolder = !!check.folder;
  } else if (t.attachment) {
    await readableAttachment(registry, ctx, parent.t, uri);
  } else {
    if (
      parent.input.ref !== input.ref ||
      !isDeepStrictEqual(effectiveOrigin(parent.input), effectiveOrigin(input))
    )
      throw missing();
    await readableReference(
      registry,
      ctx,
      parent,
      uri,
      input.fileSource ?? "remote",
    );
  }
  const ancestors = [
    ...(parent.input.ancestors ?? []),
    parent.t.file?.resourceUri ??
      parent.t.attachment?.resourceUri ??
      parent.input.instanceId,
  ];
  if (ancestors.includes(uri)) throw forbidden();
  const scope: FileScope = {
    input: parent.input,
    t: parent.t,
    fileTypes: parent.fileTypes,
  };
  return {
    instanceId: parent.input.instanceId,
    ancestors,
    scopes: [...parent.parentScopes, scope],
    referenceChecks,
    confirmedFolder,
  };
}
async function target(
  registry: Registry,
  input: Omit<Open, "pluginId" | "path"> & { pullId?: string },
  ctx: CommandContext,
) {
  if (input.size && input.entrypoint !== "preview")
    throw new CommandError("invalid_input", "Size belongs to a Preview.");
  if (
    (input.lines || input.heading || input.block || input.page) &&
    !["file", "preview"].includes(input.entrypoint)
  )
    throw new CommandError(
      "invalid_input",
      "File positions belong to a File or Preview.",
    );
  if (input.attachmentId) {
    if (
      !["file", "preview"].includes(input.entrypoint) ||
      input.fileSource ||
      input.ref ||
      input.projectId ||
      input.filePath ||
      input.threadId
    )
      throw forbidden();
    return {
      attachment: await attachmentTarget(registry, ctx, input.attachmentId),
    };
  }
  if (input.entrypoint === "thread") {
    if (!input.threadId || input.projectId || input.filePath) throw forbidden();
    const t = await requireThread(ctx, input.threadId);
    return { threadId: t.id, channelId: t.channelId };
  }
  if (input.entrypoint === "file" || input.entrypoint === "preview") {
    if (!input.projectId || !input.filePath || input.threadId)
      throw forbidden();
    const project = await requireProject(ctx, input.projectId);
    const origin = effectiveOrigin(input);
    if (
      origin?.kind === "local-head" &&
      (!project.role || project.access !== "granted")
    )
      throw forbidden();
    if (input.ref && !origin) throw forbidden();
    if (origin?.kind === "pull") {
      const [pull] = await ctx.db
        .select({ id: projectPulls.threadId })
        .from(projectPulls)
        .where(
          and(
            eq(projectPulls.threadId, origin.pullId),
            eq(projectPulls.projectId, project.id),
          ),
        );
      if (!pull || !(await findThread(ctx, pull.id))) throw missing();
    }
    const [linked] = await ctx.db
      .select({ channelId: fileChannels.channelId })
      .from(fileChannels)
      .where(
        and(
          eq(fileChannels.projectId, project.id),
          eq(fileChannels.path, input.filePath),
        ),
      );
    const canComment =
      !input.ref &&
      input.entrypoint === "file" &&
      !!project.role &&
      project.access === "granted" &&
      !project.archived;
    return {
      file: {
        name: input.filePath.split("/").at(-1) ?? input.filePath,
        resourceUri: fileUri(project.identifier, input.filePath, input.ref),
        ref: input.ref,
        refOrigin: origin,
        canComment,
        attachment: false as const,
        writable: canComment && input.fileSource === "local",
        projectId: project.id,
        path: input.filePath,
        onlyLinked: input.entrypoint === "preview" || !!input.ref,
        folder: "folder" in input && input.folder === true,
      },
      channelId: input.entrypoint === "file" ? linked?.channelId : undefined,
    };
  }
  if (input.threadId || input.filePath || input.projectId) throw forbidden();
  return {};
}
export async function caller(ctx: CommandContext) {
  const [m] = await ctx.db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, ctx.actor.memberId));
  if (!m) throw missing();
  const agent = await actingAgentName(ctx);
  return { ...m, ...(agent && { agent }) };
}
async function view(registry: Registry, ctx: CommandContext, input: Bound) {
  if ("deviceSession" in input) throw forbidden();
  const p = await installation(ctx, input.pluginId);
  if (!p.enabled) throw missing();
  const r = await releaseInfo(ctx, p, input.releaseId);
  if (p.executionLocation === "device") {
    if (!input.runtimeDeviceId || p.activeReleaseId !== input.releaseId)
      throw missing();
    r.catalog = await observedCatalog(
      ctx,
      r.id,
      input.runtimeDeviceId,
      r.catalog,
    );
  } else if (input.runtimeDeviceId) throw missing();

  if (
    p.sourceType === "remote" &&
    r.catalog.metadata.requiresOAuth &&
    !(
      await connectionStatus(ctx, {
        key: p.id,
        endpoint: p.path,
        pluginId: p.id,
      })
    ).connected
  )
    throw connectionRequired();
  r.catalog.metadata.fileTypes = await recognizedTypes(
    ctx,
    p,
    r.catalog.metadata.fileTypes,
  );
  const t = await target(registry, input, ctx);
  const fileName = t.file?.name ?? t.attachment?.name;
  const entry = r.catalog.metadata.entrypoints.find(
    (e) =>
      e.type === input.entrypoint &&
      (!fileName ||
        e.extensions.some((x) => fileName.toLowerCase().endsWith(`.${x}`))),
  );
  if (!entry) throw missing();
  return { p, r, t, entry };
}
async function openContext(
  ctx: CommandContext,
  input: Open,
  t: Awaited<ReturnType<typeof target>>,
  folder: boolean,
) {
  const who = await caller(ctx);
  const linked = t.file
    ? {
        ...t.file,
        folder,
        kind: folder ? ("folder" as const) : ("file" as const),
      }
    : t.attachment;
  const position = {
    ...(input.lines && { lines: input.lines }),
    ...(input.heading && { heading: input.heading }),
    ...(input.block && { block: input.block }),
    ...(input.page && { page: input.page }),
  };
  const size = input.size ? { size: input.size } : {};
  const file = linked ? { ...linked, ...position } : undefined;
  const args = file
    ? {
        file: { name: file.name, resourceUri: file.resourceUri, ...position },
        ...size,
      }
    : {};
  const [workspace] = await ctx.db
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.actor.workspaceId));
  if (!workspace) throw missing();
  return {
    who,
    args,
    hostContext: {
      workspace,
      member: { id: who.id, name: who.name },
      path: input.path,
      ...(file
        ? {
            file,
            writable: file.writable,
            canComment: file.canComment,
            attachment: file.attachment,
            ...size,
          }
        : {}),
      ...(t.threadId ? { threadId: t.threadId } : {}),
    },
  };
}
export async function resolveProjectFile(
  registry: Registry,
  ctx: CommandContext,
  request: z.output<typeof pluginCommands.resolveProjectFile.input>,
) {
  if (ctx.actor.agentId) throw forbidden();
  const input = {
    ...request,
    entrypoint: "preview" as const,
    refOrigin: await bindProjectRef(ctx, request),
  };
  const authorize = () =>
    input.parentViewId
      ? checkParent(registry, ctx, input, input.parentViewId)
      : target(registry, input, ctx);
  await authorize();
  const { paths } = await projectTree(
    registry,
    ctx,
    request.projectId,
    request.ref,
  );
  await authorize();
  return {
    viewer: await projectFileViewer(ctx, request.filePath, request.kind, paths),
  };
}

export async function open(
  registry: Registry,
  ctx: CommandContext,
  { headDevice, ...request }: z.output<typeof pluginCommands.open.input>,
) {
  if (headDevice) assertRuntimeCaller(ctx, headDevice);
  const installed = await installation(ctx, request.pluginId);
  const input = {
    ...request,
    refOrigin: await bindRefOrigin(ctx, request, !!headDevice),
    pluginId: installed.id,
    releaseId: installed.activeReleaseId,
    workspaceId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
    issued: Date.now(),
  };
  const parent = input.parentViewId
    ? await checkParent(registry, ctx, input, input.parentViewId)
    : undefined;
  const { p, r, t, entry } = await view(registry, ctx, input);
  const folder =
    t.file && input.fileSource !== "local"
      ? await checkRemoteFile(
          registry,
          ctx,
          t.file.projectId,
          t.file.path,
          r.catalog.metadata.fileTypes,
          input.ref,
        )
      : localFolder(
          input,
          r.catalog.metadata.fileTypes,
          parent?.confirmedFolder,
        );
  const sessionId = requests.getStore()?.sessionId;
  let registrationDevice: string | undefined;
  if (
    sessionId &&
    !parent &&
    !isAgentActor(ctx.actor) &&
    isBuiltin(p) &&
    p.path === "markdown" &&
    r.catalog.metadata.runOn === null &&
    p.activeReleaseId === r.id &&
    input.entrypoint === "file" &&
    input.fileSource === "local" &&
    t.file &&
    !folder &&
    /\.(?:md|markdown)$/i.test(t.file.path)
  ) {
    const [row] = await ctx.db
      .select({ deviceId: sessionRegistrations.deviceId })
      .from(sessionRegistrations)
      .where(eq(sessionRegistrations.sessionId, sessionId));
    registrationDevice = row?.deviceId;
  }
  const { who, args, hostContext } = await openContext(ctx, input, t, folder);
  // 07 PB-08: a requestModal view shows another template of the same plugin
  // without calling the entrypoint tool again.
  const template = input.modal?.template ?? entry.resourceUri;
  if (
    template !== entry.resourceUri &&
    (entry.screen || !uiTemplates(r.catalog.tools).has(template))
  )
    throw missing();
  const entryTool = r.catalog.tools.find(
    (tool) => tool.name === entry.toolName,
  );
  const staticText = entry.screen
    ? Buffer.from(
        await readReleaseFile(ctx, p.id, r.id, entry.screen.path),
        "base64",
      ).toString("utf8")
    : "";
  const preview =
    input.entrypoint === "preview" && entry.screen
      ? deferInlineData(staticText)
      : undefined;
  const screen = entry.screen
    ? {
        result: null,
        resource: {
          uri: entry.resourceUri,
          mimeType: "text/html;profile=mcp-app",
          text: preview?.html ?? staticText,
          ...(preview?.blocks.size
            ? { deferred: [...preview.blocks.keys()] }
            : {}),
        },
        csp: entry.screen.csp,
      }
    : await withInstalledClient(ctx, p, r, async (server) => {
        const result =
          !input.modal && entryTool && toolAllowed(input, entryTool)
            ? await server.rpc("tools/call", {
                name: entryTool.name,
                arguments: args,
                _meta: { "work-system/caller": who },
              })
            : null;
        if (result?.isError === true)
          throw new CommandError(
            "plugin_unavailable",
            "The plugin could not open this view.",
            502,
          );
        const { resource, csp } = await server.ui(template, who);
        return { result, resource, csp };
      });
  return {
    viewId: await issue(
      ctx,
      {
        ...input,
        registrationDevice,
        folder,
      },
      parent,
    ),
    pluginId: p.id,
    releaseId: r.id,
    entrypoint: input.entrypoint,
    header: entry.header,
    ...(r.catalog.metadata.displayOptions?.length && {
      displayOptions: r.catalog.metadata.displayOptions,
    }),
    toolName: entry.toolName,
    input: input.modal ? { ...input.modal.params, ...args } : args,
    ...screen,
    hostContext,
  };
}
function noPluginServer() {
  return new CommandError(
    "method_not_found",
    "This screen has no MCP server.",
    404,
  );
}
function toolAllowed(
  input: Pick<Open, "ref" | "attachmentId" | "entrypoint">,
  candidate: Tool,
) {
  return (
    appVisible(candidate) &&
    (!(input.ref || input.attachmentId || input.entrypoint === "preview") ||
      z
        .object({ readOnlyHint: z.literal(true) })
        .safeParse(candidate.annotations).success)
  );
}
export async function call(
  registry: Registry,
  ctx: CommandContext,
  id: string,
  name: string,
  args: Record<string, unknown>,
) {
  const { input } = await verify(registry, id, ctx),
    { p, r } = await view(registry, ctx, input);
  if (r.catalog.metadata.runOn === null) throw noPluginServer();
  const tool = r.catalog.tools.find((t) => t.name === name);
  if (!tool || !toolAllowed(input, tool)) throw forbidden();
  const active = p.activeReleaseId === r.id ? r : await releaseInfo(ctx, p);
  if (active.id !== r.id) {
    const next = active.catalog.tools.find(
      (candidate) => candidate.name === name,
    );
    if (!next || !isDeepStrictEqual(tool.inputSchema, next.inputSchema))
      throw new CommandError(
        "release_changed",
        "Reload this plugin to use its updated tools.",
        409,
      );
    if (!toolAllowed(input, next)) throw forbidden();
  }
  const who = await caller(ctx);
  // The tool can ask for the member's input over this view (07 PB-09).
  const asking = askMember(
    ctx,
    { viewId: id },
    { pluginId: p.id, displayName: active.catalog.metadata.displayName },
  );
  try {
    return await withInstalledClient(ctx, p, active, (server) =>
      server.rpc(
        "tools/call",
        {
          name,
          arguments: args,
          _meta: { "work-system/caller": who },
        },
        undefined,
        asking.onRequest,
      ),
    );
  } finally {
    asking.end();
  }
}
export async function resource(
  registry: Registry,
  ctx: CommandContext,
  id: string,
  uri: string,
) {
  const { input, referenceChecks } = await verify(registry, id, ctx);
  // An opt-in data block belongs to the same verified static preview.
  // A block name never resolves to a package path or another screen.
  if (uri.startsWith("ws-inline-data://")) {
    if ("deviceSession" in input || input.entrypoint !== "preview")
      throw missing();
    const { p, r, entry } = await view(registry, ctx, input);
    if (!entry.screen) throw missing();
    const source = Buffer.from(
      await readReleaseFile(ctx, p.id, r.id, entry.screen.path),
      "base64",
    ).toString("utf8");
    const text = deferInlineData(source).blocks.get(
      uri.slice("ws-inline-data://".length),
    );
    if (!text) throw missing();
    return { contents: [{ uri, mimeType: "text/plain", text }] };
  }
  // The device reads the files of a local pinned-commit view from its own Git.
  if (input.ref && input.fileSource === "local" && uri.startsWith("ws-file://"))
    throw forbidden();
  if (
    uri.startsWith("ws-file://") &&
    referenceChecks.some((check) => check.folder)
  )
    throw missing();
  if (uri.startsWith("attachment://") || input.attachmentId) {
    const { t } = await verifiedView(registry, ctx, id);
    const a = await readableAttachment(registry, ctx, t, uri);
    if (a.size > 50 * 1024 * 1024)
      throw new CommandError("too_large", "File exceeds 50 MB.", 413);
    const chunks: Buffer[] = [];
    for (let offset = 0; offset < a.size; ) {
      const { data } = conversationCommands.download.output.parse(
        await registered(
          registry,
          conversationCommands.download.name,
          { id: a.attachmentId, offset },
          ctx,
        ),
      );
      const bytes = Buffer.from(data, "base64");
      if (!bytes.length || offset + bytes.length > a.size) throw missing();
      chunks.push(bytes);
      offset += bytes.length;
    }
    const bytes = Buffer.concat(chunks);
    const mimeType = mime(a.name);
    const text =
      mimeType.startsWith("text/") || mimeType === "application/json";
    return {
      contents: [
        {
          uri,
          mimeType,
          ...(text
            ? { text: bytes.toString("utf8") }
            : { blob: bytes.toString("base64") }),
          _meta: {
            etag: createHash("sha256").update(uri).update(bytes).digest("hex"),
            revision: 0,
            editVersion: 0,
          },
        },
      ],
    };
  }
  if ("deviceSession" in input) {
    const t = await target(registry, input, ctx);
    if (!uri.startsWith("ws-file://")) throw forbidden();
    return hostResource(
      registry,
      ctx,
      uri,
      input.fileTypes,
      t.file,
      input.instanceId,
    );
  }
  const { p, r, t } = await view(registry, ctx, input);
  if (uri.startsWith("ws-file://"))
    return hostResource(
      registry,
      ctx,
      uri,
      r.catalog.metadata.fileTypes,
      t.file,
      input.instanceId,
    );
  if (r.catalog.metadata.runOn === null) throw noPluginServer();
  const who = await caller(ctx);
  return withInstalledClient(ctx, p, r, (server) => server.resource(uri, who));
}
export async function localDocumentQuery(
  registry: Registry,
  ctx: CommandContext,
  request:
    | z.infer<typeof runLocalDocumentMetric.input>
    | z.infer<typeof runLocalDocumentQuery.input>
    | z.infer<typeof listLocalDocumentDropdownOptions.input>,
) {
  assertRuntimeCaller(ctx, request);
  const bound = async () => {
    const view = await verifiedView(registry, ctx, request.viewId);
    const {
      input,
      t: { file },
    } = view;
    if (
      "deviceSession" in input ||
      input.entrypoint !== "file" ||
      input.fileSource !== "local" ||
      !file ||
      file.folder ||
      !/\.(?:md|markdown)$/i.test(file.path) ||
      file.resourceUri !== request.uri
    )
      throw forbidden();
    await checkDocumentDevice(ctx, input, request.deviceId);
    if (
      file.ref &&
      ("metric" in request ||
        request.branch !== "original" ||
        request.local_changes.length)
    )
      throw forbidden();
    const scope = sqlViewScope(view);
    if (request.branch === "original") return { scope };
    const issue = await issueContext(ctx, request.branch);
    if (!issue.row || issue.project.id !== file.projectId) throw missing();
    return {
      scope,
      issueIdentifier: issueIdentifier(
        issue.project.identifier,
        issue.row.number,
      ),
    };
  };
  const fileBinding = await bound();
  const recheck = async () => {
    if (!isDeepStrictEqual(await bound(), fileBinding)) throw missing();
    if (
      "inputId" in request &&
      !(await readableBuiltin(ctx, ctx.actor.workspaceId, false))
    )
      throw new CommandError(
        "not_found",
        "Database not found or you don't have access.",
        404,
      );
  };
  try {
    const supplied = new Map(
      "sharedFiles" in request
        ? request.sharedFiles?.map(({ path, text }) => [path, text])
        : undefined,
    );
    const readShared = async (path: string) => supplied.get(path);
    if (supplied.size && "block" in request) {
      const used = new Set<string>();
      try {
        await compileDocumentQueryWithFiles(
          parseDocumentQueries(request.documentText),
          request.block,
          request.variables ?? {},
          async (path) => {
            used.add(path);
            return readShared(path);
          },
        );
      } catch (error) {
        throw new CommandError(
          "invalid_input",
          error instanceof Error ? error.message : "Invalid shared query.",
        );
      }
      if (used.size !== supplied.size)
        throw new CommandError(
          "invalid_input",
          "Only send SQL files referenced by this block.",
        );
    }
    return await registered(
      registry,
      "inputId" in request
        ? listDropdownOptions.name
        : "metric" in request
          ? runDocMetric.name
          : runDocQuery.name,
      {
        query_id: request.query_id,
        source: { kind: "file" },
        ...("inputId" in request
          ? { inputId: request.inputId, query: request.query }
          : "metric" in request
            ? { metric: request.metric, fresh: request.fresh }
            : {
                block: request.block,
                variables: request.variables,
                fresh: request.fresh,
              }),
      },
      {
        ...ctx,
        pluginSqlView: fileBinding.scope,
        readQueryDocument: async () => {
          return {
            body: request.documentText,
            readShared,
            etag: request.revision.etag,
            revision: request.revision.revision,
            deviceWork: {
              branch: request.branch,
              issueIdentifier: fileBinding.issueIdentifier,
              changes: request.local_changes,
            },
          };
        },
      },
    );
  } finally {
    await recheck();
  }
}

// Use a real PB-07 File view for the duration of one first-party read. The
// SQL pool must see its committed row. No screen, tool or ticket leaves here.
export async function readBundledMarkdownData(
  registry: Registry,
  ctx: CommandContext,
  source: Extract<ReaderSource, { kind: "file" }>,
  request: ReaderRequest,
) {
  const { commitNow } = ctx;
  if (!commitNow || !currentRequest().sessionId || isAgentActor(ctx.actor))
    throw forbidden();
  const [reader] = await ctx.db
    .select({ pluginId: plugins.id, releaseId: plugins.activeReleaseId })
    .from(plugins)
    .where(
      and(
        eq(plugins.workspaceId, ctx.actor.workspaceId),
        eq(plugins.sourceType, "bundled"),
        eq(plugins.path, "markdown"),
        eq(plugins.enabled, true),
      ),
    );
  if (!reader) throw missing();
  const refOrigin = await bindProjectRef(ctx, source);
  if (source.refOrigin && !isDeepStrictEqual(source.refOrigin, refOrigin))
    throw missing();
  const input = installedBound.parse({
    ...reader,
    entrypoint: "file",
    fileSource: "remote",
    projectId: source.projectId,
    filePath: source.path,
    ref: source.ref,
    refOrigin,
    workspaceId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
    issued: Date.now(),
  });
  const { p, r, t, entry } = await view(registry, ctx, input);
  if (
    !isBuiltin(p) ||
    !entry.screen ||
    r.catalog.metadata.runOn !== null ||
    !t.file
  )
    throw missing();
  // Translate the Git revision from projects.files.read[AtRef] to the
  // content-bound etag checked by host() both before and after each query.
  const { etag } = await readBoundMarkdown(
    registry,
    ctx,
    t.file,
    source.revision,
  );
  const revision = { etag, revision: 0 };
  const recheckOrigin = async () => {
    if (
      source.ref &&
      !isDeepStrictEqual(
        refOrigin,
        await bindProjectRef(ctx, { ...source, refOrigin }),
      )
    )
      throw missing();
  };
  const id = await commitNow((db) => issue({ ...ctx, db }, input));
  try {
    switch (request.kind) {
      case "query":
        return await host(registry, ctx, id, runDocQuery.name, {
          query_id: request.block,
          variables: request.variables,
          fresh: request.fresh,
          revision,
        });
      case "dropdown":
        return await host(registry, ctx, id, listDropdownOptions.name, {
          inputId: request.inputId,
          query: request.query,
          revision,
        });
      case "metric":
        return await host(registry, ctx, id, runDocMetric.name, {
          metric: request.metric,
          fresh: request.fresh,
          revision,
        });
    }
  } finally {
    await commitNow((db) => closeView(id, { ...ctx, db }));
    await recheckOrigin();
  }
}

export async function host(
  registry: Registry,
  ctx: CommandContext,
  id: string,
  name: string,
  args: Record<string, unknown>,
  fileIndex?: FileIndex,
) {
  const verified = await verifiedView(registry, ctx, id);
  const { input, t, fileTypes, referenceChecks } = verified;
  const readableTypes =
    t.attachment ||
    (t.file?.onlyLinked && input.fileSource === "local" && !input.ref)
      ? []
      : fileTypes;
  if (name === pluginCommands.listFiles.name) {
    const query = pluginGlobalFileListInput.parse(args);
    const batch = "extensions" in query;
    if (
      batch &&
      (input.entrypoint !== "global" ||
        input.ref ||
        t.file ||
        t.attachment ||
        (verified.activeReleaseId &&
          verified.activeReleaseId !== input.releaseId))
    )
      throw forbidden();
    const result = await listCustomFiles(
      ctx,
      query,
      fileIndex,
      readableTypes,
      t.file,
    );
    const current = await verifiedView(registry, ctx, id);
    if (batch && current.activeReleaseId !== verified.activeReleaseId)
      throw forbidden();
    return result;
  }
  const documentRead =
    name === runDocQuery.name ||
    name === listDropdownOptions.name ||
    name === runDocMetric.name;
  const recheck = async (scope: ReturnType<typeof sqlViewScope>) => {
    // A read can wait in the pool or for remote source validation. Check
    // the same view before any rows (or a SQL error) reach the guest.
    const current = await verifiedView(registry, ctx, id);
    if (!isDeepStrictEqual(sqlViewScope(current), scope)) throw missing();
    // docQuery.run rechecks the database declared by the File before returning.
    if (
      name !== runDocQuery.name &&
      !(await readableBuiltin(ctx, ctx.actor.workspaceId, false))
    ) {
      if (documentRead)
        throw new CommandError(
          "not_found",
          "Database not found or you don't have access.",
          404,
        );
      throw missing();
    }
  };

  if (documentRead) {
    const file = t.file;
    if (
      input.entrypoint !== "file" ||
      !file ||
      file.folder ||
      input.fileSource === "local" ||
      !/\.(?:md|markdown)$/i.test(file.path) ||
      "deviceSession" in input
    )
      throw forbidden();
    const parser =
      name === listDropdownOptions.name
        ? fileDropdownOptionsInput
        : name === runDocMetric.name
          ? fileDocumentMetricInput
          : z.strictObject({
              query_id: z.string().min(1).max(200),
              revision: pluginFileRevision.strict(),
              variables: documentQueryVariables.optional(),
              fresh: z.boolean().optional(),
            });
    const parsed = parser.safeParse(args);
    if (!parsed.success)
      throw new CommandError(
        "invalid_input",
        name === listDropdownOptions.name
          ? "Choose a dropdown and its document revision."
          : name === runDocMetric.name
            ? "Choose a Metric and its document revision."
            : "Choose a named query and its document revision.",
      );
    const request = parsed.data;
    const scope = sqlViewScope(verified);
    const readQueryDocument = async () => {
      const current = await verifiedView(registry, ctx, id);
      if (!isDeepStrictEqual(sqlViewScope(current), scope)) throw missing();
      if (file.ref)
        await bindProjectRef(ctx, {
          projectId: file.projectId,
          ref: file.ref,
          refOrigin: file.refOrigin,
        });
      const doc = await readBoundMarkdown(registry, ctx, file);
      if (doc.etag !== request.revision.etag || request.revision.revision !== 0)
        throw new CommandError("conflict", "The document has changed.", 409);
      return {
        ...doc,
        readShared: projectQueryFiles(ctx, file.projectId, file.ref, {
          path: file.path,
          body: doc.body,
        }),
      };
    };
    const [run] = await ctx.db.execute<{ id: string }>(
      sql`select uuidv7()::text as id`,
    );
    if (!run) throw missing();
    try {
      return await registered(
        registry,
        name,
        {
          query_id: run.id,
          source: { kind: "file" },
          ...("inputId" in request
            ? { inputId: request.inputId, query: request.query }
            : "metric" in request
              ? { metric: request.metric, fresh: request.fresh }
              : {
                  block: request.query_id,
                  variables: request.variables,
                  fresh: request.fresh,
                }),
        },
        { ...ctx, pluginSqlView: scope, readQueryDocument },
      );
    } finally {
      await recheck(scope);
    }
  }
  if (
    [
      "data.query",
      "schema.list",
      "table.list",
      "table.rows",
      "entity.get",
      "entity.list",
      "dataChannel.get",
    ].includes(name)
  ) {
    const scope = sqlViewScope(verified);
    try {
      return await registered(registry, name, args, {
        ...ctx,
        pluginSqlView: scope,
      });
    } finally {
      await recheck(scope);
    }
  }
  if (
    referenceChecks.some((check) => check.folder) &&
    [
      "file.read",
      "file.listTree",
      fileCommands.read.name,
      fileCommands.listTree.name,
    ].includes(name)
  )
    throw missing();
  return scopedCommand(
    registry,
    ctx,
    conversationReadScope(
      name === pluginCommands.getResult.name ? { t } : verified,
    ),
    name,
    args,
    readableTypes,
    t.file,
    input.instanceId,
  );
}
export type FileScope = {
  input: Bound;
  t: Awaited<ReturnType<typeof target>>;
  fileTypes: Dev["fileTypes"];
};
// verifiedView returns ancestors outermost first. PB-14 takes the read
// scope from that outer frame and requires every intervening grant to be live.
function sqlViewScope(view: FileScope & { parentScopes: FileScope[] }) {
  const frames = [...view.parentScopes, view].map(({ input, t }) => {
    if ("deviceSession" in input || !input.instanceId || !input.originSession)
      throw forbidden();
    return {
      instanceId: input.instanceId,
      pluginId: input.pluginId,
      releaseId: input.releaseId,
      entrypoint: input.entrypoint,
      channelId: t.channelId,
      threadId: t.threadId,
      projectId: t.file?.projectId,
      filePath: t.file?.path,
      attachmentId: input.attachmentId,
      ref: input.ref,
    };
  });
  return { frames };
}
export async function verifiedView(
  registry: Registry,
  ctx: CommandContext,
  id: string,
) {
  return ticketView(registry, ctx, await activeTicket(id, ctx));
}

// Keep the ticket inside this command. Parent and installation checks still
// run for each request, including the post-read confirmation.
async function ticketView(
  registry: Registry,
  ctx: CommandContext,
  ticket: Ticket,
): Promise<
  FileScope & {
    activeReleaseId?: string;
    parentScopes: FileScope[];
    referenceChecks: z.output<typeof pluginLocalReferenceCheck>[];
    name: string;
    displayName: string;
  }
> {
  const { input, parentScopes, referenceChecks } = await verifyTicket(
    registry,
    ctx,
    ticket,
  );
  if ("deviceSession" in input)
    return {
      input,
      parentScopes,
      referenceChecks,
      t: await target(registry, input, ctx),
      name: input.pluginId,
      displayName: input.pluginId,
      fileTypes: input.fileTypes,
    };
  const opened = await view(registry, ctx, input);
  return {
    input,
    parentScopes,
    referenceChecks,
    activeReleaseId: opened.p.activeReleaseId,
    t: opened.t,
    name: opened.p.name,
    displayName: opened.r.catalog.metadata.displayName,
    fileTypes: opened.r.catalog.metadata.fileTypes,
  };
}
function localFolder(
  input: Open,
  types: Dev["fileTypes"],
  confirmedFolder = false,
) {
  const matches = types.filter((t) =>
    input.filePath?.toLowerCase().endsWith(`.${t.extension}`),
  );
  const folder = matches.some((t) => t.kind === "folder");
  const file = matches.some((t) => t.kind === "file");
  // An attested embed must retain the parent's exact kind. An old client
  // without a discriminator must not acquire child access by suffix alone.
  const kind =
    input.fileKind ??
    (input.referenceId ? (confirmedFolder ? "folder" : "file") : undefined);
  if (
    (kind === "folder" && !folder) ||
    (kind === "file" && !file) ||
    (input.referenceId && (kind === "folder") !== confirmedFolder)
  )
    throw missing();
  return folder && (kind === "folder" || (!kind && !file));
}
export async function bindDevice(
  registry: Registry,
  ctx: CommandContext,
  request: z.output<typeof pluginCommands.bindDeviceView.input>,
) {
  assertRuntimeCaller(ctx, request);
  const { deviceId, deviceKey: _key, ...open } = request;
  const p = await installation(ctx, open.pluginId, { lock: true });
  if (
    !p.enabled ||
    p.activeReleaseId !== open.releaseId ||
    p.executionLocation !== "device"
  )
    throw missing();
  const input = {
    ...open,
    pluginId: p.id,
    refOrigin: await bindRefOrigin(ctx, open, true),
    workspaceId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
    runtimeDeviceId: deviceId,
    issued: Date.now(),
  };
  const parent = input.parentViewId
    ? await checkParent(registry, ctx, input, input.parentViewId)
    : undefined;
  const { r, t } = await view(registry, ctx, input);
  const folder =
    t.file && input.fileSource !== "local"
      ? await checkRemoteFile(
          registry,
          ctx,
          t.file.projectId,
          t.file.path,
          r.catalog.metadata.fileTypes,
          input.ref,
        )
      : localFolder(
          input,
          r.catalog.metadata.fileTypes,
          parent?.confirmedFolder,
        );
  const { hostContext } = await openContext(ctx, input, t, folder);
  return {
    viewId: await issue(
      ctx,
      {
        ...input,
        folder,
      },
      parent,
    ),
    hostContext,
  };
}
export async function bindDev(
  registry: Registry,
  ctx: CommandContext,
  { headDevice, ...input }: z.output<typeof pluginCommands.bindDevView.input>,
) {
  if (headDevice) {
    assertRuntimeCaller(ctx, headDevice);
    if (headDevice.deviceId !== input.deviceId) throw forbidden();
  }
  const refOrigin = await bindRefOrigin(ctx, input, !!headDevice);
  const t = await target(registry, { ...input, refOrigin }, ctx);
  const parent = input.parentViewId
    ? await checkParent(
        registry,
        ctx,
        { ...input, refOrigin },
        input.parentViewId,
      )
    : undefined;
  const folder =
    t.file && input.fileSource !== "local"
      ? await checkRemoteFile(
          registry,
          ctx,
          t.file.projectId,
          t.file.path,
          input.fileTypes,
          input.ref,
          true,
        )
      : localFolder(input, input.fileTypes, parent?.confirmedFolder);
  const { hostContext } = await openContext(ctx, input, t, folder);
  const token = await issue(
    ctx,
    {
      ...input,
      refOrigin,
      workspaceId: ctx.actor.workspaceId,
      memberId: ctx.actor.memberId,
      deviceSession: currentRequest().sessionId,
      folder,
      issued: Date.now(),
    },
    parent,
  );
  if (token.length > 65536)
    throw new CommandError("invalid_input", "Dev view metadata is too large.");
  return { viewId: token, hostContext };
}
