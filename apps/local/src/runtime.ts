import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  aiModelCommands,
  officialAgentProvider,
} from "@work-system/protocol/ai-model";
import { dataBranchCommands } from "@work-system/protocol/data-branches";
import { getGitCredential } from "@work-system/protocol/git-credential";
import { localRepoEvents } from "@work-system/protocol/local-repo-events";
import { catalogDevice, pluginCommands } from "@work-system/protocol/plugins";
import { reservePrivatePullPublication } from "@work-system/protocol/private-pull-publication";
import { projectCommands, pullCommands } from "@work-system/protocol/projects";
import { z } from "zod";
import {
  hasAgentPreferences,
  importNativeAgents,
  legacyAgentData,
  legacyConnections,
} from "./agent-registrations.ts";
import { Agents } from "./agents.ts";
import { ConversationCache } from "./conversation-cache.ts";
import {
  applyDeviceChanges,
  getDeviceApplyReceipt,
} from "./device-data-apply.ts";
import { deviceDataChanges } from "./device-data-changes.ts";
import { deviceApplyConflict } from "./device-data-conflicts.ts";
import { moveDeviceData } from "./device-data-move.ts";
import { uploadDataPull } from "./device-data-upload.ts";
import { fileExportCommand, verifyProjectFileAccess } from "./file-access.ts";
import { LocalError } from "./http.ts";
import { cloneProgress, lifetime } from "./lifetime.ts";
import { ChatGPTPlan } from "./models/chatgpt-plan.ts";
import { PersonalModels, toolSupport } from "./models/personal.ts";
import { PersonalTranscription } from "./models/transcription.ts";
import {
  recoverAssetWrites,
  resetAssetSession,
  retirePrepared,
} from "./plugins/asset-journal.ts";
import {
  createCustomFile,
  customFileLocations,
} from "./plugins/custom-file.ts";
import { DevPlugins } from "./plugins/dev-views.ts";
import { DeviceCache, type WrappingKey } from "./plugins/device-cache.ts";
import { DeviceSource } from "./plugins/device-source.ts";
import { DeviceTools } from "./plugins/device-tools.ts";
import {
  listDocumentDropdownOptions,
  runDocumentMetric,
  runDocumentQuery,
} from "./plugins/document-query.ts";
import { PluginFileScope, resourceRequest } from "./plugins/file-scope.ts";
import { PluginFiles } from "./plugins/files.ts";
import { PluginMedia } from "./plugins/media.ts";
import { PluginSkillCache } from "./plugins/skill-cache.ts";
import { LocalProjectEvents, ProjectFolderWatch } from "./project-events.ts";
import { id, Projects, store } from "./projects.ts";
import { RealtimeEventStream } from "./realtime-events.ts";
import {
  abortRegistrationMigration,
  bindDirectory,
  countLocalWork,
  finalizeRegistrationMigration,
  listDataBranches,
  prepareRegistrationMigration,
  registrationKey,
  removeIfUnchanged,
  workCounts,
} from "./registration-work.ts";
import { listRunChanges } from "./run-data-read.ts";
import { runLocation } from "./run-location.ts";
import { getRunRowLog } from "./run-row-log.ts";
import {
  extractFolderExtensions,
  SqliteSidecarExcludes,
} from "./sqlite-sidecar-exclude.ts";
import { PrivateSync } from "./sync.ts";
import { workspaceNameInput } from "./workspace-folder.ts";

const commands = new Set([
  localRepoEvents.name,
  "local.customFile.locations",
  "local.customFile.listByExtension",
  "local.customFile.sqliteQuery",
  "local.customFile.sqliteExec",
  "local.customFile.sqliteStamp",
  "local.customFile.create",
  "local.connectFolder",
  "local.disconnectFolder",
  "local.getStatus",
  "local.revealFolder",
  "local.getFileDiff",
  "local.getPullDiff",
  "local.getDiff",
  "local.setCurrentIssue",
  "local.clearCurrentIssue",
  "local.cleanupMerged",
  "local.getBaseMerge",
  "local.startBaseMerge",
  "local.abortBaseMerge",
  "local.completeBaseMerge",
  "local.readBaseMergeFile",
  "local.writeResolution",
  "local.commitAndPush",
  "local.preparePullCommit",
  "local.pushPullCommit",
  "local.preparePrivatePullCommit",
  "local.pushPrivatePullCommit",
  "local.files.listTree",
  "local.files.checkIgnored",
  "local.files.read",
  "local.saveImage",
  "local.files.readBundle",
  "local.files.info",
  "local.files.pathInfo",
  "local.files.chunk",
  "local.files.create",
  fileExportCommand,
  "local.files.copyAttachment",
  "local.files.write",
  "local.files.mkdir",
  "local.files.itemCount",
  "local.files.move",
  "local.files.trash",
  "local.files.restore",
  "local.files.discard",
  "local.files.reveal",
  "local.files.open",
]);
function dataSubmission(name: string) {
  switch (name) {
    case "local.data.move":
      return moveDeviceData;
    case "local.data.apply":
      return applyDeviceChanges;
    case "local.data.getRunRowLog":
      return getRunRowLog;
    case "local.data.getApplyReceipt":
      return getDeviceApplyReceipt;
    case "local.data.upload":
      return uploadDataPull;
    case "local.data.getApplyConflict":
    case "local.data.resolveApplyConflict":
      return deviceApplyConflict.bind(null, name);
  }
}

