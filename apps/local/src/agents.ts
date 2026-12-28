import { mkdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { firstLine } from "@work-system/markdown/first-line";
import { normalizeLocalMarkdownLinks } from "@work-system/markdown/local-links";
import { subagentItemId } from "@work-system/protocol/agent-runs";
import { localSetChosenChannelsInput } from "@work-system/protocol/cache";
import { agentPostName } from "@work-system/protocol/conversations";
import { pluginScreenContextsInput } from "@work-system/protocol/plugin-screen-context";
import { isWorkspaceRowTool } from "@work-system/protocol/run-row-tools";
import { z } from "zod";
import { pluginAuthoringSkill, workSystemSkill } from "../bundled-skills.ts";
import {
  agentInstructions,
  sideInstructions,
  sideMarker,
} from "./agent-instructions.ts";
import { ModelBindings } from "./agent-model-bindings.ts";
import {
  agentRegistrations,
  readAgentPreferences,
  registeredActionApprovals,
  registeredAgentName,
  registeredPermissionMode,
} from "./agent-registrations.ts";
import { mirrorAiThreads, reconcileAuthenticated } from "./ai-thread-mirror.ts";
import {
  CLAUDE_CODE_MIN_VERSION,
  type ClaudeRewind,
  claudeCodeMinVersionMessage,
  claudeCompact,
  claudeFlags,
  claudeRewind,
  claudeTurn,
  inspectClaude,
  isClaudeVersionUnsupported,
} from "./claude.ts";
import {
  appliedChanges,
  isFileTool,
  plannedChanges,
} from "./claude-file-changes.ts";
import { ClaudeRequests } from "./claude-requests.ts";
import {
  Codex,
  type Fields,
  initializeVersion,
  type Mcp,
  personalFeatureOverrides,
  readHarnessVersion,
} from "./codex.ts";
import { codexReviewActions, codexReviewTarget } from "./codex-review.ts";
import { reportedWindow } from "./context-budget.ts";
import type { CacheMessage, ConversationCache } from "./conversation-cache.ts";
import {
  type ContextPost,
  DeviceContext,
  deviceContextFields,
  matchesDownload,
  type PreparedStart,
  prepareDeviceStart,
  replayableRuns,
  validateCheckpoint,
} from "./device-context.ts";
import {
  type EditRequest,
  editReceipt,
  editRequest,
  editSource,
  recordEdit,
} from "./edit-resend.ts";
import {
  type HarnessExecutable,
  HarnessExecutables,
} from "./harness-executable.ts";
import { HarnessProjects, workspaceProject } from "./harness-projects.ts";
import { HarnessSignIn } from "./harness-sign-in.ts";
import { LocalError } from "./http.ts";
import { type ActionAccess, IssueActions } from "./issue-actions.ts";
import { checkSession, lifetime } from "./lifetime.ts";
import type { DirectAgentModel } from "./models/personal.ts";
import { expired, NativeRequests, responseInput } from "./native-requests.ts";
import { offlineContext } from "./offline-context.ts";
import { type PiToolContext, recorder } from "./pi/context.ts";
import { PiFileCheckpoints } from "./pi/file-checkpoints.ts";
import { PiSummaries } from "./pi/summaries.ts";
import {
  projectAttachments,
  type RequestedAttachment,
} from "./pi-project-images.ts";
import {
  directPluginReply,
  originalThread,
  pluginPromptReceipt,
  type ReservePluginPrompt,
  reserveDirectPrompt,
  verifyPluginModel,
} from "./plugin-prompt.ts";
import type { DevWidgets } from "./plugins/dev-widgets.ts";
import { disconnected } from "./plugins/device-cache.ts";
import type { PluginSkill } from "./plugins/skill-cache.ts";
import { postId } from "./post-id.ts";
import {
  channelDisplay,
  harnessName,
  PrivateStore,
  type PrivateThread,
  type Run,
} from "./private-store.ts";
import {
  folderIdentity,
  hash,
  id,
  type Projects,
  relativePath,
} from "./projects.ts";
import {
  admittedSandbox,
  type PromptSettings,
  permissionMode,
  promptSettings,
  reasoningEffort,
  threadPolicy,
} from "./prompt-settings.ts";
import {
  claudeSkillPrompt,
  codexSkills,
  type Skill,
  skillActions,
  skillInput,
  skillReferences,
} from "./prompt-skills.ts";
import type { RealtimeEventStream } from "./realtime-events.ts";
import { connectionRoot } from "./registration-work.ts";
import {
  type Compaction,
  compactCodex,
  compactInput,
  RunCompactions,
} from "./run-compaction.ts";
import { eventPage, publicNotification } from "./run-events.ts";
import {
  accountFailureMessage,
  codexAccountFailure,
  toolsUnavailable,
} from "./run-failure.ts";
import { type FileRestorer, RunFileRestores } from "./run-file-restore.ts";
import { type RunLocation, runLocation } from "./run-location.ts";
import {
  contextAssembledMethod,
  newSessionNoticeMessage,
  newSessionNoticeMethod,
} from "./run-log.ts";
import { openRunMcp } from "./run-mcp.ts";
import { type PlanReview, reviewInput } from "./run-plans.ts";
import { retryInput } from "./run-retry.ts";
import { RunSteering, steerInput } from "./run-steer.ts";
import {
  accountWindows,
  CodexTurnUsage,
  claudeContextSnapshot,
  contextSnapshot,
  type MeasuredUsage,
} from "./run-usage.ts";
import type { RunOffer } from "./run-widgets.ts";
import { sessionResponse } from "./session-requests.ts";
import {
  beforePromptBoundary,
  cachedHistory,
  captureBoundary,
  completedHistory,
  orderedSide,
  type RemoteReplay,
  referenceItem,
  referenceText,
  remoteConversation,
  runInjectionHistory,
  sideInjectionHistory,
  truncateHistoryForInjection,
} from "./side-conversation.ts";
import {
  checkedItems,
  freezeSide,
  PreparedSides,
  reconcileHistory,
} from "./side-snapshot.ts";
import { SubagentHistory } from "./subagent-history.ts";
import {
  defaultWorkspaceFolder,
  displayWorkspaceFolder,
  readWorkspaceFolderRecord,
  saveWorkspaceFolderRecord,
  verifyExistingDirectory,
  type WorkspaceFolderResult,
  workspaceNameInput,
} from "./workspace-folder.ts";

// Match only missing/unresumable thread, rollout, or session errors so auth,
// rate-limit, and network failures surface instead of opening a fresh session (04 6-4).
const codexResumeRejected =
  /\bno rollout\b|\b(?:thread|rollout|session(?!\s+token\b))\b[^\n]*\b(?:not found|not available|does not exist)\b|\b(?:no such|cannot resume|could not resume|unable to resume|failed to resume)\b[^\n]*\b(?:thread|rollout|session(?!\s+token\b))\b/i;
const nonResumeError =
  /\b(?:auth(?:entication|orization)?|unauthori[sz]ed|forbidden|token|oauth|login|sign[- ]?in|api[- ]?key|credential|rate[- ]?limit|too many requests|quota|usage limit|network|econnrefused|econnreset|etimedout|enotfound|dns|socket|timed?\s*out|expired|502|503|504|401|403|429)\b/i;
function isCodexResumeRejected(message: string) {
  return codexResumeRejected.test(message) && !nonResumeError.test(message);
}

type Active = {
  context: DeviceContext;
  compacted?: { summary: string; through: string | null };
  actions?: IssueActions;
  claude?: ClaudeRequests;
  closeMcp?: () => void;
  sessionRef?: string;
  native?: NativeRequests;
  steer?: {
    turnId: string;
    session?: string;
    run: Run;
    send: (p: z.infer<typeof steerInput>) => Promise<unknown>;
  };
  thread: PrivateThread;
  run: Run;
  closed: boolean;
  stop: () => void;
  interrupt: () => Promise<void>;
};
const where = z.object({ threadId: z.uuid() });
const text = z.string().trim().min(1).max(80000);
const inputOptions = z.object({
  aiModelId: z.uuid().optional(),
  settingsRevision: z.int().nonnegative().optional(),
  planMode: z.boolean().optional(),
  prompt: text,
  mcpToken: z.string().min(1).max(8192).optional(),
  ...deviceContextFields,
  pluginContexts: pluginScreenContextsInput.optional(),
  effort: reasoningEffort.nullish(),
  model: z.string().min(1).max(150).nullish(),
  permissionMode: permissionMode.optional(),
  harness: harnessName.optional(),
  connectionId: id.optional(),
  // "{Prefix} {alias}" with the alias from the AI Model's model list (04 1-6).
  agentName: agentPostName.optional(),
});

export class Agents {
  chatGPTPlan?: import("./models/chatgpt-plan.ts").ChatGPTPlan;
  piCatalog?: (id: string) => Promise<{ id: string; displayName: string }[]>;
  piConnection?: (
    id: string,
    model: string,
  ) => Promise<import("./pi-turn.ts").PiConnection>;
  devWidgets?: DevWidgets;
  harnessProjects: HarnessProjects;
  signIn = new HarnessSignIn();
  projects: Projects;
  serverOrigin: string;
  ownerId: string;
  workspaceId?: string;
  workspaceName?: string;
  reservePluginPrompt?: ReservePluginPrompt;
  store: PrivateStore;
  readonly executables: HarnessExecutables;
  steering: RunSteering;
  modelBindings: ModelBindings;
  cache?: ConversationCache;
  cacheStream?: RealtimeEventStream;
  cacheTimer?: ReturnType<typeof setInterval>;
  cacheDebounce?: ReturnType<typeof setTimeout>;
  refreshing?: Promise<void>;
  nextRefresh?: Promise<void>;
  // When the session cache last finished a refresh, for the Agents screen.
  cacheUpdatedAt?: string;
  nativeSync = false;
  hasDeviceTools?: () => boolean;
  /** 07 AG-04: syncs the plugin skill cache and lists its skills. */
  pluginSkills?: () => Promise<PluginSkill[]>;
  actionAccess?: ActionAccess;
  toolOffer?: () => Promise<RunOffer | undefined>;
  directModel?: (
    harness: Exclude<PrivateThread["harness"], "work-system">,
    aiModelId: string,
    model: string | null,
    effort?: string | null,
  ) => Promise<DirectAgentModel | undefined>;
  private async resolveDirectModel(
    harness: PrivateThread["harness"],
    connectionId: string,
    aiModelId: string | undefined,
    model: string | null,
    effort?: string | null,
  ) {
    // The Work System harness reaches registered models through its own pi connection.
    if (
      harness === "work-system" ||
      !aiModelId ||
      this.modelBindings.has(connectionId, aiModelId)
    )
      return undefined;
    return this.directModel?.(harness, aiModelId, model, effort);
  }
  active = new Map<string, Active>();
  /** Called when a run in a project ends, so work waiting for the project's runs can go on (04 7-9). */
  runEnded?: (projectId: string) => void;
  compactions: RunCompactions;
  private piSummaries: PiSummaries;
  fileRestores: RunFileRestores;
  // Counts Codex skills/changed notifications for the composer's skill list.
  skillsRevision = 0;
  private piFiles: PiFileCheckpoints;
  // Stops the harness process of each running compaction, by request ID.
  private compactionStops = new Map<string, () => void>();
  private closed = false;
  private readonly preparedSides = new PreparedSides();
  private openingEpoch = 0;
  // Reuse limits advertised by an already inspected native catalog. Do not
  // infer a selected model's window from a different account or harness.
  private readonly windows = new Map<string, number>();
  private rememberWindows(connectionId: string, raw: unknown) {
    for (const key of this.windows.keys())
      if (key.startsWith(`${connectionId}/`)) this.windows.delete(key);
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      const key = z.object({ model: z.string() }).safeParse(item).data;
      const size = reportedWindow(item);
      if (key && size) this.windows.set(`${connectionId}/${key.model}`, size);
    }
  }
  constructor(
    projects: Projects,
    server: string,
    owner: string,
    workspaceId?: string,
    workspaceName?: string,
    projectStatusChanged: (projectId: string) => void = () => {},
  ) {
    this.projects = projects;
    this.serverOrigin = server;
    this.ownerId = owner;
    this.workspaceId = workspaceId;
    this.workspaceName = workspaceName;
    this.store = new PrivateStore(projects.dir);
    this.store.delivery.onContextLost = (run) => {
      const active = this.active.get(run.threadId);
      if (active) this.finish(active, "interrupted");
      if (!this.store.hasThread(run.threadId)) return;
      this.store.transaction(() => {
        const thread = this.store.thread(run.threadId);
        this.store.retries.checkpoints.scrub(thread.id);
        this.store.saveThread({ ...thread, sessionId: null }, false);
        this.store.saveRun({
          ...run,
          answer: "",
          summary: "",
          state: "interrupted",
          endedAt: run.endedAt ?? new Date().toISOString(),
          error: "Conversation access changed before delivery.",
        });
      });
    };
    this.executables = new HarnessExecutables(projects.dir, this.store.db);
    this.compactions = new RunCompactions(this.store.db);
    this.piSummaries = new PiSummaries(this.store.db);
    this.fileRestores = new RunFileRestores(this.store.db);
    this.piFiles = new PiFileCheckpoints(this.store.db);
    // The workspace work folder joins the Codex projects once it exists
    // (04 7-1, 14-1).
    this.harnessProjects = new HarnessProjects(
      projects,
      async () => {
        const saved = readWorkspaceFolderRecord(this.store.db);
        if (
          !saved ||
          !(await stat(saved.path).catch(() => null))?.isDirectory()
        )
          return undefined;
        return {
          // Unknown until the app binds with the name; the project keeps the
          // name it was given before.
          name: this.workspaceName,
          root: saved.path,
        };
      },
      projectStatusChanged,
      workspaceId,
      this.executables,
    );
    void this.harnessProjects.syncAll().catch(() => {});
    this.modelBindings = new ModelBindings(this.store.db);
    this.steering = new RunSteering(this.store);
  }
  /** A run or a context compaction holds the thread's harness session (04 4-16). */
  busy(threadId: string) {
    return this.active.has(threadId) || this.compactions.running(threadId);
  }
  /**
   * Counts unfinished runs (active or queued) in a project, optionally excluding
   * the caller (04 7-5, 9-7). A null project counts the whole device (04 3-11).
   */
  unfinishedProjectRunCount(projectId: string | null, excludeRunId?: string) {
    return this.store.unfinishedProjectRunCount(projectId, excludeRunId);
  }
  /**
   * Interrupts all unfinished runs (queued and active) in a project (04 7-5).
   * A null project stops every run on this device, as quitting does (04 3-11).
   */
  async stopProjectRuns(projectId: string | null) {
    // Cancel queued prompts first so RunQueue.flush cannot claim them while
    // active runs are interrupted.
    let stopped = this.store.queue.cancelProject(projectId);
    const matching = [...this.active.values()].filter(
      (a) =>
        projectId === null ||
        (a.run.projectId ?? a.thread.projectId) === projectId,
    );
    await Promise.all(
      matching.map(async (a) => {
        a.actions?.close();
        try {
          await a.interrupt();
        } catch {
          // Interrupt errors still end the run locally as interrupted.
        } finally {
          this.finish(a, "interrupted");
        }
      }),
    );
    stopped += matching.length;
    const stillActive = new Set([...this.active.values()].map((a) => a.run.id));
    stopped += this.store.interruptUnfinishedProjectRuns(
      projectId,
      stillActive,
    );
    return { ok: true, stopped };
  }
  rememberWorkspaceName(name?: string) {
    const parsed = workspaceNameInput.safeParse(name);
    if (!parsed.success || parsed.data === this.workspaceName) return;
    this.workspaceName = parsed.data;
    // 14-1: the Codex project takes the workspace name, including a rename
    // made while this device was away.
    void this.harnessProjects.syncWorkspace().catch(() => {});
  }
  private workspaceFolder(workspaceName?: string): WorkspaceFolderResult {
    this.rememberWorkspaceName(workspaceName);
    const saved = readWorkspaceFolderRecord(this.store.db);
    if (saved)
      return {
        path: saved.path,
        displayPath: displayWorkspaceFolder(saved.path),
        custom: saved.custom,
      };
    const path = defaultWorkspaceFolder(this.workspaceName, this.projects.dir);
    return {
      path,
      displayPath: displayWorkspaceFolder(path),
      custom: false,
    };
  }
  private async setWorkspaceFolder(
    grantId: string,
  ): Promise<WorkspaceFolderResult> {
    const granted = this.projects.grants.get(grantId);
    if (!granted)
      throw new LocalError(
        "folder_grant_required",
        "Choose a folder in the desktop app.",
        403,
      );
    this.projects.grants.delete(grantId);
    await verifyExistingDirectory(granted);
    const resolved = await realpath(granted);
    const internalRoot = await realpath(this.projects.dir);
    const rel = relative(internalRoot, resolved);
    if (
      rel === "" ||
      (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
    )
      throw new LocalError(
        "invalid_folder",
        "Choose a folder outside Work System's internal storage.",
      );
    checkSession();
    const saved = this.store.transaction(() =>
      saveWorkspaceFolderRecord(
        this.store.db,
        { path: resolved, custom: true },
        true,
      ),
    );
    return {
      path: saved.path,
      displayPath: displayWorkspaceFolder(saved.path),
      custom: saved.custom,
    };
  }
  private async ensureWorkspaceFolder(workspaceName?: string): Promise<string> {
    this.rememberWorkspaceName(workspaceName);
    const saved = readWorkspaceFolderRecord(this.store.db);
    if (saved) {
      if (saved.custom) return verifyExistingDirectory(saved.path);
      await mkdir(saved.path, { recursive: true });
      return realpath(saved.path);
    }
    const target = defaultWorkspaceFolder(
      this.workspaceName,
      this.projects.dir,
    );
    await mkdir(target, { recursive: true });
    const resolved = await realpath(target);
    checkSession();
    const committed = this.store.transaction(() =>
      saveWorkspaceFolderRecord(
        this.store.db,
        { path: resolved, custom: false },
        false,
      ),
    );
    if (committed.custom) return verifyExistingDirectory(committed.path);
    return committed.path;
  }
  private async listActionsCwd(
    projectId: string | null | undefined,
    local: PrivateThread | undefined,
    workspaceName?: string,
  ): Promise<string> {
    if (projectId) return (await this.projects.resolve(projectId)).root;
    if (local) return verifyExistingDirectory(local.cwd);
    const folder = this.workspaceFolder(workspaceName);
    const info = await stat(folder.path).catch(() => null);
    if (info?.isDirectory()) return folder.path;
    if (folder.custom)
      throw new LocalError(
        "folder_missing",
        `The local folder ${folder.path} was not found.`,
        404,
      );
    // Avoid creating the default workspace folder before the first run (7-1).
    return this.projects.dir;
  }
  connection(harness: string) {
    return hash(JSON.stringify([connectionRoot(this.projects.dir), harness]));
  }
  refreshCache(): Promise<void> {
    const cache = this.cache;
    if (!cache) return Promise.resolve();
    if (this.refreshing) {
      // A change that lands while the server is being read can be missing from
      // what this refresh writes, and mirroring that would undo it on this
      // device, such as a stopped run's fallback root text (04 2-9, 13-8).
      // Requests that arrive meanwhile share one more refresh afterwards.
      this.nextRefresh ??= this.refreshing
        .catch(() => {})
        .then(() => {
          this.nextRefresh = undefined;
          return this.refreshCache();
        });
      return this.nextRefresh;
    }
    this.refreshing = cache
      .refresh(this.store.list().map((t) => t.channelId))
      .then(async () => {
        this.cacheUpdatedAt = cache.updatedAt() ?? new Date().toISOString();
        // 04 13-18: the same correction removes downloaded attachments whose
        // post was deleted or whose channel became unreadable.
        await this.store.attachments.pruneDownloads((name, input) =>
          cache.call(name, input),
        );
        // 04 13-8: AI threads edited or deleted on the server update this device.
        await mirrorAiThreads(this.store, cache, (name, input) =>
          cache.call(name, input),
        );
      })
      .finally(() => {
        this.refreshing = undefined;
      });
    return this.refreshing;
  }
  scheduleCacheRefresh(delayMs = 150) {
    if (this.closed || !this.cache) return;
    clearTimeout(this.cacheDebounce);
    this.cacheDebounce = setTimeout(() => {
      this.cacheDebounce = undefined;
      void this.refreshCache().catch(() => {});
    }, delayMs);
    this.cacheDebounce.unref();
  }
  attachCache(
    cache: ConversationCache,
    startStream?: () => RealtimeEventStream,
  ) {
    this.cache = cache;
    this.cacheStream?.close();
    this.cacheStream = undefined;
    this.cacheUpdatedAt = cache.updatedAt() ?? undefined;
    if (startStream) {
      cache.setOnProtocolReady(() => {
        if (!this.closed && !this.cacheStream && this.cache === cache) {
          this.cacheStream = startStream();
        }
      });
    }
    void this.refreshCache().catch(() => {});
    this.cacheTimer = setInterval(
      () => void this.refreshCache().catch(() => {}),
      60000,
    );
    this.cacheTimer.unref();
  }
  private async readCache<T>(read: (cache: ConversationCache) => Promise<T>) {
    const cache = this.cache;
    if (!cache) return;
    const epoch = this.openingEpoch;
    const value = await read(cache);
    checkSession();
    if (
      this.closed ||
      cache.closed ||
      cache !== this.cache ||
      epoch !== this.openingEpoch ||
      cache.owner !== this.ownerId ||
      (cache.workspace && cache.workspace !== this.workspaceId)
    )
      throw new LocalError(
        "wrong_account",
        "The desktop account changed.",
        403,
      );
    return value;
  }
  private get canAssembleContext() {
    const cache = this.cache;
    return (
      this.nativeSync &&
      !this.closed &&
      !!cache &&
      !cache.closed &&
      cache.owner === this.ownerId &&
      !!this.workspaceId &&
      cache.workspace === this.workspaceId
    );
  }
  async command(name: string, input: unknown, request?: AbortSignal) {
    const expected = z
      .object({ expectedMemberId: id.optional() })
      .parse(input ?? {}).expectedMemberId;
    if (expected && expected !== this.ownerId)
      throw new LocalError(
        "wrong_account",
        "The desktop account changed.",
        403,
      );
    if (name === "local.agent.prepareSide")
      return this.preparedSides.prepare(
        input,
        this.store,
        this.cache,
        this.ownerId,
        this.workspaceId,
      );
    const direct = directPluginReply(name, input);
    if (direct) {
      originalThread(this.store, direct, this.ownerId, this.workspaceId);
      const prior = pluginPromptReceipt(this.store.db, direct);
      if (prior) return prior;
      if (this.busy(direct.threadId))
        throw new LocalError("turn_running", "A turn is already running.", 409);
      verifyPluginModel(this.store, direct);
    }
    if (name === "local.agent.registrations.bindModels")
      return this.modelBindings.bind(
        input,
        this.ownerId,
        (h) => this.connection(h),
        (harness) => this.inspect({ harness }),
        this.cache?.call,
      );
    if (
      name === "local.agent.registrations.add" ||
      name === "local.agent.registrations.update"
    ) {
      const {
        agent: { harness, connectionId, model, defaultEffort, aiModelId },
      } = z
        .object({
          agent: z.object({
            harness: harnessName,
            connectionId: id,
            model: id,
            aiModelId: z.uuid().optional(),
            defaultEffort: z.string().optional(),
          }),
        })
        .parse(input);
      if (connectionId !== this.connection(harness))
        throw new LocalError(
          "invalid_connection",
          "Choose this device's connection.",
          403,
        );
      await this.checkAvailableModel(
        harness,
        connectionId,
        model,
        aiModelId,
        defaultEffort,
      );
    }
    if (name.startsWith("local.agent.registrations.")) {
      const state = this.store.transaction(() =>
        agentRegistrations(this.store.db, name, input, (h) =>
          this.connection(h),
        ),
      );
      if (name === "local.agent.registrations.get" && this.canAssembleContext)
        return { ...state, deviceContextAssembly: 1 as const };
      return state;
    }
    if (name === "local.agent.attachment.forLogImage") {
      const { runId, nativeThreadId, itemId } = z
        .object({
          runId: z.uuid(),
          nativeThreadId: id,
          itemId: id,
          expectedMemberId: id,
          expectedWorkspaceId: id,
        })
        .parse(input);
      const originals = this.store.attachments;
      const cached = originals.forLogImage(runId, nativeThreadId, itemId);
      if (cached) return cached;
      // Older local journals retained the path. Only reopen a file in the original
      // currently connected checkout, never a path supplied by a viewer.
      const old = this.store.db
        .prepare(`SELECT r.thread_id,
        json_extract(r.data,'$.worktreeKey') AS worktreeKey, json_extract(e.data,'$.payload.item.path') AS path
        FROM run_events e JOIN runs r ON r.id=e.run_id
        WHERE e.run_id=? AND json_extract(e.data,'$.nativeThreadId')=? AND json_extract(e.data,'$.itemId')=?
        AND json_extract(e.data,'$.payload.item.type')='imageView' AND json_type(e.data,'$.payload.item.path')='text'
        ORDER BY e.seq DESC LIMIT 1`)
        .get(runId, nativeThreadId, itemId);
      if (typeof old?.thread_id === "string" && typeof old.path === "string") {
        const t = this.store.thread(old.thread_id);
        const root = t.projectId
          ? (await this.projects.resolve(t.projectId).catch(() => null))?.root
          : undefined;
        if (
          root &&
          root === t.cwd &&
          (old.worktreeKey == null ||
            (await folderIdentity(root)) === old.worktreeKey)
        ) {
          checkSession();
          this.store.transaction(() =>
            originals.viewed(runId, nativeThreadId, root, {
              type: "imageView",
              id: itemId,
              path: old.path,
            }),
          );
          const restored = originals.forLogImage(runId, nativeThreadId, itemId);
          if (restored) return restored;
        }
      }
      throw new LocalError(
        "not_found",
        "Image unavailable on this device.",
        404,
      );
    }
    if (name.startsWith("local.agent.attachment."))
      return this.store.transaction(() =>
        this.store.attachments.command(name, input),
      );
    if (name === "local.agent.projectSync") {
      const { projectId } = z.object({ projectId: id }).parse(input);
      if (projectId === workspaceProject)
        await this.harnessProjects.syncWorkspace();
      else await this.harnessProjects.sync(projectId);
      return this.harnessProjects.status(projectId);
    }
    if (name === "local.agent.projectStatus") {
      const claudeFolders = this.store.claudeSessionFolders();
      const statusFor = async (
        projectId: string,
        name: string,
        localFolder?: string,
      ) => ({
        projectId,
        name,
        localFolder,
        codex: localFolder
          ? await this.harnessProjects.status(projectId, localFolder)
          : null,
        claude: localFolder
          ? claudeFolders.has(localFolder)
            ? "synced"
            : await this.harnessProjects.claudeStatus(localFolder)
          : null,
      });
      const result = await Promise.all(
        (await this.projects.listMappings()).map(async (m) => {
          const local = await this.projects
            .resolve(m.projectId)
            .catch(() => undefined);
          return statusFor(m.projectId, m.name ?? m.repository, local?.root);
        }),
      );
      const workspace = await this.harnessProjects.workspace();
      if (workspace)
        result.push(
          await statusFor(
            workspaceProject,
            workspace.name ?? "Workspace",
            workspace.root,
          ),
        );
      return result;
    }
    if (name === "local.agent.cachedThread") {
      const threadId = where.parse(input).threadId;
      const result = await this.readCache((cache) =>
        cache.cachedThread(threadId),
      );
      if (!result)
        throw new LocalError("not_found", "Cached thread not found.", 404);
      return result;
    }
    if (name === "local.agent.workspaceFolder.get") {
      const { workspaceName } = z
        .object({ workspaceName: workspaceNameInput.optional() })
        .parse(input ?? {});
      return this.workspaceFolder(workspaceName);
    }
    if (name === "local.agent.workspaceFolder.set") {
      const { grantId } = z.object({ grantId: z.uuid() }).parse(input);
      const folder = await this.setWorkspaceFolder(grantId);
      // 14-5: the Codex project follows the new folder.
      void this.harnessProjects.syncWorkspace().catch(() => {});
      return folder;
    }
    if (name === "local.agent.cacheStatus") {
      const localChannels = this.store.list().map((t) => t.channelId);
      const cachedChannels = (await this.cache?.listCachedChannelIds()) ?? [];
      return {
        bytes: (await this.cache?.size()) ?? 0,
        updatedAt: this.cacheUpdatedAt ?? this.cache?.updatedAt() ?? null,
        channels: [...new Set([...localChannels, ...cachedChannels])],
        chosenChannelIds: this.cache?.chosenChannelIds() ?? [],
        automaticChannelIds: [
          ...new Set([
            ...localChannels,
            ...(this.cache?.automaticChannelIds() ?? []),
          ]),
        ],
        syncingChannelIds: this.cache?.syncingChannelIds() ?? [],
      };
    }
    if (name === "local.agent.cacheSetChosenChannels") {
      const { channelIds } = localSetChosenChannelsInput.parse(input);
      if (!this.cache) return { chosenChannelIds: [], syncingChannelIds: [] };
      const result = await this.cache.setChosenChannels(
        channelIds,
        this.store.list().map((t) => t.channelId),
      );
      this.cacheUpdatedAt = this.cache.updatedAt() ?? new Date().toISOString();
      return result;
    }
    if (name === "local.agent.cacheRefresh") {
      await this.refreshCache();
      return { ok: true };
    }
    if (name === "local.agent.resumeCacheAfterFailedSignOut") {
      if (!this.closed && this.cache?.closed) {
        this.cache.resumeAfterFailedSignOut();
        await this.refreshCache();
      }
      return { ok: true };
    }
    if (name === "local.agent.cacheClear") {
      this.openingEpoch++;
      this.preparedSides.clear();
      const { redownload } = z
        .object({ redownload: z.boolean().default(true) })
        .parse(input ?? {});
      if (!redownload) {
        for (const active of this.active.values())
          this.finish(active, "interrupted");
        for (const stop of this.compactionStops.values()) stop();
        this.store.transaction(() => {
          for (const t of this.store.list()) {
            if (!this.store.retries.checkpoints.read(t.id)) continue;
            this.store.retries.checkpoints.scrub(t.id);
            this.store.saveThread({ ...t, sessionId: null }, false);
          }
        });
      }
      if (redownload) {
        await this.cache?.clear();
        this.cacheUpdatedAt = undefined;
        // 04 13-12: Clear cache removes the cache and re-downloads from scratch.
        void this.refreshCache().catch(() => {});
      } else {
        // 04 13-12: Sign out removes the account's session cache without re-downloading.
        this.cacheStream?.close();
        this.cacheStream = undefined;
        await this.cache?.clearForSignOut();
        this.store.attachments.clearDownloads();
        this.cacheUpdatedAt = undefined;
      }
      return { ok: true };
    }
    if (name === "local.agent.deleteThread") {
      const { threadId } = z.object({ threadId: id }).parse(input);
      // 04 4-12, 13-6: stop unfinished runs and remove this device's session link.
      const active = this.active.get(threadId);
      if (active) {
        active.actions?.close();
        try {
          await active.interrupt().catch(() => {});
        } finally {
          this.finish(active, "interrupted");
        }
      }
      this.store.deleteThread(threadId);
      return { ok: true };
    }
    if (name === "local.agent.stopProject") {
      const { projectId } = z.object({ projectId: id }).parse(input);
      return this.stopProjectRuns(projectId);
    }
    // Quitting the app asks before it stops this device's runs (04 3-11).
    // With a project it counts that project's runs before a branch switch
    // opens the local-changes Dialog (03 BR-04 step 2).
    if (name === "local.agent.unfinishedRuns") {
      const { projectId } = z.object({ projectId: id.optional() }).parse(input);
      return { count: this.unfinishedProjectRunCount(projectId ?? null) };
    }
    if (name === "local.agent.stopAll") return this.stopProjectRuns(null);
    // Signing out asks first while posts here aren't on the server (04 13-9).
    if (name === "local.agent.unsyncedThreads")
      return {
        count: this.store
          .list()
          .filter((t) => this.store.syncState(t.id).state !== "synced").length,
      };
    if (name === "local.agent.list") {
      const remote = await this.readCache((cache) => cache.roots());
      const own = this.store.list().map((t) => ({
        id: t.id,
        body: t.body,
        channelId: t.channelId,
        projectId: t.projectId,
        harness: t.harness,
        createdAt: t.createdAt,
        remote: false,
      }));
      const known = new Set(own.map((t) => t.id));
      return [
        ...own,
        ...(remote ?? [])
          .filter((r) => !known.has(r.id))
          .map((r) => ({ ...r, remote: true })),
      ];
    }
    if (
      name === "local.agent.getRunChanges" ||
      name === "local.agent.previewRestore" ||
      name === "local.agent.restoreFiles"
    ) {
      const ref = z.object({
        threadId: z.uuid(),
        runId: z.uuid(),
        answerId: z.uuid(),
      });
      const restore = name !== "local.agent.getRunChanges";
      const q = ref.extend({ path: relativePath.optional() }).parse(input);
      if (restore)
        z.object({ expectedMemberId: id, expectedWorkspaceId: id }).parse(
          input,
        );
      const original = () =>
        this.store.db
          .prepare(`SELECT d.harness, json_extract(r.data,'$.endedAt') AS endedAt, json_extract(r.data,'$.worktreeKey') AS worktreeKey
            FROM runs r JOIN run_delivery d ON d.run_id=r.id
            WHERE r.thread_id=? AND r.id=? AND d.answer_id=? AND d.retired=0 AND d.rejection IS NULL`)
          .get(q.threadId, q.runId, q.answerId);
      const row = original();
      if (!row)
        throw new LocalError(
          "not_found",
          "This run is unavailable on this device.",
          404,
        );
      if (restore) {
        if (!row.endedAt)
          throw new LocalError(
            "run_active",
            "Wait for this run to finish.",
            409,
          );
        // Claude Code keeps checkpoints of its own. The Work System harness
        // keeps what its write and edit tools changed (04 4-14).
        if (row.harness === "claude" || row.harness === "work-system") {
          const restorer =
            row.harness === "claude"
              ? this.claudeRestorer(q.threadId, q.runId)
              : this.piRestorer(q.threadId, q.runId);
          const busy = this.busy(q.threadId);
          if (name === "local.agent.previewRestore")
            return this.fileRestores.run(q.threadId, q.runId, restorer, busy);
          const confirmed = z
            .object({ requestId: z.uuid(), version: z.string().min(1) })
            .parse(input);
          const result = await this.fileRestores.run(
            q.threadId,
            q.runId,
            restorer,
            busy,
            confirmed,
          );
          this.store.onChange?.();
          return result;
        }
        const message = "File restore unavailable for this harness.";
        if (name === "local.agent.restoreFiles")
          throw new LocalError("unsupported_harness", message, 409);
        return {
          status: "unavailable",
          reason: "unsupported_harness",
          message,
        };
      }
      const t = this.store.thread(q.threadId);
      if (!t.projectId)
        throw new LocalError(
          "not_connected",
          "This run has no connected project.",
          404,
        );
      const result = await this.projects.runChanges(
        t.projectId,
        t.cwd,
        typeof row.worktreeKey === "string" ? row.worktreeKey : undefined,
        q.path,
      );
      checkSession();
      if (!original())
        throw new LocalError(
          "not_found",
          "This run is unavailable on this device.",
          404,
        );
      return result;
    }
    if (name === "local.agent.getRun") {
      const p = z
        .object({
          threadId: z.uuid(),
          answerId: z.uuid(),
          after: z.int().nonnegative().default(0),
          limit: z.int().min(1).max(200).default(100),
          includeContext: z.boolean().default(false),
        })
        .parse(input);
      const view = this.store.delivery.view(
        p.threadId,
        p.answerId,
        p.after,
        p.limit,
        p.includeContext && p.after === 0 && p.limit === 1,
      );
      const context = view.items.find(
        (row) =>
          row.entry.kind === "context" &&
          row.entry.method === contextAssembledMethod,
      );
      if (view.run && context) {
        const cache = this.cache;
        await this.store.retries.journal.describe(
          context,
          view.run,
          p.includeContext,
          cache,
          () =>
            !this.closed &&
            this.cache === cache &&
            cache?.owner === this.ownerId &&
            (!cache.workspace || cache.workspace === this.workspaceId),
        );
        checkSession();
      }
      return view;
    }
    if (name === "local.agent.events")
      return this.store.events.page(eventPage.parse(input));
    if (name === "local.agent.pending")
      return {
        nativeSync: this.nativeSync,
        serverOrigin: this.serverOrigin,
        ownerId: this.ownerId,
        changes: this.store
          .pending()
          .filter((x) => this.nativeSync || !this.store.delivery.managed(x.id)),
      };
    if (name === "local.agent.ack") {
      const p = z
        .object({ id: z.uuid(), revision: z.number().int().positive() })
        .parse(input);
      this.store.acknowledge(p.id, p.revision);
      return { ok: true };
    }
    if (name === "local.agent.listActions") {
      const p = z
        .object({
          harness: harnessName,
          connectionId: id,
          projectId: id.nullish(),
          threadId: z.uuid().optional(),
          workspaceName: workspaceNameInput.optional(),
        })
        .parse(input);
      if (this.connection(p.harness) !== p.connectionId)
        throw new LocalError(
          "invalid_connection",
          "Choose this account's harness connection.",
          403,
        );
      const local =
        p.threadId && this.store.hasThread(p.threadId)
          ? this.store.thread(p.threadId)
          : undefined;
      const remote =
        p.threadId && !local
          ? (await this.readCache((cache) => cache.roots()))?.find(
              (t) => t.id === p.threadId,
            )
          : undefined;
      if (
        p.threadId &&
        ((!local && !remote) ||
          (p.projectId !== undefined &&
            (local ?? remote)?.projectId !== p.projectId))
      )
        throw new LocalError(
          "not_found",
          "This conversation is unavailable.",
          404,
        );
      const projectId = (local ?? remote)?.projectId ?? p.projectId;
      const cwd = await this.listActionsCwd(projectId, local, p.workspaceName);
      if (local && local.cwd !== cwd)
        throw new LocalError(
          "folder_changed",
          "Reconnect the original project folder.",
        );
      if (p.harness === "work-system") {
        const { projectSkills } = await import("./pi/project-context.ts");
        return {
          actions: [
            ...skillActions(
              p.harness,
              (await projectSkills(cwd)).map((skill) => ({
                name: skill.name,
                description: skill.description,
                source: "Work System",
                enabled: true,
              })),
            ),
            ...(await codexReviewActions(cwd, p.harness)),
          ],
        };
      }
      const binary = await this.executables.resolve(p.harness);
      checkSession();
      if (p.harness === "claude") {
        await this.ensureClaudeVersion(binary);
        return {
          actions: skillActions(
            p.harness,
            (await inspectClaude(binary, cwd)).skills,
          ),
        };
      }
      const rpc = new Codex(binary, cwd);
      try {
        await rpc.initialize();
        return {
          actions: [
            ...skillActions(p.harness, await codexSkills(rpc, cwd)),
            ...(await codexReviewActions(cwd)),
          ],
        };
      } finally {
        rpc.close();
      }
    }
    if (name === "local.agent.inspect") return this.connectionStatus(input);
    // `harness.signIn` and `harness.cancelSignIn` (v0.1 04, rule 1-3).
    if (name === "local.agent.signIn") {
      const { harness } = z.object({ harness: harnessName }).parse(input);
      if (harness === "work-system") {
        const { acceptedRisk, expectedConnectionId, expectedWorkspaceId } = z
          .object({
            expectedWorkspaceId: id.optional(),
            acceptedRisk: z.unknown().optional(),
            expectedConnectionId: z.string().optional(),
          })
          .parse(input);
        if (acceptedRisk !== true)
          throw new LocalError(
            "consent_required",
            "Accept the subscription responsibility notice before connecting.",
            403,
          );
        if (
          !expected ||
          !expectedWorkspaceId ||
          expectedWorkspaceId !== this.workspaceId ||
          expectedConnectionId !== this.connection(harness)
        )
          throw new LocalError(
            "wrong_account",
            "The desktop account changed.",
            403,
          );
        checkSession();
        await this.chatGPTPlan?.signIn();
        checkSession();
        return this.connectionStatus({ harness });
      }
      const binary = await this.executables.resolve(harness);
      checkSession();
      const { cancelled } = await this.signIn.run(
        harness,
        binary,
        this.projects.dir,
      );
      checkSession();
      if (!cancelled && !this.signIn.failure(harness)) {
        const status = await this.inspect({ harness });
        if (status.state !== "ready")
          this.signIn.fail(harness, "The sign-in ended without an account.");
      }
      return this.connectionStatus({ harness });
    }
    if (name === "local.agent.cancelSignIn") {
      const { harness } = z.object({ harness: harnessName }).parse(input);
      if (harness === "work-system") {
        await this.chatGPTPlan?.cancel();
        checkSession();
        return this.connectionStatus({ harness });
      }
      await this.signIn.cancel(harness);
      return this.connectionStatus({ harness });
    }
    let review: PlanReview | undefined;
    if (name === "local.agent.getPlan") {
      const p = z.object({ threadId: z.uuid(), runId: z.uuid() }).parse(input);
      const runs = this.store.runs(p.threadId);
      const run = runs.find((r) => r.id === p.runId);
      if (!run) throw new LocalError("not_found", "Run not found.", 404);
      return this.store.plans.read(run, runs.at(-1)?.id === run.id);
    }
    if (name === "local.agent.reviewPlan") {
      review = reviewInput.parse(input);
      const receipt = this.store.plans.receipt(review);
      if (receipt) return receipt;
      this.store.plans.verify(review, this.store.runs(review.threadId).at(-1));
      name = "local.agent.reply";
      input = {
        threadId: review.threadId,
        mcpToken: review.mcpToken,
        planMode: review.action === "continue",
        prompt:
          review.action === "implement"
            ? "Implement the approved plan."
            : review.feedback || "Continue planning.",
      };
    }
    const queueing = name === "local.agent.queue";
    if (queueing) {
      if (!this.nativeSync)
        throw new LocalError(
          "desktop_session_required",
          "Connect this device to the workspace to queue a prompt.",
        );
      const v = z
        .object({ threadId: z.uuid(), requestId: z.uuid() })
        .passthrough()
        .parse(input);
      if (this.store.hasThread(v.threadId)) {
        name = "local.agent.reply";
      } else {
        name = "local.agent.start";
        input = { ...v, remoteThreadId: v.threadId };
      }
    }
    if (name === "local.agent.start") {
      const prior = z
        .object({ remoteThreadId: z.uuid().optional() })
        .passthrough()
        .parse(input);
      if (prior.remoteThreadId && this.store.hasThread(prior.remoteThreadId)) {
        const t = this.store.thread(prior.remoteThreadId);
        if (
          prior.channelId !== t.channelId ||
          (prior.projectId ?? null) !== t.projectId
        )
          throw new LocalError(
            "wrong_location",
            "The conversation belongs to a different channel.",
            409,
          );
        name = "local.agent.reply";
        input = { ...prior, threadId: t.id };
      }
    }
    let edit: EditRequest | undefined;
    if (name === "local.agent.editAndResend") {
      edit = editRequest.parse(input);
      const receipt = editReceipt(this.store.db, edit);
      if (receipt) return receipt;
      const { parent, selected, settings } = editSource(this.store, edit);
      const model = edit.model === undefined ? settings.model : edit.model;
      input = {
        channelId: parent.channelId,
        projectId: parent.projectId,
        parentAiThreadId: parent.id,
        parentThreadId: edit.promptId,
        connectionId: parent.connectionId,
        harness: parent.harness,
        prompt: edit.prompt,
        model,
        // The original registration stays bound while the model is unchanged,
        // so shared-model binding and usage recording carry over.
        ...(selected.aiModelId && model === settings.model
          ? { aiModelId: selected.aiModelId }
          : {}),
        effort: edit.effort === undefined ? settings.effort : edit.effort,
        permissionMode:
          edit.permissionMode ??
          registeredPermissionMode(this.store.db, {
            harness: parent.harness,
            connectionId: parent.connectionId,
            model,
            aiModelId:
              model === settings.model ? selected.aiModelId : undefined,
          }),
        planMode: edit.planMode ?? settings.planMode,
      };
      name = "local.agent.startSide";
    }
    const startSide = name === "local.agent.startSide";
    if (
      startSide ||
      name === "local.agent.start" ||
      name === "local.agent.reply"
    ) {
      const options = inputOptions.parse(input);
      const openingEpoch = this.openingEpoch;
      if (options.contextAssembly) {
        const scoped = z
          .object({
            expectedMemberId: id,
            expectedWorkspaceId: id,
            channelId: id,
            parentThreadId: id.nullish(),
            remoteThreadId: z.undefined().optional(),
            parentAiThreadId: z.undefined().optional(),
            reviewTarget: z.undefined().optional(),
            pluginMessage: z.undefined().optional(),
            threadId: z.undefined().optional(),
            mcpToken: z.string().min(1),
            context: z.undefined().optional(),
            contextCursor: z.undefined().optional(),
            contextOffline: z.undefined().optional(),
            contextComposition: z.undefined().optional(),
            contextLocation: z.undefined().optional(),
          })
          .parse(input);
        if (
          !this.canAssembleContext ||
          queueing ||
          name !== "local.agent.start" ||
          scoped.expectedMemberId !== this.ownerId ||
          scoped.expectedWorkspaceId !== this.workspaceId
        )
          throw new LocalError(
            "context_unavailable",
            "The selected device is no longer connected to this workspace.",
            409,
          );
      }
      if (direct) options.prompt = direct.prompt;
      // Review sends the picked target to Codex review/start (04 4-15).
      const { reviewTarget } = z
        .object({ reviewTarget: codexReviewTarget.optional() })
        .parse(startSide ? {} : input);
      const parentId = startSide
        ? z
            .object({
              parentAiThreadId: z.uuid(),
              parentThreadId: z.uuid(),
              remoteThreadId: z.undefined().optional(),
            })
            .parse(input).parentAiThreadId
        : undefined;
      const handle = z
        .object({ sideHandle: z.uuid().optional() })
        .parse(input).sideHandle;
      if (handle && !startSide)
        throw new LocalError(
          "invalid_input",
          "A side handle requires a side conversation.",
          400,
        );
      const frozen = handle
        ? this.preparedSides.consume(input)
        : parentId && !edit
          ? freezeSide(this.store, parentId)
          : undefined;
      const withMcp = !!options.mcpToken || (!!edit && !!this.actionAccess);
      const available =
        (withMcp || queueing || this.hasDeviceTools?.()) && this.toolOffer
          ? await this.toolOffer()
          : undefined;
      const offer =
        available && !withMcp && !queueing
          ? {
              ...available,
              tools: available.tools.filter((t) => t.runOn === "device"),
            }
          : available;
      checkSession();
      let t: PrivateThread;
      let restored: RemoteReplay | undefined;
      if (startSide || name === "local.agent.start") {
        const p = z
          .object({
            channelId: id,
            channelDisplay: channelDisplay.optional(),
            projectId: id.nullable().default(null),
            parentThreadId: id.nullable().default(null),
            harness: harnessName,
            connectionId: id,
            model: z.string().min(1).max(150).nullable().default(null),
          })
          .parse(input);
        const { workspaceName } = z
          .object({ workspaceName: workspaceNameInput.optional() })
          .parse(input);
        this.rememberWorkspaceName(workspaceName);
        if (!options.contextAssembly) {
          this.cache?.recordUsedChannel(p.channelId);
          if (!options.contextOffline) this.scheduleCacheRefresh(250);
        }
        if (options.contextOffline) {
          options.context = this.cache
            ? await offlineContext(this.cache, p.channelId, p.parentThreadId, {
                query: options.prompt,
              })
            : undefined;
          options.contextCursor = undefined;
          options.contextComposition = undefined;
          options.contextLocation = undefined;
        }
        if (this.connection(p.harness) !== p.connectionId)
          throw new LocalError(
            "invalid_connection",
            "Choose this account's harness connection.",
            403,
          );
        const remoteId = z
          .object({ remoteThreadId: z.uuid().optional() })
          .parse(input).remoteThreadId;
        const remote = remoteId
          ? await this.cache?.remoteRoot(remoteId)
          : undefined;
        if (
          remoteId &&
          (!remote ||
            remote.projectId !== p.projectId ||
            remote.channelId !== p.channelId)
        )
          throw new LocalError(
            "not_found",
            "This private thread is unavailable.",
            404,
          );
        const cache = this.cache;
        const restoreId =
          remote?.id ??
          (parentId && !this.store.hasThread(parentId) ? parentId : undefined);
        const source =
          restoreId && cache
            ? await remoteConversation(cache, restoreId, p.channelId)
            : undefined;
        if (remote) restored = source;
        let parent: PrivateThread | undefined;
        if (parentId) {
          if (this.store.hasThread(parentId))
            parent = this.store.thread(parentId);
          else {
            const authorized = await cache?.remoteRoot(parentId);
            if (
              !authorized ||
              authorized.projectId !== p.projectId ||
              authorized.channelId !== p.channelId ||
              !source?.root.isPrivate
            )
              throw new LocalError(
                "not_found",
                "Private parent conversation not found.",
                404,
              );
            parent = {
              ...p,
              id: parentId,
              parentThreadId: source.root.parentThreadId,
              sessionId: null,
              imported: true,
              body: source.root.body,
              createdAt: source.root.createdAt,
              side: source.side,
              cwd: p.projectId
                ? (await this.projects.resolve(p.projectId)).root
                : await this.ensureWorkspaceFolder(workspaceName),
            };
          }
        }
        if (
          parent &&
          (parent.channelId !== p.channelId || parent.projectId !== p.projectId)
        )
          throw new LocalError(
            "wrong_location",
            "The parent conversation is unavailable here.",
            409,
          );
        const tid = remote?.id ?? postId();
        if (remote && this.store.list().some((t) => t.id === tid))
          throw new LocalError(
            "already_open",
            "This thread already exists on this device.",
            409,
          );
        const cwd = p.projectId
          ? (await this.projects.resolve(p.projectId)).root
          : parent
            ? await verifyExistingDirectory(parent.cwd)
            : await this.ensureWorkspaceFolder(workspaceName);
        if (parent && cwd !== parent.cwd)
          throw new LocalError(
            "folder_changed",
            "Reconnect the parent conversation's original project folder.",
          );
        // A frozen boundary can outlive every native session. Never capture
        // freshly revoked cache rows just because a file exists on disk.
        const authorized =
          source ??
          (parent && cache && this.store.rootSynced(parent)
            ? await remoteConversation(cache, parent.id, p.channelId)
            : undefined);
        if (parent && authorized) {
          checkSession();
          if (this.store.hasThread(parent.id)) {
            reconcileAuthenticated(
              this.store,
              parent,
              authorized.messages,
              this.ownerId,
            );
            if (
              edit &&
              this.store.retries.checkpoints
                .redacted(parent.id)
                .has(edit.promptId)
            )
              throw new LocalError(
                "prompt_unavailable",
                "The original prompt is no longer available.",
                409,
              );
          }
          parent.side = orderedSide(authorized.side, authorized.sidePairs);
        }
        const history = parent ? (authorized?.messages ?? []) : [];
        if (parent) {
          const root = history.find(
            (row) => row.metadata.thread_id === parent.id,
          );
          if (
            root &&
            (root.metadata.author !== this.ownerId ||
              root.metadata.visibility !== "private")
          )
            throw new LocalError(
              "not_found",
              "Private parent conversation not found.",
              404,
            );
          if (p.parentThreadId && p.parentThreadId !== parent.id)
            await this.verifyReplyParent(parent, p.parentThreadId, history);
        }
        t = {
          ...p,
          channelDisplay: p.channelDisplay ?? parent?.channelDisplay,
          side: parent
            ? edit
              ? beforePromptBoundary(this.store, parent, history, edit.promptId)
              : frozen
                ? frozen(parent, authorized?.messages, authorized?.pairs)
                : captureBoundary(this.store, parent, history)
            : source?.side,
          parentThreadId:
            remote && source ? source.root.parentThreadId : p.parentThreadId,
          id: tid,
          cwd,
          sessionId: null,
          imported: !!remote,
          // Discovery can contain neutralized labels. Only the freshly
          // authorized import is a source for the restored root body.
          body:
            remote && source
              ? source.root.body
              : startSide
                ? options.prompt
                : "",
          createdAt: remote?.createdAt ?? new Date().toISOString(),
        };
        if (t.side && parent && !this.store.hasThread(parent.id)) {
          const external = parent.side
            ? parent.side.external
            : {
                channelId: parent.channelId,
                threadId: parent.parentThreadId ?? undefined,
                excludeThreadIds: [parent.id],
              };
          if (external)
            t.side.external = {
              ...external,
              excludeThreadIds: [...external.excludeThreadIds, t.id],
            };
        }
      } else {
        t = this.store.thread(where.parse(input).threadId);
        if (
          t.projectId &&
          (await this.projects.resolve(t.projectId)).root !== t.cwd
        )
          throw new LocalError(
            "folder_changed",
            "Reconnect this thread's original project folder.",
          );
        if (!t.projectId) await verifyExistingDirectory(t.cwd);
      }
      // A resume can continue the same native session while posting under
      // an existing reply.
      const resuming = name === "local.agent.reply" || t.imported;
      const selected = resuming
        ? z.object({ parentThreadId: z.uuid().nullish() }).parse(input)
            .parentThreadId
        : undefined;
      const parentThreadId =
        selected && selected !== t.id ? selected : undefined;
      if (parentThreadId) await this.verifyReplyParent(t, parentThreadId);
      if (review) {
        const receipt = this.store.plans.receipt(review);
        if (receipt) return receipt;
        this.store.plans.verify(review, this.store.runs(t.id).at(-1));
      }
      checkSession();
      const fresh = name !== "local.agent.reply";
      const switching = options.harness && t.harness !== options.harness;
      if (
        switching &&
        options.harness &&
        !queueing &&
        options.connectionId === this.connection(options.harness) &&
        readAgentPreferences(this.store.db)?.agents.some(
          (agent) =>
            agent.harness === options.harness &&
            agent.connectionId === options.connectionId &&
            agent.model === options.model &&
            agent.aiModelId === options.aiModelId,
        )
      ) {
        // A different registered adapter must not inherit a native session,
        // subscription, approval policy or plan mode from the previous one.
        t = {
          ...t,
          harness: options.harness,
          connectionId: options.connectionId,
          sessionId: null,
          model: options.model ?? null,
          settings: undefined,
          planMode: false,
        };
      } else if (
        switching ||
        (options.connectionId && t.connectionId !== options.connectionId)
      ) {
        throw new LocalError(
          "invalid_connection",
          "Choose this thread's harness connection.",
          403,
        );
      }
      if (
        reviewTarget &&
        ((t.harness !== "codex" && t.harness !== "work-system") || queueing)
      )
        throw new LocalError(
          "review_unavailable",
          "Review is available when a Codex or Work System agent is idle.",
          409,
        );
      const settings: PromptSettings = {
        harness: t.harness,
        model: options.model ?? t.settings?.model ?? t.model,
        effort:
          options.effort === undefined
            ? (t.settings?.effort ?? null)
            : options.effort,
        permissionMode:
          options.permissionMode ?? t.settings?.permissionMode ?? "ask",
        planMode: options.planMode ?? t.planMode ?? false,
      };
      await this.ensureSupportedHarness(t.harness);
      const previous = resuming ? this.store.runs(t.id).at(-1) : undefined;
      const aiModelId =
        options.aiModelId ??
        (!options.connectionId && settings.model === previous?.settings?.model
          ? previous?.aiModelId
          : undefined);
      // The run keeps the Agent's action settings from when it starts or is
      // queued. Later changes in Agents apply to the next run (04 9-13).
      settings.actionApprovals = registeredActionApprovals(this.store.db, {
        harness: t.harness,
        connectionId: t.connectionId,
        model: settings.model,
        aiModelId,
      });
      const agentName =
        options.agentName ??
        registeredAgentName(this.store.db, {
          harness: t.harness,
          connectionId: t.connectionId,
          model: settings.model,
          aiModelId,
        });
      if (queueing) {
        const { requestId } = z.object({ requestId: z.uuid() }).parse(input);
        return this.store.transaction(() => {
          if (fresh) this.store.saveThread(t, false);
          if (restored) this.store.seedImportedReplies(t, restored.messages);
          return this.store.queue.enqueue(
            t,
            requestId,
            options.prompt,
            settings,
            parentThreadId,
            offer,
            aiModelId,
            agentName,
            options.pluginContexts,
          );
        });
      }
      if (options.planMode !== undefined) t.planMode = options.planMode;
      if (edit) {
        const receipt = editReceipt(this.store.db, edit);
        if (receipt) return receipt;
        editSource(this.store, edit);
      }
      let modelAccess:
        | Awaited<ReturnType<Agents["checkAvailableModel"]>>
        | undefined;
      let reservation:
        | Awaited<ReturnType<typeof reserveDirectPrompt>>
        | undefined;
      if (direct) {
        modelAccess = await this.checkAvailableModel(
          direct.harness,
          direct.connectionId,
          direct.model,
          direct.aiModelId,
          settings.effort,
        );
        checkSession();
        originalThread(this.store, direct, this.ownerId, this.workspaceId);
        const prior = pluginPromptReceipt(this.store.db, direct);
        if (prior) return prior;
        const ready = () => {
          checkSession();
          originalThread(this.store, direct, this.ownerId, this.workspaceId);
          verifyPluginModel(this.store, direct);
          if (this.busy(t.id) && !pluginPromptReceipt(this.store.db, direct))
            throw new LocalError(
              "turn_running",
              "A turn is already running.",
              409,
            );
        };
        reservation = await reserveDirectPrompt(
          direct,
          this.reservePluginPrompt,
          ready,
        );
        checkSession();
        if (
          t.projectId &&
          (await this.projects.resolve(t.projectId)).root !== t.cwd
        )
          throw new LocalError(
            "folder_changed",
            "Reconnect this thread's original project folder.",
          );
        checkSession();
        originalThread(this.store, direct, this.ownerId, this.workspaceId);
        const accepted = pluginPromptReceipt(
          this.store.db,
          direct,
          reservation.promptId,
        );
        if (accepted) return accepted;
      }
      let opening: PreparedStart | undefined;
      if (options.contextAssembly) {
        const cache = this.cache;
        const current = () => {
          checkSession();
          request?.throwIfAborted();
          if (
            !this.canAssembleContext ||
            this.cache !== cache ||
            this.openingEpoch !== openingEpoch
          )
            throw new LocalError(
              "context_unavailable",
              "The desktop account changed.",
              409,
            );
        };
        current();
        if (!cache)
          throw new LocalError(
            "context_unavailable",
            "This conversation is unavailable.",
            409,
          );
        opening = await prepareDeviceStart(
          cache,
          t,
          settings,
          options.prompt,
          options.pluginContexts,
          aiModelId
            ? undefined
            : this.windows.get(
                `${t.connectionId}/${settings.model ?? t.model}`,
              ),
          current,
        );
        current();
        cache.recordUsedChannel(t.channelId);
        this.scheduleCacheRefresh(250);
      }
      const run = this.store.transaction(() => {
        // Decide at the commit that precedes startRun so earlier awaits cannot let two runs start.
        if (!direct && this.busy(t.id))
          throw new LocalError(
            "turn_running",
            "A turn is already running.",
            409,
          );
        if (direct) {
          const root = originalThread(
            this.store,
            direct,
            this.ownerId,
            this.workspaceId,
          );
          verifyPluginModel(this.store, direct);
          if (direct.aiModelId && !modelAccess?.direct)
            this.modelBindings.require(
              direct.connectionId,
              modelAccess?.email,
              direct.aiModelId,
              direct.model,
            );
          if (
            this.busy(t.id) ||
            root.sessionId !== t.sessionId ||
            root.cwd !== t.cwd
          )
            throw new LocalError(
              "conflict",
              "The original session changed. Try again.",
              409,
            );
        }
        if (fresh || switching || options.planMode !== undefined)
          this.store.saveThread(t, fresh && !t.imported);
        if (restored) this.store.seedImportedReplies(t, restored.messages);
        const next = this.store.newRun(
          t,
          options.prompt,
          startSide,
          settings,
          parentThreadId,
          // A composer that read the settings before this device's previous
          // send was acknowledged still continues from that send (04 4-7).
          resuming
            ? Math.max(
                options.settingsRevision ?? 0,
                this.store.delivery.choiceRevision(t.id),
              )
            : 0,
          aiModelId,
          reservation,
          agentName,
        );
        // Persist only the need to reassemble if setup is interrupted before
        // the adapter opens. No text or receipt is committed at registration.
        if (opening) this.store.retries.checkpoints.invalidate(t.id);
        if (reviewTarget) {
          next.reviewTarget = reviewTarget;
          this.store.saveRun(next);
        }
        if (direct)
          this.store.db
            .prepare(
              "INSERT INTO plugin_prompt_receipts(request_id,digest,run_id,prompt_id) VALUES(?,?,?,?)",
            )
            .run(direct.requestId, direct.digest, next.id, next.promptId);
        this.store.delivery.widgets.freeze(next.id, t.connectionId, offer);
        if (edit) recordEdit(this.store.db, edit, next);
        this.store.retries.remember(
          next,
          undefined,
          withMcp || !!offer?.tools.length,
          options.contextOffline,
        );
        this.store.retries.plugins.remember(next.id, options.pluginContexts);
        if (review) {
          this.store.plans.record(review, next);
          this.store.events.append(
            next,
            "notification",
            "workSystem/plan/reviewed",
            {
              sourceRunId: review.runId,
              itemId: review.itemId,
              revision: review.revision,
              action: review.action,
              feedback: review.feedback,
            },
            { threadId: t.sessionId },
          );
        }
        return next;
      });
      const mcp = options.mcpToken
        ? {
            url: new URL("/mcp", this.serverOrigin).href,
            token: options.mcpToken,
          }
        : undefined;
      this.startRun(
        t,
        run,
        async () => (edit ? this.freshMcp(t) : mcp),
        options,
        undefined,
        restored,
        opening,
      );
      return edit
        ? {
            threadId: t.id,
            runId: run.id,
            answerId: run.answerId,
            requestId: edit.requestId,
          }
        : { threadId: t.id, runId: run.id };
    }
    const t = this.store.thread(where.parse(input).threadId);
    if (name === "local.agent.retry") {
      const p = retryInput.parse(input);
      const prior = this.store.retries.receipt(p);
      if (prior) return prior;
      if (
        t.projectId &&
        (await this.projects.resolve(t.projectId)).root !== t.cwd
      )
        throw new LocalError(
          "folder_changed",
          "Reconnect this thread's original project folder.",
        );
      if (!t.projectId) await verifyExistingDirectory(t.cwd);
      const source = this.store.runs(t.id).find((r) => r.id === p.runId);
      const offer =
        source && this.store.retries.input(source).withMcp && this.toolOffer
          ? await this.toolOffer()
          : undefined;
      checkSession();
      await this.ensureSupportedHarness(t.harness);
      // Folder resolution may have yielded to a duplicate click or account switch.
      const repeated = this.store.retries.receipt(p);
      if (repeated) return repeated;
      if (this.busy(t.id))
        throw new LocalError("turn_running", "A turn is already running.", 409);
      const run = this.store.transaction(() => {
        const next = this.store.retries.create(t, p);
        this.store.delivery.widgets.freeze(next.id, t.connectionId, offer);
        return next;
      });
      const original = this.store.retries.input(run);
      this.startRun(t, run, async () => {
        return original.withMcp ? this.freshMcp(t) : undefined;
      });
      return {
        threadId: t.id,
        runId: run.id,
        answerId: run.answerId,
        requestId: p.requestId,
      };
    }
    if (name === "local.agent.compact") {
      const p = compactInput.parse(input);
      const prior = this.compactions.receipt(p);
      if (prior) return prior;
      // The harness opens the session in the thread's folder, as a retry would.
      if (
        t.projectId &&
        (await this.projects.resolve(t.projectId)).root !== t.cwd
      )
        throw new LocalError(
          "folder_changed",
          "Reconnect this thread's original project folder.",
        );
      if (!t.projectId) await verifyExistingDirectory(t.cwd);
      checkSession();
      await this.ensureSupportedHarness(t.harness);
      return this.compact(t, p);
    }
    if (name === "local.agent.queueList")
      return {
        rows: this.store.queue.list(t.id),
        notDelivered: this.steering.notDelivered(t.id),
      };
    if (name === "local.agent.dismissNotDelivered")
      return this.steering.dismiss(
        t.id,
        z.object({ promptId: z.uuid() }).parse(input).promptId,
      );
    if (name === "local.agent.queueResult")
      return this.store.queue.receipt(
        t.id,
        z.object({ requestId: z.uuid() }).parse(input).requestId,
      );
    if (name === "local.agent.cancelQueued")
      return this.store.queue.change("cancel", input);
    if (name === "local.agent.editQueued") {
      const p = z
        .object({
          prompt: text,
          settings: promptSettings,
          aiModelId: z.uuid().nullish(),
          agentName: agentPostName.optional(),
        })
        .parse(input);
      if (p.settings.harness !== t.harness)
        throw new LocalError(
          "harness_policy",
          "Choose supported settings for this thread.",
        );
      // An edited prompt takes this device's Agent settings, not the client's.
      p.settings.actionApprovals = registeredActionApprovals(this.store.db, {
        harness: t.harness,
        connectionId: t.connectionId,
        model: p.settings.model,
        aiModelId: p.aiModelId ?? undefined,
      });
      p.agentName ??= registeredAgentName(this.store.db, {
        harness: t.harness,
        connectionId: t.connectionId,
        model: p.settings.model,
        aiModelId: p.aiModelId ?? undefined,
      });
      return this.store.queue.change("edit", input, p);
    }
    if (name === "local.agent.promptSettings") {
      const last = this.store.runs(t.id).at(-1);
      // A run that has not ended already carries the settings the thread
      // continues with, before its harness session takes them (04 4-7).
      const current =
        last?.settings && !last.endedAt ? last.settings : t.settings;
      return {
        revision: this.store.delivery.choiceRevision(t.id),
        aiModelId: last?.aiModelId,
        connectionId: t.connectionId,
        harness: t.harness,
        model: current?.model ?? t.model,
        effort: current?.effort ?? null,
        permissionMode: current?.permissionMode ?? "ask",
        planMode: t.planMode ?? false,
      };
    }
    if (name === "local.agent.sessionRequests")
      return this.store.sessions.list(t.id);
    if (name === "local.agent.respondSessionRequest")
      return this.store.sessions.respond(sessionResponse.parse(input));
    if (name === "local.agent.read") {
      const history = t.imported
        ? await this.readCache((cache) => cache.history(t.id, t.channelId))
        : undefined;
      // The export can outlive a run, compaction or deletion. Read the local
      // fields together after waiting for the imported projection.
      const current = t.imported ? this.store.thread(t.id) : t;
      if (current.channelId !== t.channelId || current.imported !== t.imported)
        throw new LocalError(
          "not_found",
          "This conversation is unavailable.",
          404,
        );
      const a = this.active.get(t.id);
      return {
        ownerId: this.ownerId,
        rootSynced: this.store.rootSynced(current),
        pendingReplyIds: this.store.pendingReplyIds(t.id),
        sync: this.store.syncState(t.id),
        canSteer: !!a?.steer,
        // Compact context needs a harness session to compact (04 4-16).
        canCompact: this.hasContext(current),
        // The composer lists skills again after Codex reports a change (04 4-15).
        skillsRevision: this.skillsRevision,
        compactions: this.compactions.list(t.id),
        fileRestores: this.fileRestores.list(t.id),
        // The private restore snapshot contains frozen references and an
        // upload manifest. Neither belongs to the ordinary thread view.
        thread: {
          ...current,
          side: undefined,
          kind: current.side ? "side" : "main",
        },
        history: current.imported
          ? (history ?? [])
          : this.store.remoteReplies(t.id).map((reply) => ({
              role: "user",
              metadata: {
                thread_id: reply.id,
                parent_id: reply.parentId,
                author: reply.author,
                agent: reply.agent,
                posted_at: reply.postedAt,
                visibility: reply.visibility,
              },
              content: [{ text: reply.body }],
            })),
        runs: this.store
          .runs(t.id)
          .map((r) => this.store.delivery.widgets.display(r)),
        requests: [
          ...(a?.native?.cards() ?? []),
          ...(a?.claude?.cards() ?? []),
          ...(a?.actions?.cards() ?? []),
        ],
        approvals: a?.native?.approvals() ?? a?.claude?.approvals() ?? [],
      };
    }
    const a = this.active.get(t.id);
    if (name === "local.agent.steer")
      return this.steering.submit(steerInput.parse(input), a?.steer);
    if (name === "local.agent.respond") {
      const response = responseInput.parse(input);
      if (!a || a.run.id !== response.runId) throw expired();
      if (a.actions?.owns(response.requestId))
        return a.actions.respond(response);
      if (a.claude?.owns(response.requestId)) return a.claude.respond(response);
      if (!a.native) throw expired();
      a.native.respond(
        response.requestId,
        response.result,
        response.responseId,
        response.feedback,
      );
      if (response.feedback) return a.native.sendFeedback(response.responseId);
      return { ok: true };
    }
    if (name === "local.agent.retryFeedback") {
      const args = z
        .object({ runId: z.uuid(), responseId: z.uuid() })
        .parse(input);
      if (!a?.native || args.runId !== a.run.id) throw expired();
      return a.native.sendFeedback(args.responseId);
    }
    if (name === "local.agent.stop" && a) {
      const { runId } = z.object({ runId: z.uuid().optional() }).parse(input);
      if (runId && a.run.id !== runId) throw expired();
      a.actions?.close();
      try {
        await a.interrupt();
      } finally {
        this.finish(a, "interrupted");
      }
      return { ok: true };
    }
    if (name === "local.agent.approve" && a) {
      const { requestId, decision } = z
        .object({
          requestId: id,
          decision: z.enum(["allow", "deny", "session"]),
        })
        .parse(input);
      if (
        a.native?.compatibility(requestId, decision) ||
        a.claude?.compatibility(requestId, decision)
      )
        return { ok: true };
      throw new LocalError(
        "approval_expired",
        "This approval is no longer pending.",
        409,
      );
    }
    throw new LocalError("not_found", "Unknown command or finished turn.", 404);
  }
  private async ensureClaudeVersion(binary: HarnessExecutable) {
    const version = await readHarnessVersion(binary, this.projects.dir);
    checkSession();
    if (isClaudeVersionUnsupported(version))
      throw new LocalError(
        "unsupported_version",
        claudeCodeMinVersionMessage,
        409,
      );
  }
  private async ensureSupportedHarness(harness: PrivateThread["harness"]) {
    if (harness !== "claude") return;
    const binary = await this.executables
      .resolve("claude")
      .catch(() => undefined);
    if (!binary) return;
    await this.ensureClaudeVersion(binary);
  }
  private async checkAvailableModel(
    harness: PrivateThread["harness"],
    connectionId: string,
    model: string,
    aiModelId?: string,
    effort?: string | null,
  ) {
    if (harness === "work-system" && !aiModelId)
      throw new LocalError(
        "not_connected",
        "Choose a bound AI Model registration.",
        409,
      );
    const status = await this.inspect({ harness, aiModelId });
    checkSession();
    if ("versionUnsupported" in status && status.versionUnsupported)
      throw new LocalError(
        "unsupported_version",
        claudeCodeMinVersionMessage,
        409,
      );
    const direct = await this.resolveDirectModel(
      harness,
      connectionId,
      aiModelId,
      model,
      effort,
    );
    checkSession();
    if (direct && status.state === "ready") return { direct: true };
    if (aiModelId && harness !== "work-system")
      this.modelBindings.require(
        connectionId,
        status.account?.email,
        aiModelId,
        model,
      );
    const available = status.models.find((m) => m.model === model);
    if (
      status.state !== "ready" ||
      !available ||
      (effort &&
        !available.supportedReasoningEfforts.some(
          (e) => e.reasoningEffort === effort,
        ))
    )
      throw new LocalError(
        "model_unavailable",
        "Choose a model and reasoning effort available on this device.",
        409,
      );
    return { email: status.account?.email };
  }
  // The harness card's connection (rule 1-2), with the sign-in in progress or its failure (rule 1-3).
  private async connectionStatus(input: unknown) {
    const { harness } = z
      .object({ harness: harnessName.default("codex") })
      .parse(input);
    if (harness === "work-system") return this.inspect(input);
    if (this.signIn.signingIn(harness))
      return {
        harness,
        path: (await this.executables.resolve(harness)).path,
        connectionId: this.connection(harness),
        state: "signing_in",
        models: [],
        boundModels: [],
      };
    const result = await this.inspect(input);
    checkSession();
    if (result.state === "ready") this.signIn.forget(harness);
    const signInError =
      result.state === "signed_out" ? this.signIn.failure(harness) : undefined;
    return {
      ...result,
      ...(signInError ? { signInError } : {}),
      boundModels: this.modelBindings.list(
        result.connectionId,
        result.account?.email,
      ),
    };
  }
  private async inspect(input: unknown) {
    const { harness, aiModelId, includeLimits } = z
      .object({
        harness: harnessName.default("codex"),
        aiModelId: z.uuid().optional(),
        includeLimits: z.boolean().optional(),
      })
      .parse(input);
    if (harness === "work-system") {
      const connectionId = this.connection(harness);
      const subscription =
        !aiModelId || this.modelBindings.has(connectionId, aiModelId);
      const status = subscription
        ? await this.chatGPTPlan?.inspect()
        : undefined;
      const bindings = this.modelBindings.list(
        connectionId,
        status?.account?.email,
      );
      const bound = bindings.find((b) => b.aiModelId === aiModelId);
      const available = subscription
        ? (status?.models ?? []).filter(
            (m) => !aiModelId || bound?.modelIds.includes(m.id),
          )
        : aiModelId && this.piCatalog
          ? await this.piCatalog(aiModelId)
          : [];
      checkSession();
      return {
        harness,
        connectionId: this.connection(harness),
        path: "",
        state: status?.state ?? (available.length ? "ready" : "not_connected"),
        account: status?.account,
        error: status?.error,
        signInError: status?.signInError,
        // The Work System harness plans with read-only tools (04 5-10).
        planModeSupported: true,
        models: available.map((m) => ({
          model: m.id,
          displayName: m.displayName,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [],
        })),
        boundModels: subscription
          ? bindings
          : aiModelId && available.length
            ? [{ aiModelId, modelIds: available.map((m) => m.id) }]
            : [],
      };
    }
    const binary = await this.executables.resolve(harness);
    const { path } = binary;
    checkSession();
    const connectionId = this.connection(harness);
    if (harness === "claude") {
      const version = await readHarnessVersion(binary, this.projects.dir);
      checkSession();
      if (isClaudeVersionUnsupported(version)) {
        return {
          harness,
          path,
          connectionId,
          version,
          minVersion: CLAUDE_CODE_MIN_VERSION,
          versionUnsupported: true,
          error: claudeCodeMinVersionMessage,
          state: "error" as const,
          account: undefined,
          planModeSupported: false,
          models: [],
        };
      }
      const info = await inspectClaude(binary, this.projects.dir);
      this.rememberWindows(connectionId, info.models);
      return {
        harness,
        path,
        connectionId,
        version,
        // Claude Code runs a Plan mode prompt with mode=plan (04 4-17, 5-10).
        planModeSupported: true,
        ...info,
      };
    }
    const rpc = new Codex(binary, this.projects.dir);
    try {
      const init = await rpc.initialize();
      const acc = await rpc.rpc("account/read", { refreshToken: false });
      if (!acc.account)
        return {
          harness,
          path,
          connectionId,
          state: "signed_out",
          account: undefined,
          models: [],
        };
      const [models, modes, version] = await Promise.all([
        rpc.rpc("model/list", {}),
        rpc.collaborationModes().catch(() => []),
        (async () =>
          initializeVersion(init) ??
          (await readHarnessVersion(binary, this.projects.dir)))(),
      ]);
      this.rememberWindows(connectionId, models.data);
      const planModeSupported = ["plan", "default"].every((mode) =>
        modes.some((m) => m.mode === mode),
      );
      void this.harnessProjects.enable().catch(() => {});
      return {
        harness,
        path,
        connectionId,
        version,
        state: "ready",
        planModeSupported,
        ...(includeLimits && {
          accountWindows: accountWindows(
            [],
            await rpc.rpc("account/rateLimits/read", {}).catch(() => null),
            new Date().toISOString(),
            true,
          ),
        }),
        account: z
          .object({
            type: z.string(),
            email: z.string().nullish(),
            planType: z.string().nullish(),
          })
          .parse(acc.account),
        models: z
          .array(
            z.object({
              model: z.string(),
              displayName: z.string(),
              defaultReasoningEffort: z.string().nullish(),
              supportedReasoningEfforts: z.array(
                z.object({ reasoningEffort: z.string() }),
              ),
            }),
          )
          .parse(models.data),
      };
    } finally {
      rpc.close();
    }
  }
  private async verifyReplyParent(
    t: PrivateThread,
    parentId: string,
    history?: CacheMessage[],
  ) {
    if (
      this.store
        .runs(t.id)
        .some((r) => r.promptId === parentId || r.answerId === parentId)
    )
      return;
    const cached =
      history ??
      (await this.readCache((cache) => cache.history(t.id, t.channelId)));
    if (cached?.some((row) => row.metadata.thread_id === parentId)) return;
    if (this.cache) {
      await this.cache.authenticated();
      const post = z.object({
        id: z.string(),
        channelId: z.string(),
        agentPostKind: z.string().nullish(),
        deletedAt: z.string().nullish(),
      });
      const { thread, ancestors } = z
        .object({ thread: post, ancestors: z.array(post) })
        .parse(await this.cache.call("thread.get", { threadId: parentId }));
      if (
        thread.id === parentId &&
        thread.channelId === t.channelId &&
        !thread.deletedAt &&
        [...ancestors, thread].findLast((p) => p.agentPostKind === "thread")
          ?.id === t.id
      )
        return;
    }
    throw new LocalError(
      "wrong_location",
      "The reply is outside the selected conversation.",
      409,
    );
  }
  /** Recomputes the waiting state after a harness or Work System request changes. */
  private settleRequests(a: Active) {
    if (a.closed) return;
    if (a.native) return a.native.state();
    const claude = a.claude?.waiting();
    a.run.state =
      claude === "approval" || a.actions?.cards().length
        ? "waiting_approval"
        : claude === "input"
          ? "waiting_input"
          : "running";
    this.store.saveRun(a.run);
  }
  finish(
    a: Active,
    state: "completed" | "failed" | "interrupted",
    error?: string,
  ) {
    if (a.closed) return;
    a.closed = true;
    a.closeMcp?.();
    a.claude?.close();
    a.run.state = state;
    a.run.error = error
      ? this.store.events.displayText(a.run.id, error).slice(0, 800)
      : null;
    this.store.transaction(() => {
      a.context.finish(state === "completed");
      if (state === "completed") {
        if (a.compacted)
          this.piSummaries.save(
            a.thread.id,
            a.compacted.summary,
            a.compacted.through,
          );
        if (a.thread.sessionId && !a.run.reviewTarget)
          this.store.retries.plugins
            .forRun(a.run.id, a.thread.id)
            .sent(a.thread.sessionId);
      }
      this.store.events.expire(a.run);
      this.steering.settle(a.run.id);
      a.run.endedAt = new Date().toISOString();
      this.store.checkpointFree(a.thread, a.run);
    });
    this.store.events.forgetSkillPaths(a.run.id);
    this.store.attachments.releaseRun(a.run.id);
    this.active.delete(a.thread.id);
    // Closing the device ends every run; nothing waiting on them starts then.
    if (!this.closed && a.thread.projectId) this.runEnded?.(a.thread.projectId);
    if (
      state !== "completed" ||
      !a.sessionRef ||
      !this.store.sessions.retained(a.sessionRef)
    )
      a.stop();
  }
  private async freshMcp(t: PrivateThread) {
    if (!this.actionAccess) return;
    const scope = lifetime.getStore();
    const signal = scope ?? AbortSignal.timeout(5000);
    try {
      const credential = z
        .object({ token: z.string().min(1) })
        .parse(
          await this.actionAccess.human(
            "auth.delegate",
            { agentId: t.connectionId },
            signal,
          ),
        );
      return {
        url: new URL("/mcp", this.serverOrigin).href,
        token: credential.token,
      };
    } catch (error) {
      scope?.throwIfAborted();
      if (disconnected(error)) return;
      if (
        error instanceof TypeError ||
        (error instanceof LocalError && error.status >= 500)
      )
        return;
      throw error;
    }
  }
  private startRun(
    t: PrivateThread,
    run: Run,
    connect: () => Promise<Mcp | undefined>,
    initial?: z.infer<typeof inputOptions>,
    post?: ContextPost,
    restored?: RemoteReplay,
    opening?: PreparedStart,
  ) {
    const context = new DeviceContext(
      this.store,
      t,
      run,
      () => !this.closed && this.active.get(t.id)?.run.id === run.id,
      this.workspaceId,
      this.cache,
      initial,
      post,
      restored,
      opening,
    );
    const a: Active = {
      context,
      thread: t,
      run,
      closed: false,
      stop: () => {},
      interrupt: async () => {},
    };
    this.active.set(t.id, a);
    void connect()
      .then(async (mcp) => {
        if (!a.closed && t.harness !== "work-system") {
          const window = !run.aiModelId
            ? this.windows.get(
                `${t.connectionId}/${run.settings?.model ?? t.model}`,
              )
            : undefined;
          await context.prepare(window);
          context.checkReview();
        }
        if (!a.closed)
          return this.launch(a, mcp, run.settings?.effort ?? undefined);
      })
      .catch((e) =>
        this.finish(
          a,
          "failed",
          e instanceof Error ? e.message : "Harness failed.",
        ),
      );
  }
  startQueued(
    t: PrivateThread,
    run: Run,
    post: (name: string, input: unknown) => Promise<unknown>,
  ) {
    if (this.busy(t.id)) {
      run.state = "interrupted";
      run.error = "Another run has already started on this device.";
      run.endedAt = new Date().toISOString();
      this.store.checkpoint(t, run);
      return;
    }
    this.startRun(
      t,
      run,
      async () => {
        if (
          t.projectId &&
          (await this.projects.resolve(t.projectId)).root !== t.cwd
        )
          throw new Error("Reconnect the original project folder.");
        if (this.active.get(t.id)?.run.id !== run.id)
          throw new Error("This run has ended.");
        const token = z
          .object({ token: z.string().min(1) })
          .parse(
            await post("auth.delegate", { agentId: t.connectionId }),
          ).token;
        return { url: new URL("/mcp", this.serverOrigin).href, token };
      },
      undefined,
      post,
    );
  }
  async launch(a: Active, mcp: Mcp | undefined, effort?: string) {
    const t = a.thread;
    const delivery = a.context;
    const pluginContexts = this.store.retries.plugins.forRun(a.run.id, t.id);
    // 04 8-5 item 2: the place a new session works, read when the run starts.
    const location: RunLocation | undefined = await runLocation(t, {
      workspaceId: this.workspaceId,
      workspaceName: this.workspaceName,
      projects: this.projects,
      sessionCache: this.cache?.dir,
    }).catch(() => undefined);
    if (a.closed) return;
    const promptFor = (sessionId?: string | null) =>
      this.store.retries.input(
        a.run,
        [
          pluginContexts.text(sessionId),
          delivery.revisionNotice,
          delivery.reviewReference,
        ]
          .filter(Boolean)
          .join("\n"),
        sessionId ? undefined : location,
        delivery.text,
      ).prompt;
    // The <location> element already names the folder and the cache.
    const located = (text: string) =>
      text.includes('<work_system_context version="1">\n<location ');
    const displayAnswer = (raw: string) => {
      const text = this.store.events.displayText(a.run.id, raw);
      return t.projectId && text.includes("/") && text.includes("[")
        ? normalizeLocalMarkdownLinks(text, t.cwd)
        : text;
    };
    for (const skill of [pluginAuthoringSkill, workSystemSkill])
      this.store.events.skillPath(a.run.id, skill.path, skill.name, t.harness);
    // A failed sync leaves the run without plugin skills instead of stopping it.
    const pluginSkills = (await this.pluginSkills?.().catch(() => [])) ?? [];
    if (a.closed) return;
    for (const skill of pluginSkills)
      this.store.events.skillPath(a.run.id, skill.path, skill.name);
    if (t.projectId) {
      const identity = await folderIdentity(t.cwd);
      if (a.closed) return;
      a.run.worktreeKey = identity;
      this.store.saveRun(a.run);
    } else {
      await verifyExistingDirectory(t.cwd);
      if (a.closed) return;
    }
    const online = !!mcp;
    const dev = this.devWidgets && {
      widgets: this.devWidgets,
      tools: await this.devWidgets.offers(),
    };
    if (a.closed) return;
    if (
      (mcp ||
        dev?.tools.size ||
        // The local folder and Git tools answer even when the run starts
        // offline (04 9-7).
        this.actionAccess?.repo ||
        this.actionAccess?.location ||
        this.actionAccess?.listChanges ||
        this.store.delivery.widgets
          .offer(a.run.id)
          ?.tools.some((t) => t.runOn === "device")) &&
      this.actionAccess
    ) {
      const actions = new IssueActions(
        this.store,
        t,
        a.run,
        this.actionAccess,
        () => this.settleRequests(a),
        dev,
      );
      a.actions = actions;
      const bridge = await openRunMcp(mcp, actions, (names) => {
        if (!a.closed) this.store.events.trackTools(a.run.id, names);
      });
      if (a.closed) {
        bridge.close();
        return;
      }
      a.closeMcp = bridge.close;
      mcp = bridge.mcp;
    }
    // Without the device connection there is no local proxy, so the server delegation stays out of the harness.
    else mcp = undefined;
    const model = a.run.settings?.model ?? t.model;
    const direct = await this.resolveDirectModel(
      t.harness,
      t.connectionId,
      a.run.aiModelId,
      model,
      effort,
    );
    if (a.closed) return;
    let enabledModels = direct?.modelIds ?? [];
    const checkModelBinding = (email?: string | null) => {
      if (a.run.aiModelId && !direct)
        enabledModels = this.modelBindings.require(
          t.connectionId,
          email,
          a.run.aiModelId,
          model,
        ).modelIds;
    };
    const observeUsage = (usage: MeasuredUsage) => {
      if (!a.run.aiModelId || a.closed) return;
      a.run.modelUsage = enabledModels.includes(usage.modelId)
        ? { aiModelId: a.run.aiModelId, ...usage }
        : undefined;
      this.store.saveRun(a.run);
    };
    if (t.harness === "work-system") {
      const stop = new AbortController();
      a.stop = () => stop.abort();
      a.interrupt = async () => {
        stop.abort();
      };
      const connection = await this.workSystemConnection(
        t,
        a.run.aiModelId,
        model,
        checkModelBinding,
      );
      if (a.closed) return;
      await delivery.prepare(connection.model.contextWindow);
      delivery.checkReview();
      const { piTurn } = await import("./pi-turn.ts");
      if (a.closed) return;
      const native = { threadId: t.id, turnId: a.run.id };
      // The thread keeps the run's model, effort and permission until the next
      // change, like a Codex or Claude session (04 4-7).
      t.model = model;
      t.settings = a.run.settings;
      this.store.saveThread(t, false);
      const readAttachments = (request?: RequestedAttachment) =>
        projectAttachments(
          this.store,
          this.cache,
          t,
          a.run,
          connection.model.input.includes("image"),
          () => {
            stop.signal.throwIfAborted();
            checkSession();
            if (
              a.closed ||
              this.store.parentSyncState(a.run.promptId) === "rejected"
            )
              throw new LocalError("not_found", "Attachment unavailable.", 404);
          },
          request,
        );
      const attachments = await readAttachments();
      const actions = a.actions,
        access = this.actionAccess;
      const readAttachment =
        t.projectId && online && access && actions
          ? (id: string) =>
              readAttachments({
                id,
                read: (name, input) => {
                  if (name !== "attachment.get" && name !== "attachment.read")
                    throw new LocalError(
                      "not_found",
                      "Attachment unavailable.",
                      404,
                    );
                  // Project attachment_get overrides the bridge. Delegate
                  // only once a tool actually opens the attachment.
                  return actions.withRunToken((credential) =>
                    access.call(credential, name, input, stop.signal),
                  );
                },
              })
          : undefined;
      const requests = new NativeRequests(
        this.store,
        a.run,
        undefined,
        () => !!a.actions?.cards().length,
      );
      a.native = requests;
      requests.currentTurn = a.run.id;
      const { workSystemSkillPrompt } = await import("./pi/project-context.ts");
      const { reviewPrompt } = await import("./pi/review.ts");
      // Review asks the reviewer with Codex's prompt for the picked target (04 4-15).
      const prompt = a.run.reviewTarget
        ? await reviewPrompt(a.run.reviewTarget, t.cwd)
        : await workSystemSkillPrompt(
            a.run.prompt,
            promptFor(t.sessionId),
            t.cwd,
          );
      if (a.closed) return;
      // Work System harness events take Codex's shapes so the work log reads them alike (04 3-6).
      const notify = (
        method: string,
        params: Fields,
        itemId: string | undefined,
        parent: string | undefined,
      ) => {
        if (a.closed) return;
        this.store.events.append(
          a.run,
          "notification",
          method,
          params,
          parent
            ? {
                threadId: parent,
                turnId: a.run.id,
                itemId,
                parentItemId: subagentItemId(parent),
              }
            : { ...native, itemId },
        );
      };
      const summary = (
        agentThreadId: string,
        update: Fields,
        parent: string | undefined,
      ) => {
        if (a.closed) return;
        this.store.events.append(
          a.run,
          "notification",
          "workSystem/subagent/updated",
          update,
          {
            ...native,
            itemId: subagentItemId(agentThreadId),
            subagentRecord: "summary",
            ...(parent && { parentItemId: subagentItemId(parent) }),
          },
        );
      };
      const context = this.piContext(t, delivery.priorRuns);
      if (delivery.reviewReference) context.planFor = () => undefined;
      const { workSystemTools } = await import("./pi-work-system-tools.ts");
      const { userMcpServers } = await import("./pi/user-mcp.ts");
      // The Work System MCP tools reach the model through the same run bridge as Codex's (04 9-7).
      // The user's own MCP servers come from the Codex configuration on this device (04 1-13).
      const [workSystem, userMcp] = await Promise.all([
        mcp
          ? workSystemTools(mcp, {
              reserved: readAttachment ? ["attachment_get"] : [],
              hidden: (params) => !!a.actions?.hidesNotification(params),
              signal: stop.signal,
            })
          : undefined,
        userMcpServers({ reserved: [], signal: stop.signal }),
      ]);
      const extraTools = (ctx: PiToolContext) => [
        ...(workSystem?.(ctx) ?? []),
        ...userMcp.tools(ctx),
      ];
      const side = delivery.side;
      const imported = await sideInjectionHistory(
        side?.history ?? [],
        cachedHistory(delivery.messages),
        side?.parentAiThreadId ?? t.id,
        t.id,
        delivery.historyCache,
        delivery.historyOptions,
      ).catch(async (error: unknown) => {
        await userMcp.close();
        throw error;
      });
      if (a.closed) {
        await userMcp.close();
        return;
      }
      const turn = await piTurn(connection, {
        beforeSend: async () => {
          await delivery.beforeSend();
          delivery.dispatch();
        },
        query: a.run.prompt,
        sideHistory: side ? referenceText(imported.parent) : undefined,
        importedHistory: referenceText(imported.child) || undefined,
        extraTools,
        prompt: attachments.lines.length
          ? prompt +
            "\n\nWork System attachments:\n" +
            attachments.lines.join("\n")
          : prompt,
        images: attachments.images,
        ask: (questions) => requests.ask(questions, stop.signal),
        readAttachment,
        instructions: agentInstructions(a.run.settings, !!t.side),
        ...context,
        onCompacted: (summary, through) => {
          if (!a.closed) a.compacted = { summary, through };
        },
        signal: stop.signal,
        onText: (text) => {
          if (a.closed) return;
          a.run.answer = displayAnswer(text);
          this.store.checkpoint(t, a.run);
        },
        threadId: t.id,
        tools: {
          cwd: t.cwd,
          permission: a.run.settings?.permissionMode ?? "ask",
          approve: async ({ method, ...params }) => {
            const { result, feedback } = await requests.request(
              method,
              params,
              stop.signal,
            );
            const decision = z
              .enum(["accept", "acceptForSession", "decline", "cancel"])
              // An MCP tool card answers with an action (04 5-8).
              .parse(
                method === "mcpServer/elicitation/request"
                  ? result.action
                  : result.decision,
              );
            // Cancel on an approval card stops the turn, as it does in Codex.
            if (decision === "cancel") this.finish(a, "interrupted");
            return { decision, ...(feedback && { feedback }) };
          },
          record: recorder(notify, summary),
          files: {
            keep: (path) => this.piFiles.keep(a.run.id, path),
            wrote: (path, content) =>
              this.piFiles.wrote(a.run.id, path, content),
          },
        },
        planMode: a.run.planMode === true,
        review: !!a.run.reviewTarget,
        effort: a.run.settings?.effort,
        onSteer: (steer) => {
          a.steer = {
            run: a.run,
            turnId: a.run.id,
            send: async (p) => {
              if (a.closed || !steer(p.promptId, p.prompt))
                throw new LocalError(
                  "harness_error",
                  "This run can’t accept more input.",
                  409,
                );
              return { turnId: a.run.id };
            },
          };
        },
        steered: (promptId) => {
          if (!a.closed) this.steering.confirm(promptId, a.run, t.id, a.run.id);
        },
        // Token use and context size take Codex's thread/tokenUsage shapes (04 3-6).
        onUsage: ({ inputTokens, outputTokens, context }) => {
          if (a.closed) return;
          observeUsage({
            modelId: connection.model.id,
            inputTokens,
            outputTokens,
          });
          const snapshot =
            context &&
            contextSnapshot(
              {
                last: context,
                total: {
                  inputTokens,
                  outputTokens,
                  totalTokens: inputTokens + outputTokens,
                },
                modelContextWindow: context.window,
              },
              new Date().toISOString(),
            );
          if (!snapshot) return;
          a.run.contextUsage = snapshot;
          this.store.saveRun(a.run);
        },
        onAccountLimits: (raw) => {
          if (a.closed) return;
          a.run.accountLimits = accountWindows(
            a.run.accountLimits ?? [],
            raw,
            new Date().toISOString(),
            false,
          );
          this.store.saveRun(a.run);
        },
        // The run's own MCP servers stop with it.
      }).finally(userMcp.close);
      if (a.closed) return;
      a.run.answer = displayAnswer(turn.answer);
      this.store.events.append(
        a.run,
        "notification",
        "work-system/answerCompleted",
        {
          ...(connection.chatGPTPlan && {
            providerTerminal: "response.completed",
          }),
          item: {
            type: "agentMessage",
            id: a.run.answerId,
            text: a.run.answer,
          },
        },
        { ...native, itemId: a.run.answerId },
      );
      this.finish(a, "completed");
      return;
    }
    const permission = a.run.settings?.permissionMode ?? "ask";
    const binary = await this.executables.resolve(t.harness);
    if (a.closed) return;
    const session = (id: string) => {
      t.sessionId = id;
      t.model = model;
      t.settings = a.run.settings;
      this.store.saveThread(t, false);
    };
    let priorRuns = delivery.priorRuns;
    const draftRoot =
      !t.imported && !t.side && !t.body && !priorRuns.length ? t.id : undefined;
    const recordNewSessionNotice = (nativeThreadId: string | null) => {
      if (a.closed) return;
      this.store.events.append(
        a.run,
        "notification",
        newSessionNoticeMethod,
        { message: newSessionNoticeMessage },
        { threadId: nativeThreadId },
      );
    };
    if (t.harness === "claude") {
      const version = await readHarnessVersion(binary, this.projects.dir);
      if (a.closed) return;
      if (isClaudeVersionUnsupported(version))
        throw new LocalError(
          "unsupported_version",
          claudeCodeMinVersionMessage,
          409,
        );
      let claudeSkills: Skill[] | undefined;
      const requiresCatalog =
        (a.run.aiModelId && !direct) ||
        skillReferences(a.run.prompt, "claude").length;
      if (requiresCatalog || (!direct && delivery.needsWindow)) {
        const catalog = await inspectClaude(binary, t.cwd).catch((error) => {
          if (requiresCatalog) throw error;
          return undefined;
        });
        if (a.closed) return;
        if (catalog) {
          checkModelBinding(catalog.account?.email);
          claudeSkills = catalog.skills;
          if (!direct) {
            this.rememberWindows(t.connectionId, catalog.models);
            await delivery.fitWindow(
              catalog.models.find((m) => m.model === model)?.contextWindow,
            );
            priorRuns = delivery.priorRuns;
          }
        }
      }
      const cached = delivery.messages;
      let prompt = promptFor(t.sessionId);
      const withCacheDir = (text: string) =>
        this.cache && !located(text)
          ? `${t.projectId ? "Work System project directory" : "Work System workspace folder"}: ${t.cwd}\nRead-only Work System conversation cache: ${this.cache.dir}\n\n${text}`
          : text;
      const withMainHistory = async (
        text: string,
        downloaded: CacheMessage[],
        runs: Run[],
        cacheFilePath: string | null,
      ) => {
        if (downloaded.length && runs.length) {
          const { child } = await sideInjectionHistory(
            [],
            [...cachedHistory(downloaded), ...completedHistory(runs)],
            t.id,
            t.id,
            delivery.historyCache,
            delivery.historyOptions,
          );
          delivery.selectedImport(child);
          return `${referenceText(child)}\n\n${text}`;
        }
        if (downloaded.length) {
          const { messages, omittedNotice, compact } =
            truncateHistoryForInjection(
              downloaded,
              t.id,
              cacheFilePath,
              delivery.historyOptions.maxCharacters,
              a.run.prompt,
              delivery.historyOptions.maxBytes,
            );
          delivery.selectedImport(compact ?? cachedHistory(messages));
          if (compact) return `${referenceText(compact)}\n\n${text}`;
          const header = omittedNotice ? `${omittedNotice}\n` : "";
          return (
            "Previous Work System conversation (read-only history):\n" +
            header +
            messages.map((m) => JSON.stringify(m)).join("\n") +
            "\n\nCurrent user request:\n" +
            text
          );
        }
        const prior = await runInjectionHistory(
          runs,
          t.id,
          delivery.historyCache,
          delivery.historyOptions,
        );
        if (!prior.length) return text;
        return `${referenceText(prior)}\n\n${text}`;
      };
      if (!t.side && !t.sessionId) {
        const cacheFilePath = cached.length
          ? ((await delivery.historyCache?.threadFilePath(t.id)) ?? null)
          : null;
        prompt = await withMainHistory(
          prompt,
          cached,
          priorRuns,
          cacheFilePath,
        );
      }
      prompt = withCacheDir(prompt);
      const boundary = delivery.side;
      const fork =
        !t.sessionId &&
        delivery.allowFork &&
        boundary?.parentHarness === "claude" &&
        boundary.parentSessionId &&
        boundary.completedTurnId;
      const history = [
        ...cachedHistory(cached),
        ...completedHistory(priorRuns),
      ];
      const preparedSide =
        boundary && !t.sessionId
          ? await sideInjectionHistory(
              fork ? boundary.activeHistory : boundary.history,
              history,
              boundary.parentAiThreadId,
              t.id,
              delivery.historyCache,
              delivery.historyOptions,
            )
          : undefined;
      if (preparedSide) delivery.selectedImport(preparedSide.child);
      const fallbackSide =
        boundary && fork
          ? await sideInjectionHistory(
              boundary.history,
              history,
              boundary.parentAiThreadId,
              t.id,
              delivery.historyCache,
              delivery.historyOptions,
            )
          : undefined;
      if (claudeSkills)
        prompt = claudeSkillPrompt(a.run.prompt, prompt, claudeSkills);
      // A viewed image is read from the canonical folder, as on the Codex path.
      const claudeRoot = await realpath(t.cwd);
      // Flags this installed Claude Code lacks are left out, which turns off only their features (04 1-12).
      const supported = await claudeFlags(binary);
      if (a.closed) return;
      // Attachments end the request as lines and images also go in as image input (04 8-15).
      const attached = await this.store.attachments.claudeInputs(
        a.run.prompt,
        a.run.id,
        this.cache
          ? async (name, input) => {
              const cache = this.cache;
              if (!cache || a.closed)
                throw new LocalError(
                  "not_found",
                  "Attachment unavailable.",
                  404,
                );
              if (name === "attachment.get") await cache.authenticated();
              return cache.call(name, input);
            }
          : undefined,
        () => !a.closed,
      );
      if (a.closed) return;
      prompt += attached.text;
      // Claude Code reads the session cache and this account's attachment folders without asking (04 13-14, 13-18).
      const readableDirs = [
        ...(this.cache ? [this.cache.dir] : []),
        ...(await this.store.attachments.readableDirs()),
      ];
      if (a.closed) return;
      const claudeRequests = new ClaudeRequests(this.store, t, a.run, () =>
        this.settleRequests(a),
      );
      a.claude = claudeRequests;
      let needsNewSessionNotice =
        !t.sessionId &&
        (t.imported ||
          priorRuns.length > 0 ||
          (!!boundary && !fork && boundary.history.length > 0));
      const resumeFallback = t.sessionId
        ? async () => {
            if (a.closed) return;
            await delivery.recover();
            if (a.closed) return;
            const downloaded = delivery.messages;
            const boundary = delivery.side;
            if (boundary) {
              const fallbackChildHistory = [
                ...cachedHistory(downloaded),
                ...completedHistory(delivery.priorRuns),
              ];
              const restoredHistory = await sideInjectionHistory(
                boundary.history,
                fallbackChildHistory,
                boundary.parentAiThreadId,
                t.id,
                delivery.historyCache,
                delivery.historyOptions,
              );
              delivery.selectedImport(restoredHistory.child);
              const nextPrompt = withCacheDir(promptFor());
              return {
                prompt:
                  (claudeSkills
                    ? claudeSkillPrompt(a.run.prompt, nextPrompt, claudeSkills)
                    : nextPrompt) + attached.text,
                side: {
                  parentSessionId: boundary.parentSessionId ?? undefined,
                  prefix: [referenceText(restoredHistory.parent), sideMarker]
                    .filter(Boolean)
                    .join("\n\n"),
                  childHistory:
                    referenceText(restoredHistory.child) || undefined,
                },
              };
            }
            const cacheFilePath = downloaded.length
              ? ((await delivery.historyCache?.threadFilePath(t.id)) ?? null)
              : null;
            const nextPrompt = withCacheDir(
              await withMainHistory(
                promptFor(),
                downloaded,
                delivery.priorRuns,
                cacheFilePath,
              ),
            );
            return {
              prompt:
                (claudeSkills
                  ? claudeSkillPrompt(a.run.prompt, nextPrompt, claudeSkills)
                  : nextPrompt) + attached.text,
            };
          }
        : undefined;
      const turn = claudeTurn(
        binary,
        t.cwd,
        t.sessionId,
        model,
        prompt,
        mcp,
        effort,
        agentInstructions(a.run.settings, !!boundary, draftRoot, pluginSkills),
        {
          session: (id) => {
            if (a.closed) return;
            session(id);
            void this.harnessProjects
              .openedClaude(t.projectId, claudeRoot)
              .catch(() => {});
            if (needsNewSessionNotice) {
              needsNewSessionNotice = false;
              recordNewSessionNotice(id);
            }
          },
          // Undo file changes rewinds this session's files to before this prompt (04 4-14).
          checkpoint: (userMessageId) => {
            if (a.closed || !t.sessionId) return;
            a.run.fileCheckpoint = { sessionId: t.sessionId, userMessageId };
            this.store.checkpoint(t, a.run);
          },
          newSession: () => {
            needsNewSessionNotice = true;
          },
          usage: observeUsage,
          text: (body) => {
            if (!a.closed) {
              a.run.answer = displayAnswer(body);
              this.store.checkpoint(t, a.run);
            }
          },
          // The reply grows while Claude Code streams it, as on Codex (04 3-18).
          partial: (body) => {
            if (!a.closed) {
              a.run.answer = displayAnswer(body);
              this.store.checkpoint(t, a.run);
            }
          },
          reasoning: (delta) => {
            if (!a.closed) a.run.summary += delta;
          },
          command: (item, done, parent) => {
            if (a.closed) return;
            this.store.events.append(
              a.run,
              "notification",
              done ? "item/completed" : "item/started",
              { item },
              {
                threadId: parent ?? t.sessionId,
                ...(parent && { parentItemId: subagentItemId(parent) }),
                itemId: String(item.id),
              },
            );
          },
          // Recorded like Codex's account/rateLimits/updated so 3-17 shows the same windows.
          limits: (raw) => {
            if (a.closed) return;
            const windows = accountWindows(
              a.run.accountLimits ?? [],
              raw,
              new Date().toISOString(),
              false,
            );
            if (!windows.length) return;
            this.store.transaction(() => {
              a.run.accountLimits = windows;
              this.store.saveRun(a.run);
              this.store.events.append(
                a.run,
                "notification",
                "account/rateLimits/updated",
                { windows },
                { threadId: t.sessionId },
              );
            });
          },
          notice: (method, id, message) => {
            if (a.closed) return;
            this.store.events.append(
              a.run,
              "notification",
              method,
              { message },
              { threadId: t.sessionId, itemId: id },
            );
          },
          context: (usage) => {
            if (a.closed) return;
            a.run.contextUsage = claudeContextSnapshot(
              usage,
              new Date().toISOString(),
            );
            this.store.saveRun(a.run);
          },
          elicitation: (request, reply) =>
            claudeRequests.receiveInput(request, reply),
          canceled: (id) => claudeRequests.cancel(id),
          approval: (request, answer) => {
            if (request.tool === "ExitPlanMode") {
              // Starting the plan leaves Plan mode, so the next prompt runs normally (04 5-10).
              claudeRequests.receive(
                request,
                (allow, message, updatedInput, updatedPermissions) => {
                  if (allow && t.planMode) {
                    t.planMode = false;
                    this.store.saveThread(t, false);
                  }
                  answer(allow, message, updatedInput, updatedPermissions);
                },
              );
              return;
            }
            if (!isFileTool(request.tool)) {
              claudeRequests.receive(request, answer);
              return;
            }
            void plannedChanges(request.tool, request.input, t.cwd)
              .catch(() => undefined)
              .then((changes) =>
                claudeRequests.receive(request, answer, changes),
              );
          },
          confirmed: (id, text, tool, outcome, parent) => {
            if (a.closed || a.actions?.isDevName(tool?.name)) return;
            // A subagent's work is recorded in its own thread under its row, as on Codex (04 3-6).
            const native = parent
              ? { threadId: parent, parentItemId: subagentItemId(parent) }
              : { threadId: t.sessionId };
            const changes =
              isFileTool(tool?.name) && outcome && !outcome.failed
                ? appliedChanges(outcome.result, t.cwd)
                : undefined;
            const card = claudeRequests.toolCard(id);
            // The answered question card already records the answers (04 5-7).
            if (card?.kind === "question") return;
            const fileCard = card?.kind === "file_change";
            // A declined file card already completed its file item.
            if (fileCard && card.declined) return;
            if (changes || fileCard) {
              // Without a reported patch the item keeps the diff its card showed.
              this.store.events.append(
                a.run,
                "notification",
                "item/completed",
                {
                  item: {
                    id,
                    type: "fileChange",
                    status: outcome?.failed ? "failed" : "completed",
                    changes: changes ?? [],
                  },
                },
                {
                  ...native,
                  turnId: claudeRequests.turnId(),
                  itemId: id,
                },
              );
              return;
            }
            const item = tool
              ? {
                  id,
                  type: "dynamicToolCall",
                  tool: tool.name,
                  ...(outcome?.failed &&
                    isWorkspaceRowTool(tool.name) && { status: "failed" }),
                  arguments: tool.input,
                  result: text,
                }
              : { id, type: "agentMessage", text };
            this.store.events.append(
              a.run,
              "notification",
              "item/completed",
              { item },
              { ...native, itemId: id },
            );
          },
          finish: (error, messageId, account) => {
            if (!a.closed && !error) a.run.nativeBoundaryId = messageId;
            this.finish(
              a,
              error ? "failed" : "completed",
              account
                ? accountFailureMessage(account, "Claude Code", a.run)
                : error,
            );
          },
          // Recorded like Codex's turn/plan/updated so the run shows one todo list (04 3-18).
          todos: (plan) => {
            if (a.closed) return;
            this.store.events.append(
              a.run,
              "notification",
              "turn/plan/updated",
              { plan },
              { threadId: t.sessionId },
            );
          },
          steered: (id) => {
            if (!a.closed && t.sessionId)
              this.steering.confirm(
                id,
                a.run,
                t.sessionId,
                claudeRequests.turnId(),
              );
          },
          item: (item, parent) => {
            if (a.closed) return;
            if (!parent && item.type === "contextCompaction")
              delivery.markCompacted();
            const visible = publicNotification("item/completed", { item });
            const threadId = parent ?? t.sessionId;
            this.store.transaction(() => {
              if (threadId)
                this.store.attachments.viewed(
                  a.run.id,
                  threadId,
                  t.cwd,
                  item,
                  claudeRoot,
                );
              if (visible)
                this.store.events.append(
                  a.run,
                  "notification",
                  "item/completed",
                  visible,
                  {
                    threadId,
                    ...(parent && { parentItemId: subagentItemId(parent) }),
                  },
                );
            });
          },
          // Recorded like Codex's subagent summaries so the child shows as one row (04 3-6).
          subagent: (update, parent) => {
            if (a.closed) return;
            this.store.events.append(
              a.run,
              "notification",
              "workSystem/subagent/updated",
              update,
              {
                threadId: t.sessionId,
                turnId: claudeRequests.turnId(),
                itemId: subagentItemId(update.agentThreadId),
                subagentRecord: "summary",
                ...(parent && { parentItemId: subagentItemId(parent) }),
              },
            );
          },
        },
        boundary
          ? {
              parentSessionId: boundary.parentSessionId ?? undefined,
              fallbackPrefix: fallbackSide
                ? [referenceText(fallbackSide.parent), sideMarker]
                    .filter(Boolean)
                    .join("\n\n")
                : undefined,
              completedTurnId: fork
                ? (boundary.completedTurnId ?? undefined)
                : undefined,
              prefix: t.sessionId
                ? undefined
                : [referenceText(preparedSide?.parent ?? []), sideMarker]
                    .filter(Boolean)
                    .join("\n\n"),
              childHistory: preparedSide
                ? referenceText(preparedSide.child)
                : undefined,
            }
          : undefined,
        a.run.planMode === true,
        supported,
        resumeFallback,
        direct?.credential.apiKey,
        a.run.settings?.permissionMode === "full-access",
        {
          readableDirs,
          images: attached.images,
          beforePrompt: async () => {
            await delivery.beforeSend();
            delivery.dispatch();
          },
        },
      );
      a.stop = turn.stop;
      a.interrupt = turn.interrupt;
      // The instruction is confirmed when Claude Code reads it after the current tool (04 3-9, 41).
      // Without replayed messages Claude Code can't confirm it, so the run doesn't offer Send now (04 1-12).
      if (turn.steerable)
        a.steer = {
          run: a.run,
          turnId: claudeRequests.turnId(),
          send: async (p) => {
            const text = skillReferences(p.prompt, "claude").length
              ? claudeSkillPrompt(
                  p.prompt,
                  p.prompt,
                  (await inspectClaude(binary, t.cwd)).skills,
                )
              : p.prompt;
            if (a.closed || !turn.steer(p.promptId, text))
              throw new LocalError(
                "harness_error",
                "Claude Code can't accept more input.",
                409,
              );
            return { turnId: claudeRequests.turnId() };
          },
        };
      return;
    }
    const probe = new AbortController();
    a.stop = () => probe.abort();
    if (t.sessionId)
      await this.store.sessions.prepareResume(t.id, t.sessionId, probe.signal);
    const overrides = await personalFeatureOverrides(
      binary,
      t.cwd,
      probe.signal,
    );
    if (a.closed) return;
    const runRoot = await realpath(t.cwd);
    if (a.closed) return;
    const rpc = new Codex(binary, t.cwd, mcp, overrides, direct?.credential);
    a.stop = () => rpc.close();
    const sessionRef = this.store.sessions.attach(t.id, rpc);
    a.sessionRef = sessionRef;
    rpc.onExit = () => {
      this.store.sessions.disconnect(sessionRef);
      this.finish(a, "failed", "Codex stopped unexpectedly.");
    };
    const recordLimits = (raw: unknown, baseline: boolean) => {
      if (a.closed) return;
      const limits = accountWindows(
        a.run.accountLimits ?? [],
        raw,
        new Date().toISOString(),
        baseline,
      );
      if (!limits.length) return;
      a.run.accountLimits = limits;
      this.store.saveRun(a.run);
    };
    let turnId: string | undefined;
    let effectiveModel: string | undefined;
    const consumption = new CodexTurnUsage();
    const bindSteer = (nativeTurnId: string) => {
      if (a.closed || !t.sessionId) return;
      const session = t.sessionId;
      a.steer = {
        run: a.run,
        session,
        turnId: nativeTurnId,
        send: async (p) => {
          const input = await skillInput(
            p.prompt,
            p.prompt,
            [{ type: "text", text: p.prompt, text_elements: [] }],
            rpc,
            t.cwd,
            (path, name) => this.store.events.skillPath(a.run.id, path, name),
          );
          if (a.closed) throw expired();
          return rpc.rpc("turn/steer", {
            threadId: session,
            expectedTurnId: nativeTurnId,
            clientUserMessageId: p.promptId,
            input,
          });
        },
      };
    };
    let answerText = "";
    let answerItem: string | undefined;
    const commentary = new Set<string>();
    const native = new NativeRequests(
      this.store,
      a.run,
      rpc,
      () => !!a.actions?.cards().length,
    );
    a.native = native;
    const rememberView = (sender: string, item: Fields) => {
      if (item.type === "imageView")
        this.store.transaction(() =>
          this.store.attachments.viewed(a.run.id, sender, t.cwd, item, runRoot),
        );
    };
    const children = new SubagentHistory(this.store, a.run, rpc, rememberView);
    rpc.handle = (method, params, id) => {
      try {
        if (this.store.sessions.route(sessionRef, method, params, id)) return;
      } catch {
        if (id !== undefined)
          rpc.write({
            id,
            error: { code: -32602, message: "Invalid session request." },
          });
        return;
      }
      if (
        id === undefined &&
        t.sessionId &&
        turnId &&
        (!a.closed || a.run.state === "completed") &&
        !a.actions?.hidesNotification(params) &&
        children.observe(
          method,
          native.display(params),
          t.sessionId,
          turnId,
          a.closed,
        )
      )
        return;
      if (a.closed) {
        if (id !== undefined)
          rpc.write({
            id,
            error: { code: -32601, message: "The run has finished." },
          });
        return;
      }
      // The run's own tools didn't start, so it can't report back (04 6-2).
      if (
        id === undefined &&
        method === "mcpServer/startupStatus/updated" &&
        params.name === "work_system" &&
        params.status === "failed"
      ) {
        this.finish(a, "failed", toolsUnavailable);
        return;
      }

      if (id !== undefined) {
        try {
          native.receive(method, params, id, t.sessionId, turnId);
        } catch {
          rpc.write({
            id,
            error: {
              code: -32602,
              message: "Unsupported approval parameters.",
            },
          });
        }
        return;
      }
      // Codex watches skill files and asks clients to list them again.
      if (method === "skills/changed") {
        this.skillsRevision++;
        return;
      }
      if (
        method === "account/rateLimits/updated" &&
        params.threadId === undefined
      ) {
        this.store.transaction(() => {
          recordLimits(params, false);
          this.store.events.append(
            a.run,
            "notification",
            method,
            { windows: a.run.accountLimits ?? [] },
            { threadId: t.sessionId, turnId },
          );
        });
        return;
      }
      if (
        !t.sessionId ||
        (params.threadId !== t.sessionId &&
          !(
            params.threadId === undefined &&
            [
              "warning",
              "configWarning",
              "deprecationNotice",
              "guardianWarning",
            ].includes(method)
          ))
      )
        return;
      const notifiedTurn = z
        .object({ id: z.string(), rootTurnId: z.string().optional() })
        .safeParse(params.turn).data;
      // A review's reviewer starts as a child of the turn review/start returned (04 4-15).
      const reportedTurn =
        typeof params.turnId === "string"
          ? params.turnId
          : method === "turn/started"
            ? (notifiedTurn?.rootTurnId ?? notifiedTurn?.id)
            : method === "turn/completed"
              ? notifiedTurn?.id
              : undefined;
      if (turnId && reportedTurn && reportedTurn !== turnId) return;
      if (method === "turn/started" && reportedTurn) {
        turnId = reportedTurn;
        native.currentTurn = turnId;
        if (effectiveModel && !a.run.modelUsage)
          observeUsage({ modelId: effectiveModel });
        bindSteer(turnId);
      }
      if (method === "serverRequest/resolved") {
        if (
          typeof params.requestId === "string" ||
          typeof params.requestId === "number"
        )
          native.resolved(params.requestId);
        return;
      }
      if (
        (method === "item/completed" || method === "item/started") &&
        turnId &&
        reportedTurn === turnId &&
        t.sessionId
      ) {
        const message = z
          .object({ type: z.literal("userMessage"), clientId: z.uuid() })
          .safeParse(params.item).data;
        if (message)
          this.steering.confirm(message.clientId, a.run, t.sessionId, turnId);
      }
      if (
        method === "model/rerouted" &&
        turnId &&
        reportedTurn === turnId &&
        typeof params.toModel === "string"
      ) {
        effectiveModel = params.toModel;
        observeUsage({ modelId: effectiveModel });
      }
      if (method === "thread/tokenUsage/updated") {
        if (turnId && reportedTurn === turnId && effectiveModel)
          observeUsage(consumption.read(params.tokenUsage, effectiveModel));
        const snapshot = contextSnapshot(
          params.tokenUsage,
          new Date().toISOString(),
        );
        if (snapshot) {
          a.run.contextUsage = snapshot;
          this.store.saveRun(a.run);
        }
      }
      const generated =
        method === "item/completed" &&
        z
          .object({
            type: z.literal("imageGeneration"),
            id: z.string(),
            status: z.string(),
          })
          .passthrough()
          .safeParse(params.item).data;
      if (generated && generated.status === "completed") {
        try {
          this.store.transaction(() => {
            this.store.attachments.generated(
              a.run.id,
              t.sessionId ?? "",
              t.cwd,
              generated,
            );
            a.run.answer = this.store.attachments.answer(
              a.run.id,
              displayAnswer(answerText),
            );
            this.store.checkpointFree(t, a.run);
          });
        } catch (e) {
          this.finish(
            a,
            "failed",
            e instanceof LocalError
              ? e.message
              : "Could not save the generated image.",
          );
          return;
        }
      }
      if (a.actions?.hidesNotification(params)) return;
      if (
        (method === "item/started" || method === "item/completed") &&
        t.sessionId
      ) {
        const item = z
          .record(z.string(), z.unknown())
          .safeParse(params.item).data;
        if (item) rememberView(t.sessionId, item);
      }
      if (
        method === "thread/compacted" ||
        z
          .object({ type: z.literal("contextCompaction") })
          .safeParse(params.item).success
      )
        delivery.markCompacted();
      params = native.display(params);
      const visible = publicNotification(method, params);
      if (visible)
        this.store.events.append(a.run, "notification", method, visible, {
          threadId: t.sessionId,
          turnId: typeof params.turnId === "string" ? params.turnId : turnId,
          requestId:
            typeof params.requestId === "string" ||
            typeof params.requestId === "number"
              ? params.requestId
              : undefined,
        });
      if (method === "item/started") {
        const item = z
          .object({
            id: z.string(),
            type: z.string(),
            phase: z.string().nullish(),
          })
          .safeParse(params.item).data;
        if (item?.type === "agentMessage" && item.phase === "commentary")
          commentary.add(item.id);
      }
      if (
        method === "item/agentMessage/delta" &&
        typeof params.delta === "string"
      ) {
        if (typeof params.itemId === "string") {
          if (commentary.has(params.itemId)) return;
          if (answerItem !== params.itemId) {
            answerItem = params.itemId;
            answerText = "";
          }
        }
        answerText += params.delta;
        a.run.answer = this.store.attachments.answer(
          a.run.id,
          displayAnswer(answerText),
        );
      } else if (
        method === "item/reasoning/summaryTextDelta" &&
        typeof params.delta === "string"
      )
        a.run.summary += params.delta;
      else if (method === "item/completed") {
        const item = z
          .object({
            type: z.string(),
            text: z.string().optional(),
            review: z.string().optional(),
            phase: z.string().nullish(),
          })
          .safeParse(params.item);
        // A review's findings arrive as the exitedReviewMode item (04 4-15).
        if (item.data?.type === "exitedReviewMode" && item.data.review) {
          answerText = item.data.review;
          a.run.answer = this.store.attachments.answer(
            a.run.id,
            displayAnswer(answerText),
          );
          return;
        }
        if (item.data?.type !== "agentMessage" || !item.data.text) return;
        if (item.data.phase === "commentary") return;
        answerText = item.data.text;
        a.run.answer = this.store.attachments.answer(
          a.run.id,
          displayAnswer(answerText),
        );
      } else if (method === "turn/completed") {
        const turn = z
          .object({
            status: z.string(),
            error: z
              .object({
                message: z.string(),
                codexErrorInfo: z.unknown().optional(),
              })
              .nullish(),
          })
          .parse(params.turn);
        if (turn.status === "completed" && reportedTurn)
          a.run.nativeBoundaryId = reportedTurn;
        const account =
          turn.status === "failed"
            ? codexAccountFailure(turn.error?.codexErrorInfo)
            : undefined;
        this.finish(
          a,
          turn.status === "completed"
            ? "completed"
            : turn.status === "interrupted"
              ? "interrupted"
              : "failed",
          account
            ? accountFailureMessage(account, "Codex", a.run)
            : turn.error?.message,
        );
        return;
      } else return;
      this.store.checkpoint(t, a.run);
    };
    const initialized = await rpc.initialize();
    if (!direct && delivery.needsWindow) {
      await delivery.fitWindow(reportedWindow(initialized));
      if (delivery.needsWindow && model) {
        const catalog = await rpc
          .rpc("model/list", {}, 1000)
          .catch(() => undefined);
        if (a.closed) return;
        if (catalog) this.rememberWindows(t.connectionId, catalog.data);
        await delivery.fitWindow(
          this.windows.get(`${t.connectionId}/${model}`),
        );
      }
      if (a.closed) return;
      priorRuns = delivery.priorRuns;
    }
    if (a.run.aiModelId && !direct) {
      const acc = await rpc.rpc("account/read", { refreshToken: false });
      if (a.closed) return;
      checkModelBinding(
        z.object({ email: z.string().nullish() }).safeParse(acc.account).data
          ?.email,
      );
    }
    if (!direct)
      void rpc.rpc("account/rateLimits/read", {}).then(
        (response) => recordLimits(response, true),
        () => {},
      );
    const params: Fields = {
      cwd: t.cwd,
      developerInstructions: agentInstructions(
        a.run.settings,
        !!t.side,
        draftRoot,
        pluginSkills,
      ),
      ...threadPolicy(permission),
      ...(model ? { model } : {}),
      ...(direct && { modelProvider: "work_system" }),
    };
    const projectId = await (t.projectId
      ? this.harnessProjects.sync(t.projectId, rpc)
      : this.harnessProjects.syncWorkspace(rpc, t.cwd)
    ).catch(() => null);
    if (a.closed) return;
    const startParams = projectId ? { ...params, projectId } : params;
    let fresh = !t.sessionId;
    let opened: Fields;
    let forked = false;
    let resumeRejected = false;
    let boundary = delivery.side;
    const canFork =
      !t.sessionId &&
      delivery.allowFork &&
      boundary?.parentHarness === "codex" &&
      boundary.parentSessionId;
    const stillAtBoundary = () => {
      if (!boundary) return false;
      const last = this.store
        .harnessHistory(boundary.parentAiThreadId)
        .runs.at(-1);
      if (last?.id !== boundary.runId) return false;
      return (
        !boundary.activeRunId ||
        (this.active.get(boundary.parentAiThreadId)?.run.id ===
          boundary.activeRunId &&
          this.store.events.lastSequence(boundary.activeRunId) ===
            boundary.eventCursor)
      );
    };
    const cutoff = boundary?.manifest?.beforePromptId;
    if (
      boundary &&
      canFork &&
      (cutoff ? boundary.completedTurnId : stillAtBoundary())
    ) {
      try {
        opened = await rpc.rpc("thread/fork", {
          ...params,
          threadId: boundary.parentSessionId,
          ...(cutoff && { lastTurnId: boundary.completedTurnId }),
        });
        if (
          z.object({ id: z.string() }).parse(opened.thread).id ===
          boundary.parentSessionId
        )
          throw new Error(
            "The harness returned the parent session for a side conversation.",
          );
        if (cutoff) {
          // Older implementations can ignore an unknown fork parameter.
          const thread = z.object({
            id: z.string(),
            turns: z.array(z.object({ id: z.string() })).optional(),
          });
          const child = thread.parse(opened.thread);
          const turns = child.turns?.length
            ? child.turns
            : thread.safeParse(
                (
                  await rpc.rpc("thread/read", {
                    threadId: child.id,
                    includeTurns: true,
                  })
                ).thread,
              ).data?.turns;
          forked = turns?.at(-1)?.id === boundary.completedTurnId;
        } else forked = stillAtBoundary();
        if (!forked && !a.closed)
          opened = await rpc.rpc("thread/start", startParams);
      } catch (error) {
        if (
          !(error instanceof LocalError) ||
          error.code !== "harness_error" ||
          nonResumeError.test(error.message) ||
          a.closed
        )
          throw error;
        opened = await rpc.rpc("thread/start", startParams);
      }
    } else {
      try {
        opened = await rpc.rpc(
          t.sessionId ? "thread/resume" : "thread/start",
          t.sessionId ? { ...params, threadId: t.sessionId } : startParams,
        );
      } catch (e) {
        if (
          !t.sessionId ||
          a.closed ||
          !(e instanceof LocalError) ||
          !isCodexResumeRejected(e.message)
        )
          throw e;
        opened = await rpc.rpc("thread/start", startParams);
        fresh = true;
        resumeRejected = true;
      }
    }
    if (a.closed) return;
    if (!fresh) {
      const resumed = z
        .object({
          id: z.string(),
          turns: z.array(z.object({ id: z.string() })).optional(),
        })
        .parse(opened.thread);
      if (
        resumed.id !== t.sessionId ||
        (delivery.boundary &&
          resumed.turns &&
          resumed.turns.at(-1)?.id !== delivery.boundary)
      ) {
        opened = await rpc.rpc("thread/start", startParams);
        fresh = true;
        resumeRejected = true;
      }
    }
    if (resumeRejected) {
      await delivery.recover();
      if (a.closed) return;
      boundary = delivery.side;
    }
    const sandboxPolicy = admittedSandbox(opened, permission);
    const nativeId = z.object({ id: z.string() }).parse(opened.thread).id;
    if (
      boundary &&
      (nativeId === boundary.parentSessionId ||
        (typeof opened.cwd === "string" &&
          (await realpath(opened.cwd)) !== (await realpath(t.cwd))))
    )
      throw new Error(
        "The side conversation did not open in an independent session in the selected folder.",
      );
    this.store.sessions.identify(sessionRef, nativeId);
    if (a.closed) return;
    // 04 14-8: a new session in a folder whose Codex project could not be
    // registered joins that project after a later registration.
    if (
      fresh &&
      !projectId &&
      (t.projectId || (await this.harnessProjects.workspace())?.root === t.cwd)
    )
      await this.harnessProjects
        .awaitProject(t.projectId ?? workspaceProject, nativeId)
        .catch(() => {});
    if (a.closed) return;
    let injected = false;
    if (fresh) {
      const prepareHistory = async () => {
        boundary = delivery.side;
        const downloaded = delivery.messages;
        const prior = delivery.priorRuns;
        const cacheFilePath = downloaded.length
          ? ((await delivery.historyCache?.threadFilePath(t.id)) ?? null)
          : null;
        const truncated = downloaded.length
          ? truncateHistoryForInjection(
              downloaded,
              t.id,
              cacheFilePath,
              delivery.historyOptions.maxCharacters,
              a.run.prompt,
              !boundary && !prior.length
                ? delivery.historyOptions.maxBytes
                : undefined,
            )
          : undefined;
        if (!boundary && !prior.length && truncated) {
          delivery.selectedImport(
            truncated.compact ?? cachedHistory(truncated.messages),
          );
          if (truncated.compact) return truncated.compact.map(referenceItem);
        }
        const restoredItems = truncated
          ? [
              ...(truncated.omittedNotice
                ? [
                    {
                      type: "message" as const,
                      role: "user" as const,
                      content: [
                        {
                          type: "input_text" as const,
                          text: truncated.omittedNotice,
                        },
                      ],
                    },
                  ]
                : []),
              ...truncated.messages.map(({ type, role, content }) => ({
                type,
                role,
                content,
              })),
            ]
          : (
              await runInjectionHistory(
                prior,
                t.id,
                delivery.historyCache,
                delivery.historyOptions,
              )
            ).map(referenceItem);
        const sideItems = async () => {
          const childHistory = [
            ...cachedHistory(downloaded),
            ...completedHistory(prior),
          ];
          if (!boundary) {
            if (!downloaded.length || !prior.length) return restoredItems;
            const { child } = await sideInjectionHistory(
              [],
              childHistory,
              t.id,
              t.id,
              delivery.historyCache,
              delivery.historyOptions,
            );
            delivery.selectedImport(child);
            return child.map(referenceItem);
          }
          const side = await sideInjectionHistory(
            forked ? [] : boundary.history,
            childHistory,
            boundary.parentAiThreadId,
            t.id,
            delivery.historyCache,
            delivery.historyOptions,
          );
          delivery.selectedImport(side.child);
          return [
            ...side.parent.map(referenceItem),
            {
              type: "message",
              role: "developer",
              content: [{ type: "input_text", text: sideInstructions }],
            },
            {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: sideMarker }],
            },
            ...side.child.map(referenceItem),
          ];
        };
        return sideItems();
      };
      let items = await prepareHistory();
      if (a.closed) return;
      if (items.length && (await delivery.beforeSend(true))) {
        items = await prepareHistory();
        if (items.length) await delivery.beforeSend();
      }
      if (items.length) {
        if (a.closed) return;
        await rpc.rpc("thread/inject_items", { threadId: nativeId, items });
        injected = true;
      }
      if (a.closed) return;
    }
    effectiveModel =
      typeof opened.model === "string" ? opened.model : undefined;
    session(nativeId);
    if (
      fresh &&
      (resumeRejected ||
        t.imported ||
        priorRuns.length > 0 ||
        (!!boundary && !forked && boundary.history.length > 0))
    )
      recordNewSessionNotice(nativeId);
    if (t.sessionId)
      void rpc
        .rpc("thread/name/set", {
          threadId: t.sessionId,
          name: firstLine(t.body, undefined, 160) || "Work System",
        })
        .catch(() => {});
    // Review runs Codex's own reviewer on the picked target (04 4-15).
    let start: Awaited<ReturnType<typeof rpc.rpc>>;
    if (a.run.reviewTarget) {
      await delivery.beforeSend();
      if (a.closed) return;
      start = await rpc.rpc("review/start", {
        threadId: t.sessionId,
        target: a.run.reviewTarget,
        delivery: "inline",
      });
    } else {
      const prepareInput = async () => {
        let prompt = promptFor(fresh ? null : nativeId);
        if (this.cache && !located(prompt))
          prompt = `${t.projectId ? "Work System project directory" : "Work System workspace folder"}: ${t.cwd}\nRead-only Work System conversation cache: ${this.cache.dir}\n\n${prompt}`;
        const collaborationMode =
          a.run.planMode === undefined
            ? undefined
            : await rpc.turnMode(
                a.run.planMode ? "plan" : "default",
                model ?? z.string().min(1).safeParse(opened.model).data,
                effort,
              );
        if (a.closed) return;
        const attachments = await this.store.attachments.inputs(
          a.run.prompt,
          prompt,
          rpc,
          model ?? z.string().safeParse(opened.model).data,
          a.run.id,
          this.cache
            ? async (name, input) => {
                const cache = this.cache;
                if (!cache || a.closed)
                  throw new LocalError(
                    "not_found",
                    "Attachment unavailable.",
                    404,
                  );
                if (name === "attachment.get") await cache.authenticated();
                return cache.call(name, input);
              }
            : undefined,
          () => !a.closed,
        );
        if (a.closed) return;
        const input = await skillInput(
          a.run.prompt,
          prompt,
          attachments,
          rpc,
          t.cwd,
          (path, name) => this.store.events.skillPath(a.run.id, path, name),
        );
        return { collaborationMode, input };
      };
      let prepared = await prepareInput();
      if (!prepared || a.closed) return;
      // A fresh, empty session can safely replace its unsent input on
      // drift. Never send previously prepared attachments with a new proof.
      if (await delivery.beforeSend(fresh && !injected && !forked)) {
        if (a.closed) return;
        session(nativeId);
        prepared = await prepareInput();
        if (!prepared || a.closed) return;
        await delivery.beforeSend();
      }
      if (a.closed) return;
      const { collaborationMode, input } = prepared;
      delivery.dispatch();
      start = await rpc.rpc("turn/start", {
        ...(collaborationMode ? { collaborationMode } : {}),
        ...(model ? { model } : {}),
        approvalPolicy: threadPolicy(permission).approvalPolicy,
        sandboxPolicy,
        threadId: t.sessionId,
        input,
        ...(effort ? { effort } : {}),
      });
    }
    turnId = z.object({ id: z.string() }).parse(start.turn).id;
    native.currentTurn = turnId;
    if (effectiveModel && !a.run.modelUsage)
      observeUsage({ modelId: effectiveModel });
    bindSteer(turnId);
    a.interrupt = async () => {
      await rpc.rpc("turn/interrupt", { threadId: t.sessionId, turnId });
    };
  }
  close(closeStore = true) {
    this.closed = true;
    this.preparedSides.clear();
    for (const stop of this.compactionStops.values()) stop();
    this.steering.closed = true;
    this.harnessProjects.close();
    this.signIn.close();
    this.cacheStream?.close();
    this.cacheStream = undefined;
    if (this.cache) this.cache.closed = true;
    clearInterval(this.cacheTimer);
    clearTimeout(this.cacheDebounce);
    for (const a of this.active.values()) this.finish(a, "interrupted");
    this.store.sessions.close();
    if (closeStore) this.store.db.close();
  }
  /** Restores the files a Work System harness run's write and edit tools changed (04 4-14). */
  private piRestorer(threadId: string, runId: string): FileRestorer {
    const t = this.store.thread(threadId);
    const runs = this.store.runs(threadId);
    const later = runs
      .slice(runs.findIndex((r) => r.id === runId) + 1)
      .map((r) => r.id);
    return this.piFiles.restorer(runId, t.cwd, later);
  }
  /** Restores a Claude Code run's files with rewind_files (04 4-14, 4-17). */
  private claudeRestorer(threadId: string, runId: string): FileRestorer {
    const t = this.store.thread(threadId);
    const runs = this.store.runs(threadId);
    const index = runs.findIndex((r) => r.id === runId);
    const checkpoint = runs[index]?.fileCheckpoint;
    const noCheckpoint = "No file checkpoint is available for this run.";
    const rewind = async (dryRun: boolean) => {
      if (!checkpoint) throw new Error(noCheckpoint);
      const binary = await this.executables.resolve("claude");
      checkSession();
      return claudeRewind(
        binary,
        t.cwd,
        checkpoint.sessionId,
        checkpoint.userMessageId,
        dryRun,
      );
    };
    return {
      plan: async () => {
        if (!checkpoint)
          return {
            status: "unavailable",
            reason: "no_checkpoint",
            message: noCheckpoint,
          };
        let preview: ClaudeRewind;
        try {
          preview = await rewind(true);
        } catch (error) {
          return {
            status: "unavailable",
            reason: "preview_failed",
            message:
              error instanceof Error && error.message
                ? error.message
                : "Couldn't check which files to restore.",
          };
        }
        checkSession();
        if (!preview.canRewind)
          return {
            status: "unavailable",
            reason: "cannot_restore",
            message: preview.error || "Claude Code can't restore these files.",
          };
        const root = await realpath(t.cwd).catch(() => t.cwd);
        // Claude Code tells neither which files it deletes nor which changed again later.
        const files = (preview.filesChanged ?? []).map((file) => {
          const inside = [t.cwd, root]
            .map((base) => relative(base, file))
            .find(
              (path) =>
                path && !path.startsWith(`..${sep}`) && !isAbsolute(path),
            );
          return { path: inside ?? file, action: null, changedLater: null };
        });
        if (!files.length)
          return {
            status: "unavailable",
            reason: "no_changes",
            message:
              "No tracked file changes from this prompt are left to restore.",
          };
        return {
          status: "available",
          files,
          insertions: preview.insertions ?? null,
          deletions: preview.deletions ?? null,
          // Restoring to before this prompt also undoes later prompts in the same session.
          laterRuns: runs
            .slice(index + 1)
            .filter((r) => r.fileCheckpoint?.sessionId === checkpoint.sessionId)
            .length,
        };
      },
      apply: async () => {
        const applied = await rewind(false);
        if (!applied.canRewind)
          throw new Error(
            applied.error || "Claude Code couldn't restore files.",
          );
        return applied;
      },
    };
  }
  /** Compact context from the composer's Context menu (04 4-16, 4-17). */
  private compact(t: PrivateThread, p: z.infer<typeof compactInput>) {
    // Folder checks may have yielded to a duplicate click.
    const prior = this.compactions.receipt(p);
    if (prior) return prior;
    if (!this.hasContext(t))
      throw new LocalError(
        "compact_unavailable",
        "This conversation has no context to compact yet.",
        409,
      );
    // A running turn keeps going; compaction waits until the agent is idle,
    // which includes prompts already queued on this device.
    const queued = this.store.queue
      .list(t.id)
      .some((row) => row.state === "registering" || row.state === "queued");
    if (this.busy(t.id) || queued)
      throw new LocalError(
        "turn_running",
        "Context can be compacted when the agent is idle.",
        409,
      );
    const last = this.store.harnessHistory(t.id).runs.at(-1);
    const started = this.compactions.start(p, last?.id ?? null);
    void this.runCompaction(t, t.sessionId ?? "", started, last);
    return started;
  }
  /** The Work System harness keeps no harness session; its context is the thread's runs. */
  private hasContext(t: PrivateThread) {
    return t.harness === "work-system"
      ? this.store.harnessHistory(t.id).runs.some((r) => r.endedAt && r.answer)
      : !!t.sessionId;
  }
  private async workSystemConnection(
    t: PrivateThread,
    aiModelId: string | null | undefined,
    model: string | null | undefined,
    check: (email?: string | null) => void,
  ) {
    if (!this.piConnection || !aiModelId || !model)
      throw new LocalError(
        "not_connected",
        "Choose a model registered on this device.",
        409,
      );
    const connection = this.modelBindings.has(t.connectionId, aiModelId)
      ? await this.chatGPTPlan?.connection(model, check)
      : await this.piConnection(aiModelId, model);
    if (!connection)
      throw new LocalError(
        "not_connected",
        "Connect this ChatGPT subscription on this device.",
        409,
      );
    return connection;
  }
  /**
   * The earlier runs a Work System harness turn replays, after the thread's
   * latest compaction summary (04 4-16).
   */
  private piContext(t: PrivateThread, runs = replayableRuns(this.store, t.id)) {
    const saved = this.piSummaries.read(t.id);
    const through = runs.findIndex((r) => r.id === saved?.through);
    const summary =
      saved && (saved.through === null || through >= 0)
        ? saved.summary
        : undefined;
    return {
      summary,
      coveredHistory: runs.slice(0, through + 1),
      history: runs.slice(through + 1),
      planFor: (run: Run) =>
        run.planMode ? this.store.plans.read(run, false).plan?.text : undefined,
    };
  }
  private async authorizedContext(t: PrivateThread) {
    const checkpoint = this.store.retries.checkpoints.read(t.id);
    const imported = !t.side && checkpoint?.saved?.imported;
    if (checkpoint) await this.cache?.authenticated();
    if (this.closed || this.cache?.closed) return false;
    if (this.store.rootSynced(t)) {
      if (!this.cache) return false;
      const cache = this.cache;
      const fresh = await remoteConversation(cache, t.id, t.channelId);
      if (this.closed || this.cache !== cache || cache.closed) return false;
      if (
        reconcileAuthenticated(this.store, t, fresh.messages, cache.owner) ||
        (imported && !matchesDownload(this.store, t, fresh, imported)) ||
        this.store.thread(t.id).sessionId !== t.sessionId
      )
        throw new LocalError(
          "history_changed",
          "The conversation changed. Send a new prompt before compacting.",
          409,
        );
      if (
        fresh.side?.parentAiThreadId !== t.side?.parentAiThreadId ||
        (t.side &&
          fresh.side &&
          !reconcileHistory(t.side.history, fresh.side.history).intact)
      )
        return false;
    }
    if (
      t.side &&
      checkedItems(this.store, t.side, this.store.rootSynced(t)) !== t.side
    )
      return false;
    const verify = await validateCheckpoint(this.store, t, this.cache?.call);
    const cache = this.cache;
    if (!verify || !imported || !cache || !this.store.rootSynced(t))
      return verify;
    // Check again after adapter setup. Leave the prior proof intact so
    // the next ordinary turn can rebuild from the changed conversation.
    return async () => {
      const fresh = await remoteConversation(cache, t.id, t.channelId);
      if (
        cache !== this.cache ||
        !matchesDownload(this.store, t, fresh, imported)
      )
        throw new LocalError(
          "history_changed",
          "The conversation changed before compaction.",
          409,
        );
      return typeof verify === "function" ? verify() : verify;
    };
  }
  private async runCompaction(
    t: PrivateThread,
    sessionId: string,
    c: Compaction,
    last?: Run,
  ) {
    const probe = new AbortController();
    // A harness started after close() is stopped at once.
    const onStop = (stop: () => void) => {
      if (this.closed) stop();
      else
        this.compactionStops.set(c.id, () => {
          probe.abort();
          stop();
        });
    };
    onStop(() => probe.abort());
    const model = last?.settings?.model ?? t.model;
    let error: string | undefined;
    try {
      const state = this.store.retries.checkpoints;
      const revision = state.revision(t.id);
      const reject = () => {
        if (!this.closed && this.store.hasThread(t.id)) {
          this.store.transaction(() => {
            state.scrub(t.id);
            this.store.saveThread(
              { ...this.store.thread(t.id), sessionId: null },
              false,
            );
          });
        }
        throw new LocalError(
          "context_changed",
          "Context changed. Send a new prompt before compacting.",
          409,
        );
      };
      const authorization = await this.authorizedContext(t);
      if (!authorization) reject();
      const beforeSend = async () => {
        probe.signal.throwIfAborted();
        if (typeof authorization === "function" && !(await authorization()))
          reject();
        probe.signal.throwIfAborted();
        if (
          this.closed ||
          this.cache?.closed ||
          !this.store.hasThread(t.id) ||
          this.store.thread(t.id).sessionId !== t.sessionId ||
          state.revision(t.id) !== revision
        )
          throw new LocalError(
            "history_changed",
            "The conversation changed before compaction.",
            409,
          );
        // Invalidate only after proof, immediately before the native write.
        if (t.harness !== "work-system" && state.read(t.id))
          state.invalidate(t.id);
      };
      probe.signal.throwIfAborted();
      if (t.harness === "work-system") {
        const aiModelId = last?.aiModelId;
        const connection = await this.workSystemConnection(
          t,
          aiModelId,
          model,
          (email) => {
            if (aiModelId && model)
              this.modelBindings.require(
                t.connectionId,
                email,
                aiModelId,
                model,
              );
          },
        );
        probe.signal.throwIfAborted();
        const { compactedTokens, piCompact } = await import("./pi-turn.ts");
        const context = this.piContext(t);
        const summary = await piCompact(connection, {
          ...context,
          beforeSend,
          signal: probe.signal,
        });
        if (!this.closed) {
          this.piSummaries.save(
            t.id,
            summary,
            context.history.at(-1)?.id ?? null,
          );
          // The composer shows the compacted context until the next turn
          // measures it (04 4-16).
          const latest = this.store.harnessHistory(t.id).runs.at(-1);
          if (latest?.contextUsage) {
            const tokens = compactedTokens(summary);
            const size = latest.contextUsage.modelContextWindow;
            latest.contextUsage = {
              ...latest.contextUsage,
              last: { totalTokens: tokens },
              remainingPercent: size
                ? Math.max(0, Math.round(100 * (1 - tokens / size)))
                : null,
              observedAt: new Date().toISOString(),
            };
            this.store.saveRun(latest);
          }
        }
      } else {
        const direct = await this.resolveDirectModel(
          t.harness,
          t.connectionId,
          last?.aiModelId,
          model,
        );
        probe.signal.throwIfAborted();
        const binary = await this.executables.resolve(t.harness);
        probe.signal.throwIfAborted();
        if (t.harness === "claude") {
          const version = await readHarnessVersion(binary, this.projects.dir);
          probe.signal.throwIfAborted();
          if (isClaudeVersionUnsupported(version))
            throw new LocalError(
              "unsupported_version",
              claudeCodeMinVersionMessage,
              409,
            );
          await claudeCompact(
            binary,
            t.cwd,
            sessionId,
            model,
            onStop,
            direct?.credential.apiKey,
            beforeSend,
          );
        } else {
          await this.store.sessions.prepareResume(
            t.id,
            sessionId,
            probe.signal,
          );
          const overrides = await personalFeatureOverrides(
            binary,
            t.cwd,
            probe.signal,
          );
          probe.signal.throwIfAborted();
          await compactCodex(
            binary,
            t.cwd,
            sessionId,
            {
              cwd: t.cwd,
              developerInstructions: agentInstructions(
                last?.settings,
                !!t.side,
              ),
              ...threadPolicy(last?.settings?.permissionMode ?? "ask"),
              ...(model ? { model } : {}),
              ...(direct && { modelProvider: "work_system" }),
            },
            overrides,
            onStop,
            direct?.credential,
            beforeSend,
          );
        }
      }
    } catch (e) {
      error =
        e instanceof Error && e.message
          ? e.message
          : "Context compaction failed.";
    }
    this.compactionStops.delete(c.id);
    // Closing the device stopped the harness; startup records it as failed.
    if (!this.closed) this.compactions.finish(c, error);
  }
}
