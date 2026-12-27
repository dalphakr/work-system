import { isUtf8 } from "node:buffer";
import { user } from "@work-system/db/schema/account";
import {
  pluginExtensionDefaults,
  plugins,
} from "@work-system/db/schema/plugins";
import { projects } from "@work-system/db/schema/projects";
import { editorResponse } from "@work-system/plugin-runtime";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  listLocalDocumentDropdownOptions,
  runLocalDocumentMetric,
  runLocalDocumentQuery,
} from "@work-system/protocol/doc-query";
import {
  pluginCommands as c,
  inlineAttachmentBytes,
} from "@work-system/protocol/plugins";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
  requireRole,
} from "../../registry.ts";
import { listReadableAttachmentPosts } from "../conversations/attachments.ts";
import {
  listProjectPluginCandidates,
  readProjectPluginSource,
} from "../projects/plugin-source.ts";
import { postedAttachmentMetadata } from "./attachment-scope.ts";
import {
  bindDev,
  bindDevice,
  call,
  closeView,
  finishWrite,
  host,
  localDocumentQuery,
  localFileScope,
  open,
  resolveProjectFile,
  resource,
  retireViews,
  selectFile,
  setEditing,
  verifiedView,
  verifyFileView,
  viewStatus,
} from "./bridge.ts";
import { createComment, listComments } from "./comments.ts";
import {
  assertRuntimeCaller,
  deviceRuntime,
  reportDeviceCatalog,
  setMemberSecrets,
} from "./device-runtime.ts";
import { browseDirectory, directorySource } from "./directory.ts";
import type { FileIndex } from "./file-index.ts";
import { fileTypeIcon, installationIcon } from "./file-type-icon.ts";
import { listCustomFiles, registered } from "./files.ts";
import { includedIndex, isBuiltin, isBuiltinName } from "./included.ts";
import { registerInputRequests } from "./input-requests.ts";
import { resolveLinks } from "./link-metadata.ts";
import { confirmLocalReferences } from "./local-references.ts";
import { issueMediaUrl } from "./media.ts";
import { mentionSearch } from "./mention-search.ts";
import { catalog } from "./package.ts";
import { uploadedSource } from "./package-upload.ts";
import { reserveThreadPrompt } from "./prompt-origin.ts";
import { provisionWorkspaceBuiltins } from "./provision.ts";
import {
  activatePluginRelease,
  addRelease,
  builtInReadOnly,
  checkName,
  declaredSource,
  history,
  installation,
  installed,
  item,
  listActiveFileTypes,
  lockPluginChanges,
  manager,
  missing,
  nextTypeOrder,
  notifyPluginManagers,
  releaseInfo,
  remove,
  savePreparationResult,
  setPluginRunOn,
  stageProjectRelease,
  updateEnv,
} from "./releases.ts";
import { addRemote, inspectRemote } from "./remote.ts";
import { refreshRemote } from "./remote-catalog.ts";
import {
  remoteDocumentEmbed,
  remoteDocumentLink,
  remoteFileReference,
} from "./remote-file-reference.ts";
import {
  complete,
  connect,
  connectionStatus,
  disconnect,
} from "./remote-oauth.ts";
import { registerRunTool } from "./run-tool.ts";
import {
  assertServerPluginRuntime,
  serverPluginCapabilityInfo,
  stopPlugin,
} from "./runtime.ts";
import { getSkills } from "./skills.ts";
import { getTemplate } from "./template.ts";
import { getToolCatalog } from "./tool-catalog.ts";
import { createResult, openWidget, readWidget } from "./widget-results.ts";
export interface ProjectSources {
  fileIndex?: FileIndex;
  candidates: typeof listProjectPluginCandidates;
  read: typeof readProjectPluginSource;
  includedDirectory?: string;
}
export function register(
  registry: Registry,
  sources: ProjectSources = {
    candidates: listProjectPluginCandidates,
    read: readProjectPluginSource,
  },
) {
  async function read(
    ctx: CommandContext,
    input: Exclude<z.output<typeof c.inspect.input>, { source: "remote" }>,
  ) {
    const source =
      "source" in input && input.source === "directory"
        ? await directorySource(input)
        : "uploadId" in input
          ? await uploadedSource(ctx, input.uploadId, input.packageHash)
          : await sources.read(ctx, {
              projectId: input.projectId,
              path: input.path,
            });
    if (
      "commitSha" in input &&
      input.commitSha &&
      input.commitSha !== source.commitSha
    )
      throw new CommandError(
        "revision_changed",
        "The project changed. Inspect the plugin again.",
        409,
      );
    const { metadata } = declaredSource(source);
    if (
      isBuiltinName(metadata.name) ||
      (await includedIndex(sources.includedDirectory)).packages.some(
        (p) => p.name === metadata.name,
      )
    )
      throw new CommandError(
        "name_taken",
        "This name is reserved for an Included package.",
        409,
      );
    return source;
  }
  registry.onMemberJoined(async (ctx) => {
    if (ctx.actor.role === "owner")
      await provisionWorkspaceBuiltins(ctx, sources.includedDirectory);
  });
  registry.register(c.deviceRuntime, (i, ctx) => deviceRuntime(ctx, i));
  registry.register(c.deviceCatalog, (i, ctx) => reportDeviceCatalog(ctx, i));
  registry.register(c.skills, (i, ctx) => getSkills(ctx, i));
  registry.register(c.memberSecrets, (i, ctx) => setMemberSecrets(ctx, i));
  registry.register(c.bindDeviceView, (i, ctx) => bindDevice(registry, ctx, i));
  registry.register(c.toolCatalog, (i, ctx) => getToolCatalog(ctx, i));
  registry.register(c.createResult, (input, ctx) => createResult(ctx, input));
  registry.register(c.getResult, (input, ctx) =>
    readWidget(registry, ctx, input),
  );
  registry.register(c.reserveThreadPrompt, (input, ctx) =>
    reserveThreadPrompt(registry, ctx, input),
  );
  registry.register(c.widget, (input, ctx) => openWidget(registry, ctx, input));
  registry.register(c.list, async (_, ctx) => ({
    plugins: (await installed(ctx))
      .filter((r) => r.plugin.enabled || manager(ctx, r.plugin))
      .map((r) => item(ctx, r.plugin, catalog.parse(r.catalog).metadata)),
    serverPlugins: await serverPluginCapabilityInfo(),
  }));
  registry.register(c.getMentionSource, async (input, ctx) => {
    const { searchTool } = await mentionSearch(
      registry,
      ctx,
      input,
      sources.fileIndex,
    );
    return { searchTool };
  });
  registry.register(c.searchMentions, async (input, ctx) => {
    const { items } = await mentionSearch(
      registry,
      ctx,
      input,
      sources.fileIndex,
    );
    return { items };
  });
  registry.register(c.connect, (input, ctx) => connect(ctx, input));
  registry.register(c.disconnect, (input, ctx) => disconnect(ctx, input));
  registry.register(c.completeConnection, (input, ctx) => complete(ctx, input));
  registry.register(c.get, async ({ pluginId }, ctx) => {
    const p = await refreshRemote(ctx, await installation(ctx, pluginId));
    const { catalog } = await releaseInfo(ctx, p);
    const releases = await history(ctx, p);
    const defaults =
      p.enabled && catalog.metadata.fileTypes.length
        ? (await listActiveFileTypes(ctx)).filter(
            (t) =>
              t.pluginId === p.id &&
              t.releaseId === p.activeReleaseId &&
              t.isDefault,
          )
        : [];
    const [addedByRow] = p.addedBy
      ? await ctx.db
          .select({ name: user.name })
          .from(user)
          .where(eq(user.id, p.addedBy))
      : [];
    const [projectRow] = p.projectId
      ? await ctx.db
          .select({ name: projects.name })
          .from(projects)
          .where(eq(projects.id, p.projectId))
      : [];
    return {
      ...item(ctx, p, catalog.metadata),
      addedByName: addedByRow?.name ?? null,
      addedAt: releases.at(-1)?.createdAt,
      projectId: p.projectId,
      projectName: projectRow?.name ?? null,
      projectPath: p.projectId ? p.path : null,
      serverPlugins: await serverPluginCapabilityInfo(),
      ...(p.projectId &&
        !isBuiltin(p) &&
        manager(ctx, p) &&
        p.prepareError && {
          prepareError: {
            code: p.prepareError.code,
            message: p.prepareError.message,
          },
        }),
      ...(p.sourceType === "remote" && { remoteUrl: p.path.split("?")[0] }),
      fileTypes: catalog.metadata.fileTypes.map((t) => ({
        ...t,
        isDefault: defaults.some(
          (d) => d.kind === t.kind && d.extension === t.extension,
        ),
      })),
      ...(catalog.metadata.requiresOAuth &&
        !ctx.actor.agentId && {
          connection: await connectionStatus(ctx, {
            key: p.id,
            pluginId: p.id,
            endpoint: p.path,
          }),
        }),
      tools: catalog.tools,
      skills: catalog.skills,
      releases:
        p.sourceType === "remote" || manager(ctx, p)
          ? releases
          : releases.filter((r) => r.id === p.activeReleaseId),
    };
  });
  registry.register(c.browse, () => browseDirectory());
  registry.register(c.listCandidates, async ({ projectId }, ctx) => ({
    paths: await sources.candidates(ctx, projectId),
  }));
  registry.register(c.inspect, async (input, ctx) => {
    if ("source" in input && input.source === "remote")
      return inspectRemote(ctx, input);
    const source = await read(ctx, input);
    const { metadata } = declaredSource(source);
    await checkName(ctx, metadata.name);
    return {
      ...metadata,
      source:
        source.projectId === null ? ("package" as const) : ("project" as const),
      packageHash: source.treeSha,
      projectId: source.projectId,
      path: source.path,
      commitSha: source.commitSha,
    };
  });
  registry.register(c.add, async (input, ctx) =>
    "source" in input && input.source === "remote"
      ? addRemote(ctx, input)
      : addRelease(
          ctx,
          await read(ctx, input),
          input.env,
          undefined,
          input.runOn,
        ),
  );
  registry.register(c.updates, async ({ pluginId, uploadId }, ctx) => {
    const p = await installation(ctx, pluginId, { manage: true, lock: true });
    if (isBuiltin(p)) throw builtInReadOnly();
    if (uploadId) {
      if (p.projectId || p.sourceType === "remote")
        throw new CommandError(
          "invalid_input",
          "This installation does not use uploaded packages.",
        );
      const source = await uploadedSource(ctx, uploadId);
      return stageProjectRelease(ctx, p.id, { ...source, path: p.path });
    }
    if (!p.projectId)
      throw new CommandError(
        "update_unavailable",
        "This package has no project source.",
        409,
      );
    const staged = await stageProjectRelease(
      ctx,
      p.id,
      await read(ctx, { projectId: p.projectId, path: p.path }),
    );
    await savePreparationResult(ctx, p, null, staged.changed);
    return staged;
  });
  registry.register(c.activate, ({ pluginId, releaseId }, ctx) =>
    activatePluginRelease(ctx, pluginId, releaseId),
  );
  registry.register(c.enabled, async ({ pluginId, enabled }, ctx) => {
    await lockPluginChanges(ctx);
    const p = await installation(ctx, pluginId, { manage: true, lock: true });
    if (isBuiltin(p)) throw builtInReadOnly();
    if (!enabled) await retireViews(ctx, p.id);
    const types = (await releaseInfo(ctx, p)).catalog.metadata.fileTypes;
    await ctx.db
      .update(plugins)
      .set({
        enabled,
        typeOrder: await nextTypeOrder(
          ctx,
          p,
          p.enabled ? types : [],
          enabled ? types : [],
        ),
      })
      .where(eq(plugins.id, p.id));
    await stopPlugin(p.id);
    await ctx.emit("plugin.changed", { pluginId: p.id }, { type: "workspace" });
    return item(
      ctx,
      { ...p, enabled },
      (await releaseInfo(ctx, p)).catalog.metadata,
    );
  });
  registry.register(c.setRunOn, async ({ pluginId, runOn, env }, ctx) => {
    const updated = await setPluginRunOn(ctx, pluginId, runOn, env);
    await retireViews(ctx, updated.id);
    return updated;
  });
  registry.register(c.secrets, async ({ pluginId, env }, ctx) => {
    const p = await installation(ctx, pluginId, { manage: true, lock: true });
    if (isBuiltin(p)) throw builtInReadOnly();
    await updateEnv(ctx, p, env);
    await notifyPluginManagers(ctx, p);
    return { ok: true as const };
  });
  registry.register(c.restart, async ({ pluginId }, ctx) => {
    const p = await installation(ctx, pluginId, { manage: true, lock: true });
    if (isBuiltin(p)) throw builtInReadOnly();
    if (p.executionLocation === "device")
      throw new CommandError(
        "device_required",
        "Restart the plugin on this device.",
        409,
      );
    if (
      p.sourceType !== "remote" &&
      p.executionLocation === "server" &&
      (await releaseInfo(ctx, p)).catalog.metadata.runOn !== null
    )
      await assertServerPluginRuntime();
    await stopPlugin(p.id);
    await notifyPluginManagers(ctx, p);
    return { ok: true as const };
  });
  registry.register(c.remove, async ({ pluginId }, ctx) => {
    await lockPluginChanges(ctx);
    const p = await installation(ctx, pluginId, { manage: true, lock: true });
    if (isBuiltin(p)) throw builtInReadOnly();
    await retireViews(ctx, p.id);
    await remove(ctx, p);
    return { ok: true as const };
  });
  registry.register(c.bindDevView, (input, ctx) =>
    bindDev(registry, ctx, input),
  );
  registry.register(c.commentsList, (input, ctx) =>
    listComments(registry, ctx, input),
  );
  registry.register(c.commentsCreate, (input, ctx) =>
    createComment(registry, ctx, input),
  );
  registry.register(c.mediaUrl, ({ viewId, uri }, ctx) =>
    issueMediaUrl(registry, ctx, viewId, uri),
  );
  registry.register(c.selectFile, (input, ctx) =>
    selectFile(registry, ctx, input),
  );
  registry.register(c.installationIcon, (input, ctx) =>
    installationIcon(ctx, input),
  );
  registry.register(c.fileTypeIcon, (input, ctx) =>
    fileTypeIcon(registry, ctx, input),
  );
  async function resolveEmbed(
    { viewId, markdown }: { viewId: string; markdown: string },
    ctx: CommandContext,
  ) {
    const parent = await verifiedView(registry, ctx, viewId);
    const resolved = await remoteFileReference(registry, ctx, parent, markdown);
    await verifiedView(registry, ctx, viewId);
    return resolved;
  }
  registry.register(
    c.resolveDocumentLink,
    async ({ viewId, markdown }, ctx) => {
      const parent = await verifiedView(registry, ctx, viewId);
      const result = await remoteDocumentLink(registry, ctx, parent, markdown);
      await verifiedView(registry, ctx, viewId);
      return result;
    },
  );
  registry.register(c.resolveRemoteFileEmbed, resolveEmbed);
  registry.register(
    c.resolveRemoteDocumentEmbed,
    async ({ viewId, markdown }, ctx) => {
      const parent = await verifiedView(registry, ctx, viewId);
      const result = await remoteDocumentEmbed(registry, ctx, parent, markdown);
      await verifiedView(registry, ctx, viewId);
      return result;
    },
  );
  registry.register(c.resolveRemoteFolderEmbed, async (input, ctx) => {
    const { remoteFileEmbed, ...target } = await resolveEmbed(input, ctx);
    const { kind, ...remoteFolderEmbed } = remoteFileEmbed;
    if (kind !== "folder") throw missing();
    return { ...target, remoteFolderEmbed };
  });
  registry.register(c.resolveProjectFile, (input, ctx) =>
    resolveProjectFile(registry, ctx, input),
  );
  registry.register(
    c.resolveAttachment,
    async ({ attachmentId, includeSmallText }, ctx) => {
      const file = await postedAttachmentMetadata(registry, ctx, attachmentId);
      const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
      if (!extension) return { viewer: null };
      const handler = (await listActiveFileTypes(ctx)).find(
        (type) =>
          type.kind === "file" &&
          type.extension === extension &&
          type.isDefault,
      );
      if (handler)
        return {
          viewer: {
            pluginId: handler.pluginId,
            releaseId: handler.releaseId,
            preview: handler.preview,
          },
        };
      if (
        includeSmallText &&
        extension === "txt" &&
        file.size <= inlineAttachmentBytes
      ) {
        const read = conversationCommands.download;
        const { data } = read.output.parse(
          await registered(
            registry,
            read.name,
            { id: attachmentId, offset: 0 },
            ctx,
          ),
        );
        const bytes = Buffer.from(data, "base64");
        if (bytes.length === file.size && isUtf8(bytes)) {
          const text = new TextDecoder().decode(bytes);
          if (!text.slice(0, 8192).includes("\0")) {
            if (!(await listReadableAttachmentPosts(ctx, attachmentId)).length)
              throw missing();
            return { viewer: null, opening: { file, text } };
          }
        }
      }
      return { viewer: null };
    },
  );
  registry.register(c.viewStatus, ({ viewId }, ctx) =>
    viewStatus(registry, ctx, viewId),
  );
  registry.register(c.finishWrite, ({ viewId, writeId }, ctx) =>
    finishWrite(ctx, viewId, writeId),
  );
  registry.register(c.setEditing, (input, ctx) =>
    setEditing(registry, ctx, input),
  );
  registry.register(listLocalDocumentDropdownOptions, async (input, ctx) =>
    listLocalDocumentDropdownOptions.output.parse(
      await localDocumentQuery(registry, ctx, input),
    ),
  );
  registry.register(runLocalDocumentMetric, async (input, ctx) =>
    runLocalDocumentMetric.output.parse(
      await localDocumentQuery(registry, ctx, input),
    ),
  );
  registry.register(runLocalDocumentQuery, async (input, ctx) =>
    runLocalDocumentQuery.output.parse(
      await localDocumentQuery(registry, ctx, input),
    ),
  );
  registry.register(c.localFileScope, (input, ctx) =>
    localFileScope(registry, ctx, input),
  );
  registry.register(c.confirmLocalReferences, async (input, ctx) => {
    assertRuntimeCaller(ctx, input);
    return confirmLocalReferences(
      registry,
      ctx,
      await verifiedView(registry, ctx, input.viewId),
      input,
    );
  });
  registry.register(c.verifyView, (input, ctx) =>
    verifyFileView(registry, ctx, input),
  );
  registry.register(c.closeView, ({ viewId }, ctx) => closeView(viewId, ctx));
  registry.register(c.open, async ({ cachedEditor, ...input }, ctx) =>
    editorResponse(await open(registry, ctx, input), cachedEditor),
  );
  registerRunTool(registry);
  registerInputRequests(registry);
  registry.register(c.callTool, ({ viewId, name, arguments: args }, ctx) =>
    call(registry, ctx, viewId, name, args),
  );
  registry.register(c.readResource, ({ viewId, uri }, ctx) =>
    resource(registry, ctx, viewId, uri),
  );
  registry.register(c.hostCommand, ({ viewId, name, input }, ctx) =>
    host(registry, ctx, viewId, name, input, sources.fileIndex),
  );
  registry.register(c.resolveLinks, (input, ctx) =>
    resolveLinks(registry, ctx, input, sources.fileIndex),
  );
  registry.register(c.getTemplate, (input, ctx) => getTemplate(ctx, input));
  registry.register(c.listFiles, ({ extension, kind }, ctx) =>
    listCustomFiles(ctx, { extension, kind }, sources.fileIndex),
  );
  registry.register(
    c.defaultExtension,
    async ({ extension, kind, pluginId }, ctx) => {
      requireRole(ctx.actor, "owner", "admin");
      await lockPluginChanges(ctx);
      const p = await installation(ctx, pluginId);
      if (
        !(await listActiveFileTypes(ctx)).some(
          (f) =>
            f.pluginId === p.id && f.extension === extension && f.kind === kind,
        )
      )
        throw new CommandError(
          "invalid_input",
          "Choose an enabled plugin for this file type.",
        );
      const values = {
        workspaceId: ctx.actor.workspaceId,
        extension,
        kind,
        pluginId: p.id,
      };
      await ctx.db
        .insert(pluginExtensionDefaults)
        .values(values)
        .onConflictDoUpdate({
          target: [
            pluginExtensionDefaults.workspaceId,
            pluginExtensionDefaults.extension,
            pluginExtensionDefaults.kind,
          ],
          set: { pluginId: p.id },
        });
      await ctx.emit(
        "plugin.changed",
        { pluginId: p.id, defaultForExtension: { extension, kind } },
        { type: "workspace" },
      );
      return { ok: true as const };
    },
  );
}