function documentReader(name: string) {
  switch (name) {
    case "local.plugin.runDocumentQuery":
      return runDocumentQuery;
    case "local.plugin.listDocumentDropdownOptions":
      return listDocumentDropdownOptions;
    case "local.plugin.runDocumentMetric":
      return runDocumentMetric;
  }
}

export class Runtime {
  private readonly projectEvents = new LocalProjectEvents();
  private readonly transcription = new PersonalTranscription();
  private readonly folderWatches = new Map<string, ProjectFolderWatch>();
  private readonly projectRenameRequests = new Map<string, symbol>();
  private writerLease?: DatabaseSync;
  private gatewayOrigin?: string;
  private pluginFiles?: PluginFiles;
  private exportScope?: PluginFileScope;
  private documentQuery?: (
    input: unknown,
    read: NonNullable<ReturnType<typeof documentReader>>,
  ) => Promise<unknown>;
  private devPlugins?: DevPlugins;
  private deviceTools?: DeviceTools;
  private pluginSkills?: PluginSkillCache;
  private pluginMedia?: PluginMedia;
  private sqliteExcludes?: SqliteSidecarExcludes;
  private readonly deviceVault?: WrappingKey;
  constructor(gatewayOrigin?: string, deviceVault?: WrappingKey) {
    this.deviceVault = deviceVault;
    this.gatewayOrigin = gatewayOrigin;
  }
  async serveMedia(id: string, req: IncomingMessage, res: ServerResponse) {
    const media = this.pluginMedia;
    if (!media)
      throw new LocalError("forbidden", "No active desktop session.", 403);
    await lifetime.run(this.controller.signal, () => media.serve(id, req, res));
  }
  private workspaceId?: string;
  projects?: Projects;
  models?: PersonalModels;
  agents?: Agents;
  sync?: PrivateSync;
  clones = new Map<string, { controller: AbortController; percent: number }>();
  controller = new AbortController();
  private stopLocal() {
    this.controller.abort(
      new LocalError("session_closed", "The desktop session has ended.", 401),
    );
    this.projectEvents.close();
    for (const watch of this.folderWatches.values()) watch.close();
    this.folderWatches.clear();
    this.devPlugins?.shutdown();
    this.pluginMedia?.close();
    if (this.projects) retirePrepared(this.projects);
    this.models?.close();
  }
  private watchFolder(projectId: string, connected: boolean) {
    this.folderWatches.get(projectId)?.close();
    this.folderWatches.delete(projectId);
    if (connected && this.projects && !this.controller.signal.aborted) {
      const watch = new ProjectFolderWatch(
        this.projects,
        this.projectEvents,
        projectId,
      );
      this.folderWatches.set(projectId, watch);
      return watch.ready;
    }
  }

  private async refreshHarnessProject(projectId: string) {
    const { projects, sync, agents } = this;
    if (!projects || !sync || !agents) return;
    const request = Symbol();
    this.projectRenameRequests.set(projectId, request);
    try {
      const { m } = await projects.resolve(projectId);
      const signal = this.controller.signal;
      const project = projectCommands.get.output
        .pick({ id: true, name: true, repository: true })
        .parse(
          await sync.post(projectCommands.get.name, { projectId }, signal),
        );
      const task = this.pending.then(async () => {
        signal.throwIfAborted();
        const current = await projects
          .resolve(projectId)
          .catch(() => undefined);
        if (
          this.projectRenameRequests.get(projectId) !== request ||
          !current ||
          current.m.root !== m.root ||
          current.m.repository !== m.repository ||
          project.id !== projectId ||
          project.repository.toLowerCase() !== m.repository.toLowerCase() ||
          current.m.name === project.name
        )
          return false;
        await store(projects.mappingFile(projectId), {
          ...current.m,
          name: project.name,
        });
        return true;
      });
      this.pending = task.catch(() => {});
      if (await task) {
        this.projectEvents.emit("local.agent.projectStatusChanged", projectId);
        await agents.harnessProjects.syncLinked(projectId);
      }
    } finally {
      if (this.projectRenameRequests.get(projectId) === request)
        this.projectRenameRequests.delete(projectId);
    }
  }

  private syncSqliteExcludes() {
    const excludes = this.sqliteExcludes;
    if (!excludes) return Promise.resolve({ synced: false });
    return lifetime.run(this.controller.signal, () => excludes.sync());
  }
  async shutdown() {
    if (this.controller.signal.aborted) return;
    this.stopLocal();
    this.agents?.close(false);
    try {
      await this.cloning;
      await this.pending;
      await this.sqliteExcludes?.drain();
      await this.sync?.finishSessions();
    } finally {
      this.agents?.store.db.close();
      this.writerLease?.close();
    }
  }
  close() {
    if (this.controller.signal.aborted) return;
    this.stopLocal();
    this.sync?.close();
    this.agents?.close();
    this.writerLease?.close();
  }
  pending: Promise<unknown> = Promise.resolve();
  private cloning: Promise<unknown> = Promise.resolve();
  async parent(input: unknown) {
    this.controller.signal.throwIfAborted();
    const message = z
      .discriminatedUnion("type", [
        z.object({
          type: z.literal("bind"),
          documentDevice: catalogDevice.optional(),
          accountId: id,
          workspaceId: id.optional(),
          workspaceName: workspaceNameInput.optional(),
          legacyUnique: z.boolean().default(false),
          serverOrigin: z.url(),
          sessionCookie: z
            .string()
            .min(1)
            .max(16000)
            .regex(/^[^\r\n]+$/)
            .optional(),
        }),
        legacyAgentData.extend({
          type: z.literal("importLegacyAgentRegistrations"),
          key: registrationKey,
          legacyAgentImport: legacyConnections,
        }),
        z.object({
          type: z.literal("countLocalWork"),
          key: registrationKey,
          legacyUnique: z.boolean().default(false),
        }),
        z.object({
          type: z.literal("removeIfUnchanged"),
          key: registrationKey,
          legacyUnique: z.boolean().default(false),
          expectedCounts: workCounts,
        }),
        z.object({
          type: z.literal("prepareRegistrationMigration"),
          oldKey: registrationKey,
          newOrigin: z.url(),
          legacyUnique: z.boolean().default(false),
          migrationId: z.string().min(1).max(128),
        }),
        z.object({
          type: z.literal("finalizeRegistrationMigration"),
          oldKey: registrationKey,
          newOrigin: z.url(),
          legacyUnique: z.boolean().default(false),
          migrationId: z.string().min(1).max(128),
        }),
        z.object({
          type: z.literal("abortRegistrationMigration"),
          oldKey: registrationKey,
          newOrigin: z.url(),
          migrationId: z.string().min(1).max(128),
        }),
        z.object({ type: z.literal("folder"), path: z.string().min(1) }),
        z.strictObject({
          type: z.enum(["codexExecutable", "claudeExecutable"]),
          requestId: z.string().min(1).max(200).optional(),
          path: z.string().min(1),
        }),
      ])
      .parse(input);
    if (message.type === "importLegacyAgentRegistrations") {
      const a = this.agents;
      if (
        !a ||
        !this.workspaceId ||
        a.serverOrigin !== message.key.origin ||
        this.workspaceId !== message.key.workspaceId ||
        a.ownerId !== message.key.memberId
      )
        throw new LocalError(
          "wrong_registration",
          "The native registration has changed.",
          403,
        );
      const connections = {
        codex: a.connection("codex"),
        claude: a.connection("claude"),
      };
      if (
        connections.codex !== message.legacyAgentImport.codex ||
        connections.claude !== message.legacyAgentImport.claude
      )
        throw new LocalError(
          "invalid_connection",
          "The previous device connection does not match.",
          403,
        );
      return a.store.transaction(() =>
        importNativeAgents(a.store.db, message, connections),
      );
    }
    if (message.type === "countLocalWork")
      return countLocalWork(message.key, message.legacyUnique);
    if (message.type === "removeIfUnchanged")
      return removeIfUnchanged(
        message.key,
        message.legacyUnique,
        message.expectedCounts,
      );
    if (message.type === "prepareRegistrationMigration")
      return prepareRegistrationMigration(
        message.oldKey,
        message.newOrigin,
        message.legacyUnique,
        message.migrationId,
      );
    if (message.type === "finalizeRegistrationMigration")
      return finalizeRegistrationMigration(
        message.oldKey,
        message.newOrigin,
        message.legacyUnique,
        message.migrationId,
      );
    if (message.type === "abortRegistrationMigration")
      return abortRegistrationMigration(
        message.oldKey,
        message.newOrigin,
        message.migrationId,
      );
    if (message.type === "bind") {
      if (this.projects)
        throw new LocalError(
          "already_bound",
          "Restart before switching accounts.",
        );
      const server = new URL(message.serverOrigin);
      if (
        !["http:", "https:"].includes(server.protocol) ||
        server.origin !== message.serverOrigin
      )
        throw new LocalError(
          "invalid_server",
          "Expected the workspace server origin.",
        );
      const storage = bindDirectory(
        server.origin,
        message.accountId,
        message.workspaceId,
        message.legacyUnique,
      );
      this.workspaceId = message.workspaceId;
      this.writerLease = storage.lock;
      try {
        this.projects = new Projects(
          storage.dir,
          (mapping, write) => {
            const sync = this.sync;
            if (!sync)
              throw new LocalError(
                "forbidden",
                "Sign in to this desktop registration.",
                403,
              );
            const timeout = AbortSignal.timeout(5000);
            const signal = AbortSignal.any([this.controller.signal, timeout]);
            return verifyProjectFileAccess(
              (n, p) => sync.post(n, p, signal),
              message.accountId,
              message.workspaceId,
              mapping,
              write,
            );
          },
          (projectId, excludeRunId) =>
            this.agents?.unfinishedProjectRunCount(projectId, excludeRunId) ??
            0,
          async (source, command, input) => {
            if (source === "local" && this.agents)
              return this.agents.command(`local.agent.${command}`, input);
            if (source === "remote" && this.sync)
              return this.sync.post(
                command,
                input,
                AbortSignal.any([
                  this.controller.signal,
                  AbortSignal.timeout(30000),
                ]),
              );
            throw new LocalError(
              "account_required",
              "Sign in to this desktop registration.",
              401,
            );
          },
          async (projectId, author) => {
            const sync = this.sync;
            const agents = this.agents;
            if (!sync || !agents)
              throw new LocalError(
                "account_required",
                "Sign in to this desktop registration.",
                401,
              );
            return getGitCredential.output.parse(
              await sync.post(
                getGitCredential.name,
                {
                  projectId,
                  author,
                  ...agents.store.sessions.delivery.catalogDevice(),
                },
                AbortSignal.any([
                  this.controller.signal,
                  AbortSignal.timeout(20000),
                ]),
              ),
            );
          },
          async (projectId, threadId, branch, selection) => {
            const { sync, agents } = this;
            if (!sync || !agents)
              throw new LocalError(
                "account_required",
                "Sign in to this desktop registration.",
                401,
              );
            return reservePrivatePullPublication.output.parse(
              await sync.post(
                reservePrivatePullPublication.name,
                {
                  projectId,
                  threadId,
                  branch,
                  ...selection,
                  ...agents.store.sessions.delivery.catalogDevice(),
                },
                AbortSignal.any([
                  this.controller.signal,
                  AbortSignal.timeout(30000),
                ]),
              ),
            );
          },
        );
        await resetAssetSession(this.projects);
        for (const { projectId } of await this.projects
          .listMappings()
          .catch(() => []))
          this.watchFolder(projectId, true);

        this.agents = new Agents(
          this.projects,
          server.origin,
          message.accountId,
          message.workspaceId,
          message.workspaceName,
          (projectId) =>
            this.projectEvents.emit(
              "local.agent.projectStatusChanged",
              projectId,
            ),
        );
        const models = new PersonalModels(
          this.projects.dir,
          this.controller.signal,
          this.agents.executables,
        );
        this.models = models;
        this.agents.chatGPTPlan = new ChatGPTPlan(
          storage.dir,
          this.controller.signal,
        );
        const personalModels = this.models;
        this.agents.piCatalog = (id) => personalModels.piCatalog(id);
        this.agents.piConnection = (id, model) =>
          personalModels.piConnection(id, model);
        this.agents.nativeSync = !!message.sessionCookie;
        // 03 MG-08.5: merge cleanups wait for the project's Agent runs (04 7-9).
        const projects = this.projects;
        const runDeferredCleanups = (projectId: string) =>
          void projects.runDeferredCleanups(projectId).catch(() => {});
        this.agents.runEnded = runDeferredCleanups;
        for (const { projectId } of await projects
          .listMappings()
          .catch(() => []))
          runDeferredCleanups(projectId);
        if (message.sessionCookie)
          this.sync = new PrivateSync(
            this.agents.store,
            server.origin,
            message.accountId,
            message.sessionCookie,
            message.workspaceId,
          );
        const transport = this.sync;
        if (transport) {
          const agents = this.agents;
          const bindingSignal = this.controller.signal;
          agents.directModel = async (harness, aiModelId, modelId, effort) => {
            const cmd = aiModelCommands.list;
            const list = cmd.output.parse(
              await transport.post(cmd.name, {}, bindingSignal),
            );
            bindingSignal.throwIfAborted();
            const row = list.models.find(
              (row) => row.id === aiModelId && row.ownerId === agents.ownerId,
            );
            if (row?.method === "subscription") return undefined;
            const picked = row?.models.find(
              (m) => m.modelId === modelId && m.enabled,
            );
            if (
              !row ||
              !picked ||
              !officialAgentProvider(harness, row.provider) ||
              (effort && !picked.efforts?.includes(effort))
            )
              throw new LocalError(
                "model_unavailable",
                "Choose an enabled model for this harness.",
                409,
              );
            const credential = await models.read(row);
            if (!credential)
              throw new LocalError(
                "not_connected",
                "Needs credentials on this device.",
                409,
              );
            if (
              row.method === "local_llm" &&
              !(
                await toolSupport(credential, [picked.modelId], bindingSignal)
              ).has(picked.modelId)
            )
              throw new LocalError(
                "model_unavailable",
                "This model doesn't support tool calls.",
                409,
              );
            bindingSignal.throwIfAborted();
            return {
              credential,
              modelIds: row.models
                .filter((m) => m.enabled)
                .map((m) => m.modelId),
            };
          };
          transport.onWorkspaceName = (name) =>
            agents.rememberWorkspaceName(name);
          agents.reservePluginPrompt = (input) =>
            transport.post(
              pluginCommands.reserveThreadPrompt.name,
              input,
              AbortSignal.any([
                this.controller.signal,
                AbortSignal.timeout(5000),
              ]),
            );
          const cache = new DeviceCache(
            agents.store.db,
            agents.store.sessions.delivery.deviceId,
            this.deviceVault,
          );
          transport.deviceCache = cache;
          agents.hasDeviceTools = () => cache.hasTools();
          const deviceTools = new DeviceTools({
            cache,
            db: agents.store.db,
            dir: this.projects.dir,
            source: new DeviceSource(transport, this.controller.signal),
            signal: this.controller.signal,
          });
          this.deviceTools = deviceTools;
          const skillCache = new PluginSkillCache(
            join(this.projects.dir, "plugin-skills"),
            (cachedReleaseIds) =>
              transport.post(
                pluginCommands.skills.name,
                {
                  ...agents.store.sessions.delivery.catalogDevice(),
                  cachedReleaseIds,
                },
                AbortSignal.any([
                  this.controller.signal,
                  AbortSignal.timeout(30000),
                ]),
              ),
          );
          this.pluginSkills = skillCache;
          agents.pluginSkills = () => skillCache.sync();
          const dataWorkspace = message.workspaceId;
          agents.actionAccess = {
            ...transport.actions,
            ...(dataWorkspace && {
              listChanges: (thread, input, signal, mode) =>
                listRunChanges(
                  agents.store,
                  agents.projects,
                  message.accountId,
                  dataWorkspace,
                  thread,
                  input,
                  transport.actions.human,
                  AbortSignal.any([signal, this.controller.signal]),
                  mode,
                ),
              dataRegistration: {
                memberId: message.accountId,
                workspaceId: dataWorkspace,
              },
            }),
            deviceTools,
            // The local folder and Git tools run the same local commands as
            // the desktop screens (04 9-7).
            ...(dataWorkspace && {
              settings: {
                connection: (harness) => agents.connection(harness),
                command: async (name, input) => {
                  const requireDevice = () => {
                    if (this.agents !== agents)
                      throw new LocalError(
                        "wrong_account",
                        "The desktop registration changed.",
                        403,
                      );
                  };
                  requireDevice();
                  const result = await this.command(name, {
                    ...input,
                    expectedWorkspaceId: dataWorkspace,
                    expectedMemberId: message.accountId,
                  });
                  requireDevice();
                  return result;
                },
              },
            }),
            repo: (name, input, options) => this.command(name, input, options),
            location: (thread) =>
              runLocation(thread, {
                workspaceId: agents.workspaceId,
                workspaceName: agents.workspaceName,
                projects: agents.projects,
                sessionCache: agents.cache?.dir,
              }),
            cache: {
              status: () => agents.command("local.agent.cacheStatus", {}),
              clear: () => agents.command("local.agent.cacheClear", {}),
              setChosenChannels: (input) =>
                agents.command("local.agent.cacheSetChosenChannels", input),
            },
          };
          transport.queue = {
            isActive: (id) => agents.busy(id),
            start: (t, r) =>
              agents.startQueued(t, r, (n, p) => transport.post(n, p)),
          };
          const scope = new PluginFileScope(
            this.projects,
            message.accountId,
            (name, input, signal) => transport.post(name, input, signal),
            this.controller.signal,
            message.documentDevice && message.workspaceId
              ? {
                  workspaceId: message.workspaceId,
                  device: message.documentDevice,
                }
              : undefined,
          );
          this.exportScope = scope;
          this.pluginFiles = new PluginFiles(
            scope,
            agents.store.sessions.delivery.catalogDevice(),
          );
          this.devPlugins = new DevPlugins(
            agents.store.db,
            scope,
            message.workspaceId,
            agents.store.sessions.delivery.deviceId,
            (id) => {
              this.pluginFiles?.close(id);
              this.pluginMedia?.close(id);
            },
            {
              tools: deviceTools,
              deviceKey:
                agents.store.sessions.delivery.catalogDevice().deviceKey,
              onFileTypesChanged: () => {
                void this.syncSqliteExcludes().catch(() => {});
              },
            },
          );
          const files = this.pluginFiles;
          this.documentQuery = (input, read) =>
            read(input, files, scope, agents.store);
          agents.devWidgets = this.devPlugins.widgets;
          const registry = this.devPlugins.registry;
          this.sqliteExcludes = new SqliteSidecarExcludes({
            projects: this.projects,
            post: (name, input, signal) => transport.post(name, input, signal),
            devExtensions: () =>
              Array.from(registry.entries.values()).flatMap((entry) =>
                entry.item ? extractFolderExtensions(entry.item.fileTypes) : [],
              ),
            signal: this.controller.signal,
          });
          void this.syncSqliteExcludes().catch(() => {});
          agents.toolOffer = () =>
            transport.toolOffer(
              new Set(
                Array.from(registry.entries.values()).flatMap((r) =>
                  r.item ? [r.item.name] : [],
                ),
              ),
              deviceTools,
            );
          if (this.gatewayOrigin)
            this.pluginMedia = new PluginMedia(scope, this.gatewayOrigin);
        }
        if (transport) {
          const agents = this.agents;
          const sessionCache = new ConversationCache(
            this.projects.dir,
            message.accountId,
            (name, input) => transport.post(name, input),
            message.workspaceId,
            agents.store.db,
          );
          const startStream = message.sessionCookie
            ? () =>
                new RealtimeEventStream({
                  origin: server.origin,
                  cookie: message.sessionCookie as string,
                  getCursor: () => sessionCache.getCursor(),
                  onOpen: () => {
                    agents.scheduleCacheRefresh(0);
                    void agents.projects
                      .listMappings()
                      .then((mappings) =>
                        Promise.allSettled(
                          mappings.map(({ projectId }) =>
                            this.refreshHarnessProject(projectId),
                          ),
                        ),
                      )
                      .catch(() => {});
                  },
                  onEvent: (event) => {
                    if (event.type === "projects.updated") {
                      const { projectId } = z
                        .object({ projectId: id })
                        .parse(event.payload);
                      void this.refreshHarnessProject(projectId).catch(
                        () => {},
                      );
                    }
                    if (sessionCache.isRelevantEvent(event)) {
                      agents.scheduleCacheRefresh(150);
                    }
                  },
                  onUnauthorized: () => {
                    void sessionCache.clearForSignOut().catch(() => {});
                  },
                })
            : undefined;
          agents.attachCache(sessionCache, startStream);
        }
        return {
          bound: true,
          ...(this.workspaceId &&
            !hasAgentPreferences(this.agents.store.db) && {
              legacyAgentImport: {
                codex: this.agents.connection("codex"),
                claude: this.agents.connection("claude"),
              },
            }),
        };
      } catch (e) {
        this.close();
        throw e;
      }
    }
    const projects = this.bound();
    if (message.type === "folder") return projects.grant(message.path);
    // Only the account-bound parent pipe receives the native picker result.
    const agents = this.agents;
    if (!agents || agents.projects !== projects)
      throw new LocalError(
        "account_required",
        "Bind a desktop account first.",
        401,
      );
    return agents.executables.choose(
      message.type === "codexExecutable" ? "codex" : "claude",
      message.path,
    );
  }
  bound() {
    if (!this.projects)
      throw new LocalError(
        "account_required",
        "Bind a desktop account first.",
        401,
      );
    return this.projects;
  }
  async command(
    name: string,
    input: unknown,
    options?: { excludeRunId?: string; signal?: AbortSignal },
  ) {
    this.controller.signal.throwIfAborted();
    if (name === "local.ping") {
      z.object({}).strict().parse(input);
      return { version: 1 };
    }
    if (
      name === "local.data.createPrivatePull" ||
      name === "local.data.privatePullOrigin"
    ) {
      this.bound();
      const { agents, sync } = this;
      if (!agents || !sync)
        throw new LocalError(
          "account_required",
          "Sign in to this desktop registration.",
          401,
        );
      const identity = z
        .object({ expectedMemberId: id, expectedWorkspaceId: id })
        .parse(input);
      if (
        identity.expectedMemberId !== agents.ownerId ||
        identity.expectedWorkspaceId !== this.workspaceId
      )
        throw new LocalError(
          "wrong_account",
          "The desktop registration changed.",
          403,
        );
      if (name === "local.data.privatePullOrigin") {
        const { threadId, issueId } = z
          .object({ threadId: z.uuid(), issueId: z.uuid() })
          .parse(input);
        return {
          local: agents.store.hasPrivatePullOrigin(threadId, issueId),
        };
      }
      const draft = pullCommands.createPrivate.input.parse(input);
      if (
        !agents.store.hasPrivatePullOrigin(draft.id, draft.issueId) &&
        !agents.store.hasPrivatePullTargets(
          draft.issueId,
          draft.data_targets ?? [],
        )
      )
        throw new LocalError(
          "conflict",
          "Choose changes recorded on this device.",
          409,
        );
      const result = pullCommands.createPrivate.output.parse(
        await sync.post(
          pullCommands.createPrivate.name,
          draft,
          this.controller.signal,
        ),
      );
      if (this.agents !== agents || this.sync !== sync)
        throw new LocalError(
          "wrong_account",
          "The desktop registration changed.",
          403,
        );
      if (result.threadId !== draft.id)
        throw new LocalError(
          "conflict",
          "The server acknowledged another draft.",
          409,
        );
      agents.store.rememberPrivatePull(result.threadId, draft.issueId);
      return result;
    }
    const submit = dataSubmission(name);
    if (submit) {
      const projects = this.bound();
      const { sync, agents } = this;
      if (!sync || !agents)
        throw new LocalError(
          "account_required",
          "Sign in to this desktop registration.",
          401,
        );
      return submit(
        agents.store,
        agents.ownerId,
        this.workspaceId,
        input,
        (name, body) =>
          sync.post(
            name,
            body,
            AbortSignal.any([
              this.controller.signal,
              AbortSignal.timeout(30000),
            ]),
          ),
        () =>
          !this.controller.signal.aborted &&
          this.sync === sync &&
          this.agents === agents,
        projects,
      );
    }
    if (
      name === "local.data.record" ||
      name === "local.data.getChanges" ||
      name === "local.data.discard"
    ) {
      this.bound();
      if (!this.agents)
        throw new LocalError(
          "account_required",
          "Bind a desktop account first.",
          401,
        );
      const { sync, agents } = this;
      return deviceDataChanges(
        agents.store,
        agents.ownerId,
        this.workspaceId,
        name,
        input,
        undefined,
        sync &&
          (async (params) => {
            const result = await sync.post(
              dataBranchCommands.verifyCreatedTables.name,
              params,
              AbortSignal.any([
                this.controller.signal,
                AbortSignal.timeout(30000),
              ]),
            );
            this.controller.signal.throwIfAborted();
            if (this.sync !== sync || this.agents !== agents)
              throw new LocalError(
                "wrong_account",
                "The desktop registration changed.",
                403,
              );
            return result;
          }),
      );
    }
    if (name === "local.data.listBranches") {
      this.bound();
      if (!this.agents) throw new Error("Missing account.");
      const { expectedMemberId, expectedWorkspaceId } = z
        .object({
          expectedMemberId: id.optional(),
          expectedWorkspaceId: id.optional(),
        })
        .parse(input ?? {});
      if (expectedWorkspaceId && expectedWorkspaceId !== this.workspaceId)
        throw new LocalError(
          "wrong_account",
          "The desktop workspace changed.",
          403,
        );
      if (expectedMemberId && expectedMemberId !== this.agents.ownerId)
        throw new LocalError(
          "wrong_account",
          "The desktop account changed.",
          403,
        );
      return { branches: listDataBranches(this.agents.store.db) };
    }
    if (name === "local.models.transcription") {
      this.bound();
      const { agents, models, sync, workspaceId } = this;
      if (!agents || !models || !sync || !workspaceId)
        throw new LocalError(
          "account_required",
          "Sign in to this desktop registration.",
          401,
        );
      return this.transcription.invoke(input, {
        workspaceId,
        memberId: agents.ownerId,
        db: agents.store.db,
        models,
        sync,
        signal: options?.signal
          ? AbortSignal.any([this.controller.signal, options.signal])
          : this.controller.signal,
        current: () =>
          !sync.closed &&
          this.sync === sync &&
          this.models === models &&
          this.agents === agents &&
          this.workspaceId === workspaceId &&
          sync.workspace === workspaceId &&
          sync.ownerId === agents.ownerId &&
          sync.origin === agents.serverOrigin,
      });
    }
    if (
      name === "local.models.agentOptions" ||
      name === "local.models.saveWorkspace"
    ) {
      this.bound();
      const { expectedWorkspaceId, expectedMemberId } = z
        .object({ expectedWorkspaceId: id, expectedMemberId: id })
        .parse(input);
      const models = this.models;
      const transport = this.sync;
      const scope = this.controller.signal;
      if (
        !models ||
        !transport ||
        expectedWorkspaceId !== this.workspaceId ||
        expectedMemberId !== this.agents?.ownerId
      )
        throw new LocalError(
          "wrong_account",
          "The desktop account changed.",
          403,
        );
      const list = aiModelCommands.list;
      const { models: rows } = list.output.parse(
        await transport.post(list.name, {}, scope),
      );
      scope.throwIfAborted();
      const owned = rows.filter((row) => row.ownerId === expectedMemberId);
      if (name === "local.models.agentOptions")
        return models.agentOptions(owned);
      const { aiModelId, credential } = z
        .object({ aiModelId: z.uuid(), credential: z.unknown() })
        .parse(input);
      const row = owned.find((row) => row.id === aiModelId);
      if (!row) throw new LocalError("not_found", "Model unavailable.", 404);
      return models.saveWorkspace(row, credential);
    }
    if (name.startsWith("local.models.") || name.startsWith("local.codex.")) {
      this.bound();
      if (!this.models) throw new Error("Missing account.");
      return this.models.command(name, input);
    }
    if (name.startsWith("local.agent.")) {
      this.bound();
      if (!this.agents) throw new Error("Missing private storage.");
      const { expectedWorkspaceId } = z
        .object({ expectedWorkspaceId: id.optional() })
        .parse(input ?? {});
      if (expectedWorkspaceId && expectedWorkspaceId !== this.workspaceId)
        throw new LocalError(
          "wrong_account",
          "The desktop workspace changed.",
          403,
        );
      const agents = this.agents;
      return lifetime.run(this.controller.signal, () =>
        agents.command(
          name,
          input,
          name === "local.agent.start" ? options?.signal : undefined,
        ),
      );
    }
    if (name === "local.folder.grantInfo") {
      const p = this.bound();
      const { grantId } = z.object({ grantId: z.uuid() }).parse(input);
      const path = p.grants.get(grantId);
      if (!path)
        throw new LocalError(
          "folder_grant_required",
          "Choose a folder again.",
          403,
        );
      return { path };
    }
    if (name === "local.cloneProgress" || name === "local.cancelClone") {
      this.bound();
      const { taskId } = z.object({ taskId: z.uuid() }).parse(input);
      const job = this.clones.get(taskId);
      if (!job) return { active: false };
      if (name === "local.cancelClone")
        job.controller.abort(
          new LocalError("cancelled", "Clone cancelled.", 409),
        );
      return { active: true, percent: job.percent };
    }
    const plugin = name.startsWith("local.plugin.");
    if (!plugin && !commands.has(name))
      throw new LocalError("not_found", "Unknown command.", 404);
    const p = this.bound();
    const { expectedMemberId: expected, expectedWorkspaceId } = z
      .object({
        expectedMemberId: id.optional(),
        expectedWorkspaceId: id.optional(),
      })
      .parse(input);
    if (expectedWorkspaceId && expectedWorkspaceId !== this.workspaceId)
      throw new LocalError(
        "wrong_account",
        "The desktop workspace changed.",
        403,
      );
    if (expected && expected !== this.agents?.ownerId)
      throw new LocalError(
        "wrong_account",
        "The desktop account changed.",
        403,
      );
    if (name === localRepoEvents.name) {
      const { after } = localRepoEvents.input.parse(input);
      return this.projectEvents.read(after, options?.signal);
    }
    if (name === "local.plugin.syncSkills") {
      if (!this.pluginSkills)
        throw new LocalError(
          "forbidden",
          "No active desktop registration.",
          403,
        );
      return { skills: await this.pluginSkills.sync() };
    }
    if (name === "local.plugin.deviceStatus" || name === "local.plugin.allow") {
      if (!this.deviceTools)
        throw new LocalError(
          "forbidden",
          "No active desktop registration.",
          403,
        );
      const params = z.object({ pluginId: z.uuid() }).parse(input);
      if (this.devPlugins?.registry.entries.has(params.pluginId)) {
        const releaseId =
          name === "local.plugin.allow"
            ? z.object({ releaseId: z.uuid() }).parse(input).releaseId
            : undefined;
        return this.devPlugins.widgets.status(params.pluginId, releaseId);
      }
      if (name === "local.plugin.deviceStatus")
        return this.deviceTools.status(params.pluginId);
      const { releaseId } = z.object({ releaseId: z.uuid() }).parse(input);
      const state = await this.deviceTools.allow(params.pluginId, releaseId);
      if (!state.missingEnv.length) await this.agents?.toolOffer?.();
      return state;
    }
    const readDocument = documentReader(name);
    if (readDocument) {
      const query = this.documentQuery,
        signal = this.controller.signal;
      if (!query)
        throw new LocalError(
          "forbidden",
          "No active desktop registration.",
          403,
        );
      // Drain scheduled writes first, but let close, a new edit or a registration
      // switch proceed while the server is evaluating the query.
      await this.pending;
      signal.throwIfAborted();
      return lifetime.run(signal, () => query(input, readDocument));
    }
    if (name === "local.plugin.syncExcludes") {
      z.object({
        expectedMemberId: id.optional(),
        expectedWorkspaceId: id.optional(),
      })
        .strict()
        .parse(input);
      return this.syncSqliteExcludes();
    }
    if (
      [
        "local.plugin.loadDev",
        "local.plugin.listDev",
        "local.plugin.fileTypeIcon",
        "local.plugin.listDevWidgets",
        "local.plugin.openDevWidget",
        "local.plugin.unloadDev",
        "local.plugin.open",
        "local.plugin.openServerHead",
        "local.plugin.callTool",
        "local.plugin.readResource",
        "local.plugin.inputRequests",
        "local.plugin.answerInput",
      ].includes(name)
    ) {
      if (!this.devPlugins)
        throw new LocalError("forbidden", "No active desktop session.", 403);
      const dev = this.devPlugins;
      const result = await lifetime.run(this.controller.signal, () =>
        dev.command(name, input),
      );
      if (name === "local.plugin.loadDev" || name === "local.plugin.unloadDev")
        await this.syncSqliteExcludes().catch(() => {});
      return result;
    }
    if (name === "local.plugin.closeView")
      await this.devPlugins?.closeAndWait(
        resourceRequest.pick({ viewId: true }).parse(input).viewId,
      );
    const clone =
      name === "local.connectFolder"
        ? z
            .object({ taskId: z.uuid(), method: z.literal("clone") })
            .safeParse(input).data
        : undefined;
    const job = { controller: new AbortController(), percent: 0 };
    if (clone) {
      if (this.clones.has(clone.taskId))
        throw new LocalError("busy", "Clone already in progress.", 409);
      this.clones.set(clone.taskId, job);
    }
    const signal = clone
      ? AbortSignal.any([this.controller.signal, job.controller.signal])
      : name === fileExportCommand && options?.signal
        ? AbortSignal.any([this.controller.signal, options.signal])
        : this.controller.signal;
    this.pluginFiles?.invalidate(name, input);
    // Commands share one queue. A clone's network transfer has its own queue
    // and only its folder registration joins the shared one (5.2-k). The
    // registration request differs from input only for a clone.
    const enqueue = (request: unknown) => {
      const task = this.pending.then<unknown>(() => {
        signal.throwIfAborted();
        if (name === "local.customFile.locations")
          return lifetime.run(signal, () => customFileLocations(p, input));
        if (name === "local.customFile.create") {
          const sync = this.sync;
          if (!sync)
            throw new LocalError(
              "forbidden",
              "Sign in to this desktop registration.",
              403,
            );
          return lifetime.run(signal, () =>
            createCustomFile(
              p,
              (n, i) => sync.post(n, i, signal),
              input,
              this.devPlugins?.registry,
            ),
          );
        }
        if (
          plugin ||
          name === "local.customFile.listByExtension" ||
          name === "local.customFile.sqliteQuery" ||
          name === "local.customFile.sqliteExec" ||
          name === "local.customFile.sqliteStamp"
        ) {
          const media = this.pluginMedia;
          const files = this.pluginFiles;
          if (!files)
            throw new LocalError(
              "forbidden",
              "No active desktop session.",
              403,
            );
          if (name === "local.customFile.listByExtension")
            return lifetime.run(signal, () => files.customFiles.list(input));
          if (
            name === "local.customFile.sqliteQuery" ||
            name === "local.customFile.sqliteExec"
          )
            return lifetime.run(signal, () => files.sqlite(name, input));
          if (name === "local.customFile.sqliteStamp")
            return lifetime.run(signal, () => files.sqliteStamp(input));
          if (name === "local.plugin.closeView") {
            const { viewId } = resourceRequest
              .pick({ viewId: true })
              .parse(input);
            files.close(viewId);
            media?.close(viewId);
            return { closed: true };
          }
          if (name === "local.plugin.mediaUrl") {
            if (!media)
              throw new LocalError(
                "forbidden",
                "No active desktop gateway.",
                403,
              );
            return lifetime.run(signal, () =>
              media.issue(resourceRequest.parse(input)),
            );
          }
          return lifetime.run(signal, () => files.command(name, input));
        }
        return lifetime.run(signal, async () => {
          const result = await p.command(
            name,
            request,
            name === fileExportCommand
              ? { ...options, exportScope: this.exportScope }
              : options,
          );
          if (
            name === "local.connectFolder" ||
            name === "local.disconnectFolder"
          ) {
            const { projectId } = z.object({ projectId: id }).parse(request);
            this.projectRenameRequests.delete(projectId);
            await this.watchFolder(projectId, name === "local.connectFolder");
            this.projectEvents.emit("local.repo.folderChanged", projectId);
            if (name === "local.connectFolder") {
              void this.agents?.harnessProjects
                .syncLinked(projectId)
                .catch(() => {});
              await recoverAssetWrites(p);
            }
          }
          return result;
        });
      });
      this.pending = task.catch(() => {});
      return task;
    };
    let task: Promise<unknown>;
    if (clone) {
      const cloned = this.cloning.then(() => {
        signal.throwIfAborted();
        return lifetime.run(signal, () =>
          cloneProgress.run(
            (n) => {
              job.percent = n;
            },
            () => p.cloneFolder(input),
          ),
        );
      });
      this.cloning = cloned.catch(() => {});
      task = cloned.then(enqueue);
    } else task = enqueue(input);
    const result = await task.finally(() => {
      if (clone) this.clones.delete(clone.taskId);
    });
    if (name === "local.connectFolder")
      await this.syncSqliteExcludes().catch(() => {});
    return result;
  }
}
