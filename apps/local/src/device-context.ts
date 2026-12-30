import { createHash } from "node:crypto";
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import {
  contextCommands,
  contextComposition,
  contextCursor,
  dataContextLocation,
} from "@work-system/protocol/context";
import type { PluginScreenContext } from "@work-system/protocol/plugin-screen-context";
import { z } from "zod";
import { agentInstructions } from "./agent-instructions.ts";
import { reconcileAuthenticated } from "./ai-thread-mirror.ts";
import {
  assemblyLimit,
  characterBudget,
  contextTooLarge,
  historyLimit,
} from "./context-budget.ts";
import {
  binding,
  type Checkpoint,
  type HistoryProof,
  nativeImportGap,
} from "./context-checkpoints.ts";
import type { CacheMessage, ConversationCache } from "./conversation-cache.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore, PrivateThread, Run } from "./private-store.ts";
import { observeLoss, type Regrant, recoverPosts } from "./regrant.ts";
import { type RunLocation, withDataChannelLocation } from "./run-location.ts";
import { contextAssembledMethod } from "./run-log.ts";
import { formatPluginScreenContext } from "./run-plugin-context.ts";
import {
  cachedHistory,
  completedHistory,
  editedHistory,
  orderedSide,
  type RemoteReplay,
  remoteConversation,
  type SideBoundary,
  sideInjectionHistory,
} from "./side-conversation.ts";

import {
  checkedItems,
  type HistoryProjection,
  historyProjection,
  reconcileHistory,
} from "./side-snapshot.ts";

export const deviceContextFields = {
  contextAssembly: z.literal("device-v1").optional(),
  context: z.string().max(130000).optional(),
  contextComposition: contextComposition.optional(),
  contextCursor: contextCursor.optional(),
  contextOffline: z.boolean().optional(),
  contextLocation: dataContextLocation.optional(),
};
const supplied = z.object(deviceContextFields);
type Input = z.infer<typeof supplied>;
type Cursor = z.infer<typeof contextCursor>;
type Snapshot = z.infer<typeof contextCommands.assemble.output>;
export type ContextPost = (name: string, input: unknown) => Promise<unknown>;
const revisionWarning =
  "Earlier answers are historical. They may reflect old wording. To recall a decision, prefer the user's latest explicit choice over conflicting assistant replies. Don't infer execution.";
const unavailable = () =>
  new LocalError(
    "context_unavailable",
    "Could not verify this conversation's context. Reconnect and try again.",
    409,
  );

function changedDuringAssembly(error: unknown) {
  return (
    error instanceof LocalError &&
    error.status === 409 &&
    error.code === "context_changed"
  );
}

function verificationFailure(error: unknown) {
  return changedDuringAssembly(error)
    ? new LocalError(
        "context_changed",
        "The conversation changed while preparing this request. Please try again.",
        409,
      )
    : unavailable();
}

function denied(error: unknown) {
  return (
    error instanceof LocalError &&
    !["unknown_command", "command_not_found"].includes(error.code) &&
    ([401, 403, 404, 410].includes(error.status) ||
      [
        "wrong_account",
        "unauthenticated",
        "forbidden",
        "not_found",
        "context_changed",
      ].includes(error.code))
  );
}

async function currentProof(
  post: ContextPost,
  destination: { channelId: string; threadId?: string },
  cursor: Cursor,
) {
  const command = agentRunCommands.checkPreparedContext;
  const proof = await post(command.name, { ...destination, cursor });
  return command.output.safeParse(proof).data?.allowed === true;
}

// The previous delivery binds the exact prior attempts and dependency
// versions. A new assembly alone could certify a newer post with the same ID.
async function confirmHistory(
  post: ContextPost,
  target: { channelId: string; threadId?: string },
  saved: Pick<HistoryProof, "runId" | "answerId" | "accessId">,
  sourceThreadIds?: string[],
) {
  const command = agentRunCommands.get;
  const result = command.output.safeParse(
    await post(command.name, {
      answerId: saved.answerId,
      checkContextAccess: {
        runId: saved.runId,
        accessId: saved.accessId,
        ...(sourceThreadIds && { sourceThreadIds }),
        channelId: target.channelId,
        threadId: target.threadId,
      },
    }),
  ).data;
  return (
    result?.contextAccessAllowed === true &&
    result.run === null &&
    result.items.length === 0 &&
    result.nextCursor === 0 &&
    !result.hasMore &&
    (!sourceThreadIds ||
      (result.contextSources?.length === sourceThreadIds.length &&
        result.contextSources.every(
          (p, i) => p.private && p.threadId === sourceThreadIds[i],
        )))
  );
}

// Keep the live external anchor separate from the frozen AI boundary. Never
// ask for the parent prompt as an ordinary thread: that would open later turns.
function scope(store: PrivateStore, thread: PrivateThread) {
  const roots = new Set<string>();
  let current = thread;
  while (current.side) {
    if (roots.has(current.id) || roots.size >= 999) throw unavailable();
    roots.add(current.id);
    const parent = current.side.parentAiThreadId;
    if (!store.hasThread(parent)) {
      const external = current.side.external;
      if (!external) return;
      if (
        external.channelId !== thread.channelId ||
        !external.excludeThreadIds.includes(parent)
      )
        throw unavailable();
      for (const id of external.excludeThreadIds) roots.add(id);
      if (
        roots.size > 1000 ||
        (external.threadId && roots.has(external.threadId))
      )
        throw unavailable();
      return {
        channelId: thread.channelId,
        threadId: external.threadId,
        roots: [...roots],
      };
    }
    current = store.thread(parent);
    if (
      current.channelId !== thread.channelId ||
      current.projectId !== thread.projectId
    )
      throw unavailable();
  }
  roots.add(current.id);
  return {
    channelId: thread.channelId,
    threadId: current.parentThreadId ?? undefined,
    roots: [...roots],
  };
}

function digest(messages: CacheMessage[], corrected?: SideBoundary) {
  const payload = corrected
    ? [messages, corrected.history.map((p) => p.postId)]
    : messages;
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function downloaded(
  store: PrivateStore,
  t: PrivateThread,
  messages: CacheMessage[],
) {
  const { runs, unstarted } = store.harnessHistory(t.id);
  const local = new Set(runs.flatMap((r) => [r.promptId, r.answerId]));
  return messages.filter(
    ({ metadata: m, content }) =>
      !unstarted.has(m.thread_id) &&
      !local.has(m.thread_id) &&
      (m.thread_id !== t.id || t.imported) &&
      content.some((p) => p.text.trim()),
  );
}

// The assembly excludes the AI thread. A valid receipt cannot detect an
// edit to a remote prompt when a native session is about to be compacted.
export function matchesDownload(
  store: PrivateStore,
  t: PrivateThread,
  fresh: Awaited<ReturnType<typeof remoteConversation>>,
  expected: string,
) {
  return (
    !fresh.side &&
    fresh.root.parentThreadId === t.parentThreadId &&
    digest(downloaded(store, t, fresh.messages)) === expected
  );
}

function priorAttempts(
  store: PrivateStore,
  id: string,
  current?: Run,
  withheld?: ReadonlySet<string>,
) {
  const hidden = store.retries.checkpoints.redacted(id);
  const saved = store.retries.checkpoints.read(id)?.saved;
  const excluded = new Set(saved?.excludedAttempts);
  const revised = store.retries.checkpoints.revised(id);
  return store
    .harnessHistory(id)
    .runs.filter(
      (r, index) =>
        r.id !== current?.id &&
        r.answerId !== current?.answerId &&
        !(
          (excluded.has(r.id) ||
            (saved?.regrant && index >= saved.regrant.size)) &&
          (r.state === "failed" || r.state === "interrupted")
        ) &&
        !hidden.has(r.promptId) &&
        store.parentSyncState(r.promptId) !== "rejected",
    )
    .map((r) =>
      r.state !== "completed" ||
      hidden.has(r.answerId) ||
      withheld?.has(r.answerId) ||
      store.parentSyncState(r.answerId) === "rejected"
        ? { ...r, answer: "", summary: "", planMode: false }
        : revised.has(r.id)
          ? { ...r, summary: "", planMode: false }
          : r,
    );
}

// The proof checks still see unsuccessful attempts, even before a reduced
// checkpoint exists. Only the model history omits them. Retry is a new run.
function replayable(r: Run) {
  return r.state !== "failed" && r.state !== "interrupted";
}

export function replayableRuns(...args: Parameters<typeof priorAttempts>) {
  return priorAttempts(...args).filter(replayable);
}

function isSensitive(input: Input) {
  return (
    !!input.contextCursor?.accessId ||
    input.contextComposition?.sensitive === true ||
    !!input.contextLocation ||
    /<(?:shared_from|private|location)\b|visibility="private"/i.test(
      input.context ?? "",
    )
  );
}

function snapshotInput(snapshot: Snapshot, previous?: Cursor): Input {
  const { context, composition, cursor, location } = snapshot;
  return {
    context,
    contextComposition: composition,
    contextCursor: cursor,
    contextLocation: !composition.mode && previous ? undefined : location,
  };
}

function channelLocation(input: Input, channelId: string, workspace?: string) {
  const location = input.contextLocation;
  return location &&
    location.channelId === channelId &&
    location.rdbId === workspace
    ? location
    : undefined;
}

function rendered(input: Input, channelId: string, workspace?: string) {
  const location = channelLocation(input, channelId, workspace);
  return location && input.contextComposition?.mode !== "delta"
    ? withDataChannelLocation(input.context, location)
    : input.context;
}

// This value only crosses the local transaction in memory. No command input
// field, row, retry, or future run can supply a prepared start.
export type PreparedStart = {
  cache: ConversationCache;
  id: string;
  channelId: string;
  parentThreadId: string | null;
  limit: number;
  input: Input;
};

export async function prepareDeviceStart(
  cache: ConversationCache,
  thread: PrivateThread,
  settings: Run["settings"],
  prompt: string,
  plugins: PluginScreenContext[] | undefined,
  window: number | undefined,
  check: () => void,
): Promise<PreparedStart> {
  const { id, channelId, parentThreadId } = thread;
  if (thread.side || thread.imported || thread.sessionId) throw unavailable();
  const budget = characterBudget(
    window,
    prompt,
    agentInstructions(settings, false),
    plugins?.map(formatPluginScreenContext).join("\n\n") ?? "",
  );
  if (budget === 0) throw contextTooLarge();
  const limit = assemblyLimit(budget);
  const command = contextCommands.assemble;
  const request = command.input.parse({
    channelId,
    ...(parentThreadId && { threadId: parentThreadId }),
    excludeThreadIds: [id],
    ...(limit < 120000 && { maxCharacters: limit }),
  });
  // A previous run may finish syncing during the server's final validation.
  // Only a conflict from the assembly itself permits one fresh attempt.
  let value: unknown;
  try {
    for (let attempt = 0; ; attempt++) {
      check();
      await cache.authenticated();
      check();
      try {
        value = await cache.call(command.name, request);
        break;
      } catch (error) {
        if (attempt || !changedDuringAssembly(error)) throw error;
      }
    }
  } catch (error) {
    check();
    if (
      error instanceof LocalError &&
      [401, 403, 404, 410].includes(error.status)
    ) {
      if (
        error.code === "unknown_command" ||
        error.code === "command_not_found"
      )
        throw unavailable();
      throw new LocalError(
        error.status === 404 ? "not_found" : error.code,
        "This conversation is unavailable.",
        error.status,
      );
    }
    throw verificationFailure(error);
  }
  check();
  const result = command.output.safeParse(value).data;
  if (
    !result ||
    result.composition.mode === "delta" ||
    result.composition.threadIds.includes(id) ||
    result.unavailableAnswerIds?.length ||
    (result.location &&
      (result.location.channelId !== channelId ||
        result.location.rdbId !== cache.workspace))
  )
    throw unavailable();
  const input = snapshotInput(result);
  if (isSensitive(input) && !(result.cursor.accessId && result.cursor.receipt))
    throw unavailable();
  if (
    budget !== undefined &&
    Buffer.byteLength(rendered(input, channelId, cache.workspace) ?? "") >
      budget
  )
    throw contextTooLarge();
  return { cache, id, channelId, parentThreadId, limit, input };
}

/** Per-attempt state. No prepared receipt or expanded prompt is copied by Retry. */
export class DeviceContext {
  private readonly store: PrivateStore;
  private readonly thread: PrivateThread;
  private readonly run: Run;
  private readonly cache?: ConversationCache;
  private readonly post?: ContextPost;
  private readonly workspace?: string;
  private readonly current: () => boolean;
  private staged?: Input;
  private sent = false;
  private dispatched = false;
  private reviewText?: string;
  private readonly reviewId?: string;
  private editedPrompts: RemoteReplay["editedPrompts"] = new Map();
  private revisedHistory = false;
  private readonly nativeResume: boolean;

  // A previous recovery can establish a revision without identifying the
  // affected question. The warning confers no access and implies no timing.
  get revisionNotice() {
    return this.revisedHistory && (!this.nativeResume || this.newSession)
      ? revisionWarning
      : undefined;
  }
  get reviewReference() {
    return this.reviewText;
  }
  checkReview() {
    if (!this.reviewId) return;
    const eligible = replayableRuns(
      this.store,
      this.thread.id,
      this.run,
      this.withheld,
    );
    const fresh =
      this.thread.harness === "work-system" ||
      !this.thread.sessionId ||
      this.newSession ||
      !!this.reviewText;
    const reference = this.store.plans.forDelivery(this.run, eligible, fresh);
    if (reference && !this.reviewText) {
      this.reviewText = reference;
      this.setWindow(this.modelWindow);
      if (!this.fits(this.external)) throw contextTooLarge();
    }
  }
  private ownerOnly = false;
  private external?: string;
  private destination?: { channelId: string; threadId?: string };
  private replay: string[] = [];
  private frozen: string[] = [];
  private readonly withheld = new Set<string>();
  private synced = new Set<string>();
  private readonly syncedParent = new Set<string>();
  private inspectReplay() {
    const { synced, unverified, discarded } = this.store.delivery.replayStatus(
      this.thread.id,
      this.run.id,
    );
    this.synced = synced;
    if (discarded.size) {
      // A terminal failure will never become a synchronized success.
      // Quarantine the attempt once, without poisoning retries of the ID.
      this.store.transaction(() => {
        for (const r of this.store.harnessHistory(this.thread.id).runs)
          if (discarded.has(r.answerId))
            this.state.observe(r, undefined, undefined, false, false, true);
        this.state.discardMemory(this.thread.id);
        this.revision = this.state.revision(this.thread.id);
        this.reset();
      });
    }
    for (const id of unverified) this.withheld.add(id);
    this.syncedParent.clear();
    if (this.thread.side) {
      // Only frozen passages are candidates. Never import newer parent posts.
      const sources = new Set([
        this.thread.side.parentAiThreadId,
        ...this.thread.side.history.flatMap((p) =>
          p.sourceThreadId ? [p.sourceThreadId] : [],
        ),
      ]);
      const references = new Set(
        this.thread.side.history
          .filter((p) => p.role === "assistant")
          .map((p) => p.postId),
      );
      const verifiedItems = new Set(
        this.store.rootSynced(this.thread)
          ? this.thread.side.history
              .filter((p) => p.kind === "item")
              .map((p) => p.postId)
          : [],
      );
      for (const source of sources) {
        const parent = this.store.delivery.replayStatus(source);
        for (const id of parent.discarded)
          if (references.has(id)) this.withheld.add(id);
        for (const id of parent.synced)
          if (references.has(id)) this.syncedParent.add(id);
        // Only a server-frozen item can be verified while its parent is still
        // running. The server checks its revision separately from the body.
        for (const id of parent.unverified)
          if (references.has(id) && !verifiedItems.has(id))
            this.withheld.add(id);
      }
    }
  }
  get text() {
    return this.external;
  }
  get deltaLocation() {
    return this.staged?.contextComposition?.mode === "delta"
      ? channelLocation(this.staged, this.thread.channelId, this.workspace)
      : undefined;
  }

  // Presentation only. Never persist a path or use this hint to authorize
  // a session, a source or a cache read. A cold runtime starts empty.
  private readonly locations?: Map<string, string>;
  private readonly previousLocation?: string;
  private locationKey?: string;
  private locationStamp(session: string, boundary: string, receipt: string) {
    return createHash("sha256")
      .update(JSON.stringify([session, boundary, receipt, this.locationKey]))
      .digest("hex");
  }
  retainsLocation(
    location: RunLocation,
    session: string | null | undefined,
    online: boolean,
  ) {
    const t = this.thread;
    const stage = this.staged;
    this.locationKey = undefined;
    if (
      !this.locations ||
      !this.canRead ||
      !stage?.contextCursor?.receipt ||
      !stage.contextComposition?.mode ||
      stage.contextOffline ||
      t.side ||
      t.harness === "work-system" ||
      (t.projectId && !location.branch)
    )
      return false;
    this.locationKey = JSON.stringify([
      location,
      stage.contextLocation,
      this.run.worktreeKey,
      this.run.settings?.permissionMode,
      this.run.settings?.actionApprovals,
      this.run.planMode,
      t.visibility,
      online,
    ]);
    if (
      !session ||
      !this.nativeResume ||
      this.newSession ||
      this.compacted ||
      stage.contextComposition.mode !== "delta" ||
      !this.previousLocation
    )
      return false;
    const prior = this.state.read(t.id);
    const saved = prior?.saved;
    // An authorized addition can change the new access ID. Match the
    // preceding signed receipt and let beforeSend verify the new one.
    return !!(
      !prior?.uncertain &&
      saved?.session === session &&
      saved.boundary &&
      saved.cursor?.receipt &&
      (!saved.cursor.accessId || stage.contextCursor.accessId) &&
      saved.binding === binding(t, this.run) &&
      this.previousLocation ===
        this.locationStamp(session, saved.boundary, saved.cursor.receipt)
    );
  }
  private compacted = false;
  private cacheDigest?: string;
  private revision = 0;
  private budget?: number;
  private modelWindow?: number;
  private remote: CacheMessage[] = [];
  private restricted = false;
  private canRead = false;
  private newSession = false;
  private readonly initial?: Input;
  private restored?: RemoteReplay;
  private sidePairs: RemoteReplay["sidePairs"] = [];
  private pairs: RemoteReplay["pairs"] = [];
  private opening?: PreparedStart;
  constructor(
    store: PrivateStore,
    thread: PrivateThread,
    run: Run,
    current: () => boolean,
    workspace?: string,
    cache?: ConversationCache,
    initial?: Input,
    post?: ContextPost,
    restored?: RemoteReplay,
    opening?: PreparedStart,
    locations?: Map<string, string>,
  ) {
    this.locations = locations;
    this.previousLocation = locations?.get(thread.id);
    locations?.delete(thread.id);
    this.opening = opening;
    this.restored = restored;
    this.store = store;
    this.thread = thread;
    // Codex assigns its new session ID between history injection and the
    // user turn. Both preflights belong to the same fresh delivery.
    this.nativeResume = !!thread.sessionId && thread.harness !== "work-system";
    this.revision = this.state.revision(thread.id);
    this.savedHistory = this.state.read(thread.id)?.saved?.historyProof;
    this.run = run;
    this.reviewId = store.plans.reviewSource(run);
    this.current = current;
    this.workspace = workspace;
    this.cache = cache;
    this.initial = initial && supplied.parse(initial);
    this.post = post ?? cache?.call;
  }
  private get state() {
    return this.store.retries.checkpoints;
  }
  private check() {
    if (
      !this.current() ||
      this.cache?.closed ||
      !this.store.hasThread(this.thread.id)
    )
      throw unavailable();
  }
  private checkPrompt() {
    this.check();
    if (
      this.store.parentSyncState(this.thread.id) === "rejected" ||
      this.store.parentSyncState(this.run.promptId) === "rejected" ||
      this.state.redacted(this.thread.id).has(this.run.promptId)
    ) {
      this.scrub();
      throw unavailable();
    }
  }
  get historyOptions() {
    return {
      query: this.run.prompt,
      maxCharacters: historyLimit(this.budget, this.external),
      maxBytes:
        this.budget === undefined
          ? undefined
          : Math.max(0, this.budget - Buffer.byteLength(this.external ?? "")),
    };
  }
  get historyCache() {
    return this.canRead ? this.cache : undefined;
  }
  get allowFork() {
    const { side } = this.thread;
    if (
      !side ||
      this.newSession ||
      this.withheld.size ||
      this.staged ||
      this.state.read(side.parentAiThreadId)
    )
      return false;
    if (!this.store.hasThread(side.parentAiThreadId)) return false;
    const parent = this.store.thread(side.parentAiThreadId);
    if (!side.manifest?.beforePromptId) {
      const latest = this.store.harnessHistory(parent.id).runs.at(-1);
      if (
        latest?.id !== side.runId ||
        (side.activeRunId &&
          (latest?.endedAt ||
            this.store.events.lastSequence(side.activeRunId) !==
              side.eventCursor))
      )
        return false;
    }
    return (
      parent.sessionId === side.parentSessionId &&
      parent.connectionId === this.thread.connectionId &&
      !this.state.redacted(parent.id).size
    );
  }
  get boundary() {
    return this.state.read(this.thread.id)?.saved?.boundary;
  }
  get priorRuns() {
    return this.attempts.filter(replayable);
  }
  private get attempts() {
    const runs = priorAttempts(
      this.store,
      this.thread.id,
      this.run,
      this.withheld,
    ).filter((r) => !this.skipped.has(r.id));
    if (this.regrant || (this.authorized && !this.thread.side)) {
      for (const [i, r] of runs.entries()) {
        const text =
          this.regrant?.answers.get(r.answerId) ??
          (!this.thread.side && this.authorized?.answers.get(r.answerId));
        if (
          text &&
          !r.answer &&
          r.state === "completed" &&
          !this.withheld.has(r.answerId) &&
          this.store.delivery.finished(r.id) &&
          this.store.parentSyncState(r.promptId) === "synced" &&
          this.store.parentSyncState(r.answerId) === "synced"
        )
          runs[i] = { ...r, answer: text, summary: "", planMode: false };
      }
    }
    return this.reviewText
      ? runs.map((r) =>
          r.id === this.reviewId
            ? { ...r, answer: "", summary: "", planMode: false }
            : r,
        )
      : runs;
  }
  get messages() {
    const hidden = this.state.redacted(this.thread.id);
    const visible = this.remote.filter(
      (m) =>
        !hidden.has(m.metadata.thread_id) ||
        (m.role === "assistant" &&
          !this.thread.side &&
          this.authorized?.answers.has(m.metadata.thread_id)),
    );
    return editedHistory(visible, this.editedPrompts, this.pairs);
  }
  get side(): SideBoundary | undefined {
    return this.visibleSide(
      this.authorized?.side ?? orderedSide(this.thread.side, this.sidePairs),
    );
  }
  private visibleSide(side?: SideBoundary) {
    if (!side) return undefined;
    const hidden = this.state.redacted(this.thread.id);
    for (const id of this.state.redacted(side.parentAiThreadId)) hidden.add(id);
    const visible = (p: SideBoundary["history"][number]) =>
      !this.withheld.has(p.postId) &&
      (!hidden.has(p.postId) ||
        (p.role === "assistant" &&
          !!this.authorized?.side &&
          this.authorized.answers.has(p.postId)));
    return {
      ...side,
      history: side.history.filter(visible),
      activeHistory: side.activeHistory.filter(visible),
    };
  }
  private reset() {
    this.newSession = true;
    this.nativeImport = undefined;
    this.recoveringImport = undefined;
    this.thread.sessionId = null;
    this.setWindow(this.modelWindow);
    this.store.saveThread(this.thread, false);
  }
  private regrant?: Regrant;
  private verifiedReturn = false;
  private loss?: ReturnType<typeof observeLoss>;
  private scrub() {
    this.regrant = undefined;
    this.revisedHistory = false;
    this.editedPrompts = new Map();
    this.revisedPrefix = undefined;
    this.intactParent = undefined;
    this.authorized = undefined;
    this.candidate = undefined;
    const t = this.thread;
    this.store.transaction(() => {
      this.state.scrub(t.id, [
        ...this.remote
          .filter((m) => m.role === "assistant")
          .map((m) => m.metadata.thread_id),
        ...(t.side?.history
          .filter((p) => p.role === "assistant")
          .map((p) => p.postId) ?? []),
      ]);
      if (t.side) {
        // Persist the redacted boundary in server order. A delivery-only
        // swap could otherwise reorder surviving prompts after a removal.
        const filtered = this.visibleSide(t.side);
        if (filtered)
          t.side = {
            ...filtered,
            activeHistory: [],
            parentSessionId: null,
            completedTurnId: null,
          };
      }
      this.reset();
    });
  }
  private verifyItems(remote: boolean) {
    const t = this.thread;
    if (!t.side) return;
    const clean = checkedItems(this.store, t.side, remote);
    if (clean === t.side) return;
    this.store.transaction(() => {
      this.state.scrub(
        t.id,
        this.remote
          .filter((m) => m.role === "assistant")
          .map((m) => m.metadata.thread_id),
      );
      t.side = clean;
      this.reset();
    });
  }
  private readonly skipped = new Set<string>();
  private readonly failedReturns = new Set<string>();
  private readonly excludedAnswers = new Set<string>();
  private readonly excludedRuns = new Set<string>();
  private projection?: HistoryProjection;
  private revisedPrefix?: {
    prefix: HistoryProjection;
    latest: HistoryProjection;
  };
  private intactParent?: HistoryProjection;
  private candidate?: HistoryProjection;
  private authorized?: HistoryProjection;
  private readonly savedHistory?: HistoryProof;
  private considerHistory(
    fresh: SideBoundary | undefined,
    raw: CacheMessage[],
  ) {
    const t = this.thread;
    if (!this.cache || !this.store.rootSynced(t)) return;
    const proof = this.savedHistory;
    const visible = this.side;
    // Seal only rows which survived the local cutoff and redaction filters.
    // A response containing later, unselected parent rows cannot expand it.
    const latest = historyProjection(t, this.cache, visible, this.remote);
    if (!proof) {
      this.projection = latest;
      return;
    }
    const ordered = orderedSide(fresh, this.sidePairs);
    let current =
      latest?.digest === proof.digest
        ? latest
        : historyProjection(t, this.cache, ordered, this.remote, proof.through);
    // Old readers sealed the raw server order. Check the original, exact
    // prefix before projecting the confirmed swaps. Keep its original
    // answer set, cutoff and digest, including after a previous regrant.
    if (
      current?.digest !== proof.digest &&
      (ordered !== fresh || raw !== this.remote)
    ) {
      const prior = historyProjection(t, this.cache, fresh, raw, proof.through);
      if (prior?.digest === proof.digest)
        current = { ...prior, side: orderedSide(prior.side, this.sidePairs) };
    }
    if (current && proof.digest === current.digest && !this.skipped.size) {
      this.projection = latest;
      const hidden = this.state.redacted(t.id);
      const visibleIds = new Set(visible?.history.map((p) => p.postId));
      const ids = [...current.answers.keys()];
      const missing = ids.some(
        (id) => hidden.has(id) || (t.side && !visibleIds.has(id)),
      );
      if (
        ids.every(
          (id) =>
            !this.withheld.has(id) &&
            this.store.parentSyncState(id) === "synced",
        ) &&
        !current.side?.history.some(
          (p) => p.role === "user" && !visibleIds.has(p.postId),
        )
      ) {
        if (missing) {
          this.candidate = current;
          // A parent can scrub its entire session for a change beyond
          // this child's cutoff. Distinguish that filter from a loss in
          // the child's own, independently sealed history.
          if (
            current.side &&
            fresh &&
            t.side &&
            !hidden.size &&
            !this.withheld.size &&
            !t.side.activeHistory.length &&
            t.side.history.length === current.side.history.length &&
            reconcileHistory(t.side.history, fresh.history).intact
          )
            this.intactParent = current;
        } else if (current.side && latest && !proof.restored)
          this.intactParent = current;
      }
    } else if (
      !t.side &&
      proof.through &&
      !proof.restored &&
      current &&
      latest &&
      this.cleanPrefix() &&
      this.remote.every(
        ({ metadata: m }) =>
          m.author === this.cache?.owner &&
          m.visibility === "private" &&
          !m.shared_from &&
          (m.thread_id === t.id || m.parent_id === t.id),
      )
    ) {
      // A changed prefix or interrupted session needs a fresh projection.
      // Require the last completed delivery's full answer manifest even
      // when the aggregate digest still matches.
      this.revisedPrefix = { prefix: current, latest };
      this.revisedHistory = current.digest !== proof.digest;
      this.state.discardMemory(t.id);
      this.reset();
    }
    return this.candidate?.side;
  }
  private restrictHistory(saved?: Checkpoint) {
    const t = this.thread;
    const candidate = this.candidate;
    if (candidate && !t.side) {
      // A matching imported prefix can include echoes of local answers.
      // Keep its veto, but only the separate regrant may restore those
      // outputs. Older imported checkpoints without a seal fail closed.
      const imported = new Set(
        this.remote
          .filter((m) => m.role === "assistant")
          .map((m) => m.metadata.thread_id),
      );
      // The loss marker can be retired when an interrupted return cannot
      // be proved. Its exclusions must still veto an ordinary local replay.
      if (
        saved?.regrant ||
        saved?.excludedAttempts?.length ||
        t.imported ||
        imported.size
      ) {
        const hidden = this.state.redacted(t.id);
        const answers = new Map(
          [...candidate.answers].filter(
            ([id]) => imported.has(id) && hidden.has(id),
          ),
        );
        this.candidate =
          this.regrant || answers.size ? { ...candidate, answers } : undefined;
      }
    }
    // Compare the actual restoration, not a discarded local candidate.
    if (this.savedHistory && this.savedHistory.restored !== !!this.candidate) {
      this.state.discardMemory(t.id);
      this.reset();
    }
  }
  private historyProof(): HistoryProof | undefined {
    const before = this.savedHistory;
    const current = this.projection;
    const cursor = this.staged?.contextCursor;
    if (this.authorized && before) return { ...before, restored: true };
    if (
      current &&
      cursor?.accessId &&
      cursor.receipt &&
      this.replay.length &&
      !this.run.reviewTarget
    ) {
      const admitted = new Set(this.replay);
      if ([...current.answers.keys()].every((id) => admitted.has(id))) {
        // A newly finished local run may still be waiting for a server bind.
        if (
          before?.digest === current.digest &&
          this.store.delivery.finished(before.runId)
        )
          return { ...before, restored: false };
        return {
          digest: current.digest,
          through: current.through,
          runId: this.run.id,
          answerId: this.run.answerId,
          accessId: cursor.accessId,
          restored: false,
        };
      }
    }
    return before && { ...before, restored: false };
  }
  private async readRemote() {
    this.verifiedReturn = false;
    this.regrant = undefined;
    this.loss = undefined;
    // A restored side can itself invalidate the native cursor below. Only
    // accept a completed checkpoint that was certain on entry.
    const prior = this.state.read(this.thread.id);
    let download: Awaited<ReturnType<typeof remoteConversation>> | undefined;
    this.authorized = undefined;
    this.candidate = undefined;
    this.projection = undefined;
    this.revisedPrefix = undefined;
    this.revisedHistory = false;
    this.intactParent = undefined;
    const t = this.thread;
    let authorizedSide = t.side;
    let raw: CacheMessage[] | undefined;
    let edits: RemoteReplay["editedPrompts"];
    if (!this.cache) {
      if (t.imported) throw unavailable();
      return;
    }
    // The import path has just authenticated and materialized the root. On
    // subsequent restores validate it again, never read a stale file alone.
    if (this.restored) {
      edits = this.restored.editedPrompts;
      this.pairs = this.restored.pairs;
      this.sidePairs = this.restored.sidePairs;
      this.remote = this.restored.messages;
      this.restored = undefined;
    } else if (
      t.imported ||
      (this.store.rootSynced(t) &&
        (t.side ||
          this.synced.size ||
          this.run.postCreatedAt ||
          this.state.read(t.id)?.saved?.cursor?.receipt))
    ) {
      const fresh = await remoteConversation(this.cache, t.id, t.channelId);
      this.check();
      if (fresh.side?.parentAiThreadId !== t.side?.parentAiThreadId)
        throw unavailable();
      download = fresh;
      this.loss = observeLoss(
        this.store,
        t,
        this.run,
        prior?.saved,
        fresh,
        this.cache.owner,
      );
      if (t.side && fresh.side) {
        authorizedSide = fresh.side;
        const { history, intact } = reconcileHistory(
          t.side.history,
          fresh.side.history,
        );
        const was = t.side.external;
        const now = fresh.side.external;
        const drift =
          !intact ||
          t.side.runId !== fresh.side.runId ||
          (was &&
            (!now ||
              was.channelId !== now.channelId ||
              was.threadId !== now.threadId ||
              was.excludeThreadIds.length !== now.excludeThreadIds.length ||
              was.excludeThreadIds.some(
                (id, i) => id !== now.excludeThreadIds[i],
              )));
        // Retain only the local upload manifest. Remote reauthorization
        // clears parent fork credentials even when the child can resume.
        t.side = { ...fresh.side, history, manifest: t.side.manifest };
        if (drift) this.scrub();
        this.store.saveThread(t, false);
      }
      edits = fresh.editedPrompts;
      this.pairs = fresh.pairs;
      raw = fresh.rows;
      this.sidePairs = fresh.sidePairs;
      this.remote = fresh.messages;
    } else return;
    this.check();
    this.verifyItems(true);
    if (
      reconcileAuthenticated(
        this.store,
        t,
        this.remote,
        this.cache.owner,
        this.run,
      ) ||
      this.revision !== this.state.revision(t.id)
    )
      this.reset();
    this.revision = this.state.revision(t.id);
    const restoringSide = this.considerHistory(
      authorizedSide,
      raw ?? this.remote,
    );
    this.remote = downloaded(this.store, t, this.remote);
    this.editedPrompts = edits;
    if (edits.size) {
      const hidden = this.state.redacted(t.id);
      const selected = new Map<string, string>();
      for (const m of this.remote) {
        const id = m.metadata.thread_id;
        const key = edits.get(id);
        if (key && !hidden.has(id)) selected.set(id, key);
      }
      this.editedPrompts = selected;
    }
    this.revisedHistory = !!(
      this.revisedHistory ||
      this.editedPrompts.size ||
      this.state.read(t.id)?.saved?.revisedHistory
    );
    // First imports learn about edits after the initial budget calculation.
    if (this.revisionNotice) this.setWindow(this.modelWindow);
    // A previously restored answer may be absent from the stored visible
    // subset. Its authenticated projection also participates in the order
    // check, so an old inverted native session cannot silently resume.
    const basis = restoringSide ? authorizedSide : t.side;
    const ordered = orderedSide(basis, this.sidePairs);
    // Old checkpoints describe the raw order. Rebuild once if a frozen
    // reference was corrected, then allow an unchanged session to resume.
    this.cacheDigest = digest(
      this.remote,
      ordered === basis ? undefined : ordered,
    );
    const saved = prior?.saved;
    if (saved?.regrant) {
      const target = scope(this.store, t);
      const post = this.post;
      if (
        target &&
        post &&
        download &&
        !this.skipped.size &&
        !this.withheld.size &&
        !this.revisedPrefix &&
        this.store.rootSynced(t) &&
        (!t.side || restoringSide) &&
        (await this.verifyReturn(saved, !!prior?.uncertain, target, post))
      ) {
        this.verifiedReturn = true;
        const base = restoringSide
          ? restoringSide.history
              .filter((p) => p.role === "assistant")
              .map((p) => p.postId)
          : this.messages
              .filter((m) => m.role === "assistant")
              .map((m) => m.metadata.thread_id);
        this.regrant = await recoverPosts(
          this.store,
          t,
          this.run,
          saved,
          download,
          this.cache.owner,
          base,
          async (proof, ids) => {
            const ok = await confirmHistory(post, target, proof, ids);
            this.check();
            return ok;
          },
          this.excludedRuns,
        );
      }
      // A denial, a new recovery or a smaller admitted set invalidates
      // anything the previous native session might still remember.
      const hidden = this.state.redacted(t.id);
      const previous = saved.replay?.filter((id) => hidden.has(id)) ?? [];
      if (
        previous.length !== (this.regrant?.answers.size ?? 0) ||
        previous.some((id) => !this.regrant?.answers.has(id))
      ) {
        this.state.discardMemory(t.id);
        this.reset();
      }
    }
    this.restrictHistory(saved);
    this.canRead = true;
  }
  private replayIds() {
    const frozen = new Set<string>();
    const ids = new Set(
      this.messages
        .filter((m) => m.role === "assistant")
        .map((m) => m.metadata.thread_id),
    );
    const uploaded = this.thread.side && this.store.rootSynced(this.thread);
    for (const p of this.side?.history ?? []) {
      if (p.role !== "assistant") continue;
      if (p.kind === "item" && uploaded) frozen.add(p.postId);
      else if (
        this.syncedParent.has(p.postId) ||
        (p.kind !== "item" &&
          (uploaded || this.store.parentSyncState(p.postId) === "synced"))
      )
        ids.add(p.postId);
    }
    for (const id of this.synced) ids.add(id);
    for (const id of this.state.redacted(this.thread.id)) ids.delete(id);
    for (const id of this.candidate?.answers.keys() ?? []) ids.add(id);
    for (const id of this.regrant?.answers.keys() ?? []) ids.add(id);
    this.frozen = [...frozen];
    if (ids.size + frozen.size > 4096) {
      this.frozen = [];
      // Never silently truncate an authorization check.
      this.scrub();
      return [];
    }
    return [...ids];
  }
  private get maxCharacters() {
    return assemblyLimit(this.budget);
  }
  private pluginText(sessionId: string | null) {
    return this.store.retries.plugins
      .forRun(this.run.id, this.thread.id)
      .text(sessionId);
  }
  get needsWindow() {
    if (this.modelWindow) return false;
    if (this.pendingImport) return true;
    let bytes =
      Buffer.byteLength(this.external ?? "") +
      Buffer.byteLength(this.run.prompt) +
      Buffer.byteLength(this.pluginText(null)) +
      Buffer.byteLength(this.revisionNotice ?? "") +
      Buffer.byteLength(this.reviewText ?? "");
    if (bytes > 4096 || this.thread.sessionId) return bytes > 4096;
    // Probe an uninspected catalog only for a substantial fresh replay.
    for (const message of this.remote) {
      for (const part of message.content) bytes += Buffer.byteLength(part.text);
      if (bytes > 4096) return true;
    }
    for (const p of this.thread.side?.history ?? []) {
      bytes += Buffer.byteLength(p.text);
      if (bytes > 4096) return true;
    }
    for (const r of this.priorRuns) {
      bytes += Buffer.byteLength(r.prompt) + Buffer.byteLength(r.answer);
      if (bytes > 4096) return true;
    }
    return false;
  }
  private windowBudget(window: number, retained: number, fresh: boolean) {
    return characterBudget(
      window,
      this.run.prompt,
      agentInstructions(this.run.settings, !!this.thread.side),
      [
        this.pluginText(
          fresh || this.thread.harness === "work-system"
            ? null
            : this.thread.sessionId,
        ),
        fresh && this.revisedHistory ? revisionWarning : this.revisionNotice,
        this.reviewText,
      ]
        .filter(Boolean)
        .join("\n"),
      retained,
    );
  }
  private setWindow(window?: number, retained = 0) {
    if (!window) return;
    this.modelWindow = window;
    this.budget = this.windowBudget(window, retained, false);
  }
  private nativeImport?: Checkpoint["nativeImport"];
  private recoveringImport?: ReturnType<typeof nativeImportGap>;

  // Positions are meaningful only under the same authenticated download
  // digest. Use absolute offsets so filtering one row cannot reassign another.
  private importRows() {
    const positions = new Map(
      this.remote.map((m, i) => [m.metadata.thread_id, i]),
    );
    return cachedHistory(this.messages).flatMap((p) => {
      const at = positions.get(p.postId);
      return at === undefined
        ? []
        : [{ ...p, at, labelled: this.editedPrompts.has(p.postId) }];
    });
  }
  private selectedRows(selected: SideBoundary["history"]) {
    const offered = new Map(
      selected.filter((p) => !p.sourceThreadId).map((p) => [p.postId, p]),
    );
    return this.importRows().filter((p) => {
      const row = offered.get(p.postId);
      return row?.role === p.role && row.text === p.text;
    });
  }
  // The selection is tentative. Only a completed dispatch commits it.
  selectedImport(rows: SideBoundary["history"]) {
    if (!this.remote.length) return;
    const selected = this.selectedRows(rows);
    // Preparation can change between the estimate and the adapter. Verify
    // the actual projection before the first history byte is released.
    if (
      this.recoveringImport &&
      !this.recoveringImport(new Set(selected.map((p) => p.at)))
    )
      throw unavailable();
    this.nativeImport = {
      version: 1,
      rows: selected.map((p) => [p.at, p.labelled]),
      externalBytes: Buffer.byteLength(this.external ?? ""),
    };
  }
  private get pendingImport() {
    if (
      !this.nativeResume ||
      !this.thread.sessionId ||
      this.newSession ||
      this.run.reviewTarget ||
      !this.cacheDigest ||
      !this.canRead ||
      !this.remote.length
    )
      return undefined;
    return nativeImportGap(this.importRows(), this.nativeImport);
  }
  // Preview only the already filtered rows. The actual input is selected
  // again after a full scoped assembly and released under its live proof.
  private async retryImport(cursor?: Cursor) {
    if (!this.modelWindow || !cursor?.receipt || !cursor.accessId || !this.post)
      return;
    const improves = this.pendingImport;
    if (!improves) return;
    const budget = this.windowBudget(this.modelWindow, 0, true);
    if (!budget) return;
    const better = async (externalBytes: number) => {
      const maxBytes = budget - externalBytes;
      if (maxBytes <= 0) return false;
      const side = this.side;
      let selected: Awaited<ReturnType<typeof sideInjectionHistory>>;
      try {
        selected = await sideInjectionHistory(
          side?.history ?? [],
          [
            ...cachedHistory(this.messages),
            ...completedHistory(this.priorRuns),
          ],
          side?.parentAiThreadId ?? this.thread.id,
          this.thread.id,
          this.historyCache,
          {
            query: this.run.prompt,
            maxCharacters: historyLimit(maxBytes, undefined),
            maxBytes,
          },
        );
      } catch (error) {
        // A fresh frozen boundary may not fit even when a delta still does.
        if (error instanceof LocalError && error.code === "context_too_large")
          return false;
        throw error;
      }
      this.checkPrompt();
      const offered = this.selectedRows(selected.child);
      return improves(new Set(offered.map((p) => p.at)));
    };
    const expected = this.nativeImport?.externalBytes ?? 0;
    if (!(await better(expected))) return;
    const full = await this.assemble(cursor, true);
    this.checkPrompt();
    if (!full) throw unavailable();
    // Revocation, changed scope and version drift have their own reset rules.
    if (!this.thread.sessionId) return full;
    if (!full.contextCursor?.accessId || !full.contextCursor.receipt)
      throw unavailable();
    const actual = Buffer.byteLength(
      rendered(full, this.thread.channelId, this.workspace) ?? "",
    );
    if (actual !== expected && !(await better(actual))) {
      this.nativeImport = {
        version: 1,
        rows: this.nativeImport?.rows ?? [],
        externalBytes: actual,
      };
      return;
    }
    this.reset();
    this.recoveringImport = improves;
    return full;
  }
  private fits(text?: string) {
    return (
      this.budget === undefined ||
      (this.budget > 0 && Buffer.byteLength(text ?? "") <= this.budget)
    );
  }
  async fitWindow(window?: number) {
    if (!window || (this.modelWindow && this.modelWindow <= window)) return;
    this.setWindow(window);
    if (this.budget === 0) throw contextTooLarge();
    if (!this.staged) return;
    if (this.fits(this.external)) {
      const replacement = await this.retryImport(
        this.state.read(this.thread.id)?.saved?.cursor,
      );
      if (replacement) this.stage(replacement);
      return;
    }
    if (this.thread.sessionId) this.reset();
    const full = await this.assemble(
      this.state.read(this.thread.id)?.saved?.cursor,
      true,
    );
    this.check();
    if (!full) throw contextTooLarge();
    this.stage(full);
  }
  // Only the completed delivery can supply history. Separate its failed
  // successors before projecting any input. Keep their original records
  // for the user. An explicit retry has a new run ID.
  private separateAttempts(saved?: Checkpoint) {
    if (saved?.regrant) {
      // The reduced delivery owns the cursor. The earlier seal cannot
      // identify its failed successors. Quarantine them even on denial.
      const known = new Set(saved.excludedAttempts);
      const runs = this.store.harnessHistory(this.thread.id).runs;
      for (const r of runs.slice(saved.regrant.size)) {
        if (
          r.id !== this.run.id &&
          r.endedAt &&
          (r.state === "failed" || r.state === "interrupted")
        ) {
          this.excludedRuns.add(r.id);
          if (!known.has(r.id)) this.failedReturns.add(r.id);
        }
      }
      if (this.failedReturns.size) {
        this.state.discardMemory(this.thread.id);
        this.reset();
      }
      return;
    }
    const proof = saved?.historyProof;
    if (
      !proof?.through ||
      proof.restored ||
      this.thread.side ||
      proof.accessId !== saved?.cursor?.accessId ||
      !this.store.rootSynced(this.thread)
    )
      return;
    const runs = this.store
      .harnessHistory(this.thread.id)
      .runs.filter(
        (r) => r.id !== this.run.id && r.answerId !== this.run.answerId,
      );
    const excluded = new Set(saved.excludedAttempts);
    for (const r of runs) {
      if (
        excluded.has(r.id) &&
        r.endedAt &&
        (r.state === "failed" || r.state === "interrupted")
      ) {
        this.excludedAnswers.add(r.answerId);
        this.excludedRuns.add(r.id);
      }
    }
    const index = runs.findLastIndex((r) => r.state === "completed");
    if (
      runs[index]?.id !== proof.runId ||
      runs[index]?.answerId !== proof.answerId
    )
      return;
    const tail = runs.slice(index + 1);
    if (
      !tail.length ||
      !tail.every(
        (r) => r.endedAt && (r.state === "failed" || r.state === "interrupted"),
      )
    )
      return;
    for (const r of tail) {
      this.skipped.add(r.id);
      this.excludedAnswers.add(r.answerId);
      this.excludedRuns.add(r.id);
    }
    this.state.discardMemory(this.thread.id);
    this.reset();
  }

  private cleanPrefix() {
    const id = this.thread.id;
    // Reconciliation can suppress a failed partial answer that the
    // server deliberately omitted. Never remove that suppression.
    return (
      [...this.state.redacted(id)].every((post) =>
        this.excludedAnswers.has(post),
      ) &&
      [...this.state.revised(id)].every((run) => this.excludedRuns.has(run))
    );
  }

  private interruptedDelivery(
    last: Run,
    proof: HistoryProof,
    uncertain: boolean,
  ) {
    if (
      !this.newSession ||
      this.thread.sessionId ||
      !this.revisedPrefix ||
      last.id !== proof.runId ||
      last.answerId !== proof.answerId
    )
      return false;
    return (
      this.committed(last.id, proof.accessId, this.thread.parentThreadId) &&
      this.failedDeliveries(this.skipped, uncertain)
    );
  }

  private committed(id: string, accessId: string, anchor?: string | null) {
    // The original completed attempt must still have its own committed
    // journal and exact access binding, independent of the failed tail.
    return !!this.store.db
      .prepare(`SELECT 1 FROM context_log l
      JOIN run_context_access a ON a.run_id=l.run_id
      JOIN context_receipts c ON c.run_id=l.run_id
      WHERE l.run_id=? AND a.access_id=? AND c.channel_id=? AND c.anchor_id IS ?`)
      .get(id, accessId, this.thread.channelId, anchor ?? null);
  }

  private failedDeliveries(ids: ReadonlySet<string>, uncertain?: boolean) {
    // Only a recorded dispatch explains uncertainty here. A failed turn
    // may have produced output, but none of that attempt is ever replayed.
    // A preflight-only attempt must be empty. Neither can have a committed
    // context, pending tool evidence or a successful native boundary.
    const rows = this.store.db
      .prepare(`SELECT a.run_id IS NOT NULL AS sent FROM runs r
      JOIN run_delivery d ON d.run_id=r.id AND d.retired=0 AND d.rejection IS NULL
      LEFT JOIN run_context_access a ON a.run_id=r.id
      WHERE r.thread_id=? AND r.id IN (SELECT value FROM json_each(?))
      AND json_extract(r.data,'$.state') IN ('failed','interrupted')
      AND json_extract(r.data,'$.nativeBoundaryId') IS NULL
      AND json_extract(r.data,'$.fileCheckpoint') IS NULL
      AND (d.last_state IS NULL OR d.last_state<>'completed')
      AND (a.run_id IS NOT NULL OR (json_extract(r.data,'$.answer')='' AND json_extract(r.data,'$.summary')=''))
      AND NOT EXISTS(SELECT 1 FROM context_tool_runs WHERE run_id=r.id)
      AND NOT EXISTS(SELECT 1 FROM context_log WHERE run_id=r.id)`)
      .all(this.thread.id, JSON.stringify([...ids]));
    return (
      rows.length === ids.size &&
      (uncertain === undefined || rows.some((r) => r.sent === 1) === uncertain)
    );
  }

  private async verifyReturn(
    saved: Checkpoint,
    uncertain: boolean,
    target: { channelId: string; threadId?: string },
    post: ContextPost,
  ) {
    if (
      saved.excludedAttempts?.length &&
      !this.failedDeliveries(new Set(saved.excludedAttempts))
    )
      return false;
    if (!this.failedReturns.size) return !uncertain;
    // Only a detached, explained failure can bridge the gap. Check the
    // last accepted delivery independently of the sealed historical prefix.
    const last = this.attempts.at(-1);
    const tail = this.store
      .harnessHistory(this.thread.id)
      .runs.filter((r) => r.id !== this.run.id)
      .slice(-this.failedReturns.size - 1);
    const accessId = saved.cursor?.accessId;
    if (
      !this.newSession ||
      this.thread.sessionId ||
      !accessId ||
      !saved.cursor?.receipt ||
      !saved.replay ||
      saved.frozen?.length !== 0 ||
      saved.ownerOnly ||
      this.run.reviewTarget ||
      !last?.answer ||
      last.state !== "completed" ||
      tail[0]?.id !== last.id ||
      !tail.slice(1).every((r) => this.failedReturns.has(r.id)) ||
      !this.synced.has(last.answerId) ||
      this.state.revised(this.thread.id).has(last.id) ||
      this.store.parentSyncState(last.promptId) !== "synced" ||
      this.store.parentSyncState(last.answerId) !== "synced" ||
      !this.failedDeliveries(this.failedReturns, uncertain) ||
      !this.committed(last.id, accessId, target.threadId)
    )
      return false;
    const valid = await confirmHistory(
      post,
      target,
      { runId: last.id, answerId: last.answerId, accessId },
      saved.replay.length ? saved.replay : undefined,
    );
    this.check();
    return valid && this.revision === this.state.revision(this.thread.id);
  }

  // A process-local cursor may expire with the server. A rebuild always
  // drops native state. Keep only a complete, freshly admitted replay whose
  // last delivery is still bound to this attempt and its exact live sources.
  private async verifiedRebuild(
    cursor: Cursor,
    target: { channelId: string; threadId?: string },
  ) {
    const t = this.thread;
    const checkpoint = this.state.read(t.id);
    const saved = checkpoint?.saved;
    // Only an intact child blocked by the parent's filter can combine
    // its own prior deliveries with a separately verified frozen prefix.
    const independent =
      this.candidate === this.intactParent ? this.candidate : undefined;
    if (
      !this.post ||
      !this.canRead ||
      !this.store.rootSynced(t) ||
      !saved ||
      (checkpoint.uncertain && !this.skipped.size) ||
      saved.ownerOnly ||
      !cursor.receipt ||
      !cursor.accessId ||
      saved.cursor?.receipt !== cursor.receipt ||
      saved.cursor.accessId !== cursor.accessId ||
      (this.candidate && !independent) ||
      this.withheld.size ||
      !this.cleanPrefix() ||
      !saved.replay ||
      !saved.frozen ||
      (saved.historyProof
        ? !this.projection && !this.revisedPrefix && !independent
        : saved.replay.length || saved.frozen.length)
    )
      return false;
    const admitted = new Set(this.replay);
    const frozen = new Set(this.frozen);
    const runs = this.attempts;
    const last = runs.at(-1);
    if (
      this.skipped.size &&
      (!last ||
        !saved.historyProof ||
        !this.interruptedDelivery(
          last,
          saved.historyProof,
          checkpoint.uncertain,
        ))
    )
      return false;
    const parentIds = independent && [...independent.answers.keys()];
    if (parentIds) {
      const prior = new Set(saved.replay);
      if (
        saved.frozen.length ||
        frozen.size ||
        !saved.historyProof ||
        !this.synced.has(saved.historyProof.answerId) ||
        saved.historyProof.digest !== independent?.digest ||
        parentIds.some((id) => !prior.has(id) || !admitted.has(id))
      )
        return false;
    }
    if (
      last?.state !== "completed" ||
      !this.synced.has(last.answerId) ||
      !admitted.has(last.answerId) ||
      runs.some((r) => r.answer && !admitted.has(r.answerId)) ||
      saved.replay.some((id) => !admitted.has(id)) ||
      saved.frozen.some((id) => !frozen.has(id)) ||
      this.side?.history.some(
        (p) =>
          p.role === "assistant" &&
          !(p.kind === "item" ? frozen : admitted).has(p.postId),
      )
    )
      return false;
    const revised = this.revisedPrefix;
    if (revised) {
      const { prefix, latest } = revised;
      const prior = new Set(saved.replay);
      // The output of the last delivery is absent from its own inputs.
      // Require its exact synchronized echo as well as the completed binding.
      if (
        !prior.size ||
        prior.size !== saved.replay.length ||
        saved.frozen.length ||
        prior.has(last.answerId) ||
        prefix.answers.size !== prior.size ||
        saved.replay.some((id) => !prefix.answers.has(id)) ||
        latest.through !== last.answerId ||
        latest.answers.size !== prior.size + 1 ||
        admitted.size !== latest.answers.size ||
        !this.store.delivery.finished(last.id) ||
        this.store.parentSyncState(last.answerId) !== "synced" ||
        this.store.parentSyncState(last.promptId) !== "synced" ||
        !last.answer ||
        latest.answers.get(last.answerId) !== last.answer
      )
        return false;
    }
    // A frozen prefix can be sealed by a different completed delivery.
    // Neither an unrelated historical proof nor the latest cursor alone
    // can substitute for the other. Check both when the runs differ.
    const proof = saved.historyProof;
    if (proof) {
      if (
        !admitted.has(proof.answerId) ||
        !runs.some((r) => r.id === proof.runId && r.answerId === proof.answerId)
      )
        return false;
      if (proof.runId === last.id) {
        if (proof.accessId !== cursor.accessId) return false;
      } else {
        if (!(await confirmHistory(this.post, target, proof, parentIds)))
          return false;
        this.check();
      }
    }
    // This checks the owner's completed run, destination, exact access ID,
    // all original source versions and subsequent tool dependencies. The
    // new assembly also carries these dependencies into the pre-send check.
    const allowed = await confirmHistory(
      this.post,
      target,
      {
        runId: last.id,
        answerId: last.answerId,
        accessId: cursor.accessId,
      },
      revised ? saved.replay : proof?.runId === last.id ? parentIds : undefined,
    );
    this.check();
    if (!allowed || this.revision !== this.state.revision(t.id)) return false;
    if (revised) this.projection = revised.latest;
    if (independent) {
      this.projection = independent;
      this.authorized = independent;
      this.candidate = undefined;
    }
    return true;
  }

  // Losing a child delivery need not cost the frozen parent. Retry once
  // with just its original, complete projection. The same live grant and
  // final preflight as a later regrant must succeed before any text is used.
  private isolateParent(denied: string[]) {
    const parent = this.intactParent;
    const proof = this.savedHistory;
    const saved = this.state.read(this.thread.id)?.saved;
    if (
      !parent ||
      this.candidate ||
      !proof ||
      !saved?.replay ||
      !saved.cursor?.receipt ||
      saved.frozen?.length !== 0 ||
      saved.historyProof?.digest !== parent.digest ||
      saved.ownerOnly ||
      this.withheld.size ||
      this.frozen.length ||
      !this.store.delivery.finished(proof.runId) ||
      !this.synced.has(proof.answerId) ||
      !this.priorRuns.some(
        (r) =>
          r.id === proof.runId && r.answerId === proof.answerId && r.answer,
      ) ||
      denied.some(
        (id) =>
          id === proof.answerId ||
          !this.synced.has(id) ||
          parent.answers.has(id),
      )
    )
      return false;
    const prior = new Set(saved.replay);
    const admitted = new Set(this.replay);
    for (const id of parent.answers.keys())
      if (!prior.has(id) || !admitted.has(id)) return false;
    this.scrub();
    this.candidate = parent;
    return true;
  }

  private async assemble(
    cursor: Cursor | undefined,
    full: boolean,
  ): Promise<Input | undefined> {
    const target = scope(this.store, this.thread);
    if (!target || !this.post) return;
    const excluded = new Set(target.roots);
    for (const m of this.remote) {
      if (excluded.size >= 1000) break;
      excluded.add(m.metadata.thread_id);
    }
    this.inspectReplay();
    if (this.withheld.size && !this.newSession) {
      this.reset();
      full = true;
    }
    const maxCharacters = this.maxCharacters;
    this.replay = this.replayIds();
    if (this.newSession) full = true;
    const request = {
      ...(this.replay.length && { replayAnswerIds: this.replay }),
      ...(this.frozen.length && { frozenItemAnswerIds: this.frozen }),
      channelId: target.channelId,
      ...(target.threadId && { threadId: target.threadId }),
      ...(cursor && { cursor }),
      ...(full && cursor && { requireFull: true }),
      ...(maxCharacters < 120000 && { maxCharacters }),
      excludeThreadIds: [...excluded],
      ...(this.thread.side && { excludeBranchIds: target.roots }),
    };
    const value = await this.post("context.assemble", request);
    this.check();
    const result = contextCommands.assemble.output.safeParse(value);
    if (!result.success) throw unavailable();
    const {
      composition,
      cursor: next,
      unavailableAnswerIds,
    }: Snapshot = result.data;
    if (composition.mode === "delta" && !cursor) throw unavailable();
    // Recovered answers require both live preflights even when the external
    // context is empty and no ordinary history candidate matched.
    if (
      this.regrant &&
      (!next.accessId || !next.receipt || !unavailableAnswerIds)
    )
      throw unavailable();
    if (
      !unavailableAnswerIds &&
      (this.synced.size ||
        this.syncedParent.size ||
        this.frozen.length ||
        (this.replay.length && next.receipt))
    )
      throw unavailable();
    // A child-only refusal must not remove the independently proven
    // parent. Never retry a malformed receipt or suppress a wider denial.
    if (
      this.regrant &&
      next.accessId &&
      next.receipt &&
      unavailableAnswerIds?.length &&
      unavailableAnswerIds.every((id) => this.regrant?.answers.has(id))
    ) {
      this.regrant = undefined;
      this.reset();
      return this.assemble(cursor, true);
    }
    if (unavailableAnswerIds?.length) {
      if (cursor && next.receipt && this.isolateParent(unavailableAnswerIds))
        return this.assemble(undefined, true);
      // An omitted dependent answer can still be in native history or a
      // saved local summary. A delta is insufficient after removing either.
      this.scrub();
      this.replay = [];
      this.frozen = [];
      if (composition.mode === "delta") return this.assemble(undefined, true);
    }
    if (cursor?.receipt && (!next.receipt || !composition.mode))
      throw unavailable();
    if (full && cursor && (!composition.mode || composition.mode === "delta"))
      return this.assemble(undefined, true);
    if (
      this.revisedPrefix ||
      this.skipped.size ||
      composition.mode === "rebuild" ||
      (cursor && !full && composition.mode === "full")
    ) {
      if (
        (composition.mode === "rebuild" ||
          (this.revisedPrefix && composition.mode === "full")) &&
        cursor &&
        next.accessId &&
        next.receipt &&
        unavailableAnswerIds?.length === 0 &&
        (await this.verifiedRebuild(cursor, target))
      ) {
        this.state.discardMemory(this.thread.id);
        this.reset();
      } else {
        if (
          cursor &&
          next.receipt &&
          unavailableAnswerIds?.length === 0 &&
          this.isolateParent([])
        )
          return this.assemble(undefined, true);
        this.scrub();
        this.replay = [];
        this.frozen = [];
      }
    }
    if (!cursor && composition.threadIds.some((id) => excluded.has(id))) {
      // A legacy full assembly can include the very conversation being
      // restored. Do not acknowledge coverage that was never delivered.
      if (next.receipt) throw unavailable();
      return;
    }
    if (this.candidate) {
      const allowed =
        next.accessId &&
        next.receipt &&
        unavailableAnswerIds?.length === 0 &&
        this.savedHistory &&
        (await confirmHistory(this.post, target, this.savedHistory));
      this.check();
      if (allowed) {
        this.authorized = this.candidate;
      } else {
        this.candidate = undefined;
        this.authorized = undefined;
        this.regrant = undefined;
        this.state.discardMemory(this.thread.id);
        this.reset();
        return this.assemble(undefined, true);
      }
    }
    this.canRead = true;
    return snapshotInput(result.data, cursor);
  }
  private stage(input: Input) {
    const text = rendered(input, this.thread.channelId, this.workspace);
    if (!this.run.reviewTarget && !this.fits(text)) throw contextTooLarge();
    if (!this.staged && !this.run.reviewTarget) {
      // Reserve one journal row. Only a completed dispatch publishes counts.
      this.store.events.append(
        this.run,
        "notification",
        contextAssembledMethod,
        {},
        { threadId: this.thread.sessionId },
      );
    }
    if (!this.state.read(this.thread.id)) this.state.invalidate(this.thread.id);
    if (input.contextCursor?.accessId) {
      const target = scope(this.store, this.thread);
      this.destination = target && {
        channelId: target.channelId,
        threadId: target.threadId,
      };
    } else this.destination = undefined;
    this.staged = input;
    this.restricted = isSensitive(input);
    this.external = this.run.reviewTarget ? undefined : text;
  }
  async prepare(advertisedWindow?: number) {
    const t = this.thread;
    this.check();
    if (t.side && !this.store.rootSynced(t)) this.verifyItems(false);
    this.inspectReplay();
    const prior = this.state.read(t.id);
    const saved = prior?.saved;
    this.separateAttempts(saved);
    const last = this.attempts.at(-1);
    this.checkPrompt();
    if (this.initial?.contextAssembly) {
      const opening = this.opening;
      this.opening = undefined;
      if (
        !prior?.uncertain ||
        saved ||
        last ||
        t.imported ||
        t.side ||
        !opening ||
        opening.cache !== this.cache ||
        opening.id !== t.id ||
        opening.channelId !== t.channelId ||
        opening.parentThreadId !== t.parentThreadId ||
        t.sessionId ||
        this.synced.size ||
        this.withheld.size
      )
        throw unavailable();
      this.setWindow(advertisedWindow);
      if (this.budget === 0) throw contextTooLarge();
      // A cold adapter may only report its actual limit after registration.
      // Repack only if the authorized response genuinely does not fit.
      let fresh = opening.input;
      if (
        !this.fits(rendered(fresh, t.channelId, this.workspace)) &&
        this.maxCharacters < opening.limit
      ) {
        const bounded = await this.assemble(undefined, true);
        this.checkPrompt();
        if (!bounded) throw unavailable();
        fresh = bounded;
      }
      this.canRead = true;
      this.stage(fresh);
      return;
    }
    const changed = saved
      ? saved.binding !== binding(t, this.run) || saved.session !== t.sessionId
      : last &&
        ((last.settings?.model &&
          last.settings.model !== this.run.settings?.model) ||
          last.aiModelId !== this.run.aiModelId);
    const parent = t.side && this.state.read(t.side.parentAiThreadId);
    const first = !last && !prior && !t.imported && !t.side;
    const input = this.initial;
    const suppliedInput =
      input &&
      (input.context !== undefined ||
        input.contextCursor ||
        input.contextOffline);
    if (
      changed ||
      this.withheld.size ||
      prior?.uncertain ||
      (last &&
        last.state !== "completed" &&
        last.promptId === this.run.promptId)
    )
      this.reset();
    if (!prior && (suppliedInput || parent)) this.state.invalidate(t.id);
    const usage =
      !changed &&
      last?.settings?.harness === t.harness &&
      last?.settings?.model === this.run.settings?.model &&
      last?.aiModelId === this.run.aiModelId
        ? last?.contextUsage
        : undefined;
    const window = advertisedWindow || usage?.modelContextWindow || undefined;
    const retained =
      t.sessionId && t.harness !== "work-system"
        ? (usage?.last.totalTokens ?? 0)
        : 0;
    this.setWindow(window, retained);
    if (retained && saved && this.budget !== undefined && this.budget < 4096) {
      this.reset();
      this.setWindow(window);
    }
    if (this.budget === 0) throw contextTooLarge();
    const tooLarge = !this.fits(input?.context);
    const localOnly =
      !t.parentThreadId &&
      !t.side &&
      !t.imported &&
      !this.store.rootSynced(t) &&
      !this.synced.size &&
      !this.withheld.size &&
      !this.pluginText(null) &&
      !this.run.pluginMessageRequestId &&
      !this.store.retries.input(this.run).withMcp;
    const offlineContinuation =
      !!saved?.ownerOnly &&
      localOnly &&
      !saved.cursor &&
      !saved.sensitive &&
      !suppliedInput;
    // The device builds offline context itself. An old online composer may
    // have dropped the receipt even when its text contains private sources.
    const onlineInput = !!(
      suppliedInput &&
      !input?.contextOffline &&
      (this.post || isSensitive(input) || input.contextCursor?.receipt)
    );
    if (
      first &&
      !tooLarge &&
      suppliedInput &&
      !onlineInput &&
      !isSensitive(input)
    ) {
      this.ownerOnly =
        !!input.contextOffline &&
        localOnly &&
        !input.context &&
        !input.contextCursor;
      this.stage(input);
      return;
    }
    if (
      suppliedInput &&
      !onlineInput &&
      !input.contextOffline &&
      !tooLarge &&
      !saved?.cursor?.receipt &&
      !saved?.sensitive &&
      !this.synced.size &&
      !this.withheld.size &&
      !isSensitive(input) &&
      !prior?.uncertain &&
      !changed &&
      !t.side &&
      !t.imported
    ) {
      this.stage({
        ...input,
        contextCursor: input.contextCursor ?? saved?.cursor,
      });
      return;
    }
    const guarded = !!(
      onlineInput ||
      tooLarge ||
      saved?.cursor?.receipt ||
      this.synced.size ||
      this.syncedParent.size ||
      t.side?.external ||
      (t.side && this.store.rootSynced(t)) ||
      saved?.sensitive ||
      parent ||
      prior?.uncertain ||
      input?.contextCursor?.receipt
    );
    if (
      !prior &&
      !this.synced.size &&
      !parent &&
      !t.imported &&
      !suppliedInput &&
      !t.side &&
      !t.parentThreadId &&
      !this.run.pluginMessageRequestId
    )
      return;
    if (tooLarge && !this.post) throw contextTooLarge();
    try {
      if (this.cache && guarded) await this.cache.authenticated();
      this.check();
      await this.readRemote();
      this.check();
      if (
        saved?.imported !== this.cacheDigest &&
        (saved?.imported || (saved && this.remote.length))
      )
        this.reset();
      if (t.side && !parent && !prior && !t.imported && !this.post) return;
      if (parent && !this.store.rootSynced(t)) await this.checkParent();
      this.check();
      const full =
        !t.sessionId || t.harness === "work-system" || !saved?.cursor;
      if (!full && saved && saved.imported === this.cacheDigest)
        this.nativeImport = saved.nativeImport;
      // Redacted answers stay invisible until the usual live replay and
      // original delivery checks both succeed. Preview only after that.
      const deferred = !full && !!this.candidate;
      const replacement =
        !full && !deferred ? await this.retryImport(saved?.cursor) : undefined;
      let next = replacement ?? (await this.assemble(saved?.cursor, full));
      if (deferred && this.authorized && next)
        next = (await this.retryImport(saved?.cursor)) ?? next;
      this.checkPrompt();
      if (next) {
        if (prior && !saved?.cursor) this.scrub();
        this.stage(next);
      } else if (offlineContinuation && !this.post) this.continueOffline();
      else if (guarded) throw unavailable();
    } catch (error) {
      this.check();
      if (
        error instanceof LocalError &&
        ["context_too_large", "prompt_unavailable"].includes(error.code)
      )
        throw error;
      if (
        denied(error) ||
        (error instanceof LocalError && error.code === "context_unavailable")
      ) {
        this.scrub();
        throw verificationFailure(error);
      }
      if (
        offlineContinuation &&
        (error instanceof TypeError ||
          (error instanceof LocalError &&
            (error.status === 0 || error.status >= 500)))
      ) {
        this.continueOffline();
        return;
      }
      // Only a legacy, non-sensitive native session can proceed during a
      // transient outage. Its last delivered cursor remains unchanged.
      if (
        guarded ||
        (prior && !t.sessionId) ||
        (t.imported && !this.canRead) ||
        error instanceof z.ZodError
      )
        throw unavailable();
    }
  }
  private continueOffline() {
    this.reset();
    this.ownerOnly = true;
    this.state.discardMemory(this.thread.id);
    for (const r of this.priorRuns) this.withheld.add(r.answerId);
    this.stage({ contextOffline: true });
  }
  private async checkParent() {
    const side = this.thread.side;
    if (!side || !this.store.hasThread(side.parentAiThreadId)) return;
    const parent = this.store.thread(side.parentAiThreadId);
    const saved =
      this.state.active.get(parent.id) ?? this.state.read(parent.id)?.saved;
    if (
      !saved?.cursor?.receipt ||
      !(await validateCheckpoint(this.store, parent, this.post, true))
    ) {
      this.check();
      this.scrub();
    }
  }
  async recover() {
    this.check();
    this.state.active.delete(this.thread.id);
    this.reset();
    this.setWindow(this.modelWindow);
    if (this.budget === 0) throw contextTooLarge();
    if (!this.staged && !this.state.read(this.thread.id)) {
      this.checkReview();
      return;
    }
    try {
      await this.readRemote();
      this.check();
      const full = await this.assemble(
        this.state.read(this.thread.id)?.saved?.cursor,
        true,
      );
      this.check();
      if (!full) throw unavailable();
      this.stage(full);
      this.checkReview();
    } catch (error) {
      this.check();
      if (denied(error)) this.scrub();
      if (
        error instanceof LocalError &&
        ["context_too_large", "plan_changed"].includes(error.code)
      )
        throw error;
      throw verificationFailure(error);
    }
  }
  markCompacted() {
    this.compacted = true;
  }
  private checkpoint(): Checkpoint {
    const excluded = new Set(
      this.state.read(this.thread.id)?.saved?.excludedAttempts,
    );
    for (const id of this.excludedRuns) excluded.add(id);
    return {
      ...(excluded.size && { excludedAttempts: [...excluded] }),
      cursor: this.staged?.contextCursor,
      sensitive: this.restricted,
      ownerOnly: this.ownerOnly,
      session: this.thread.sessionId,
      binding: binding(this.thread, this.run),
      boundary: this.run.nativeBoundaryId,
      imported: this.cacheDigest,
      ...(this.revisedHistory &&
        this.replay.length &&
        this.staged?.contextCursor?.accessId && {
          revisedHistory: true as const,
        }),
      replay: this.replay,
      frozen: this.frozen,
      maxCharacters: this.maxCharacters,
    };
  }
  // A successful assembly can precede CLI setup, an approval, or a tool
  // wait. Recheck its exact signed scope at the releasing adapter boundary.
  async beforeSend(rebuild = false) {
    this.check();
    this.checkReview();
    const cursor = this.staged?.contextCursor;
    if (this.revision !== this.state.revision(this.thread.id)) {
      this.reset();
      throw unavailable();
    }
    if (!cursor?.accessId) {
      if (this.restricted && !this.staged?.contextOffline) throw unavailable();
      return;
    }
    if (!this.post || !cursor.receipt || !this.destination) throw unavailable();
    let allowed = false;
    try {
      allowed = await currentProof(this.post, this.destination, cursor);
      // The prepared receipt binds the answer versions and their sources.
      // Owner prompts in the excluded AI thread need a separate live read.
      if (
        allowed &&
        (this.regrant ||
          this.revisionNotice ||
          this.revisedPrefix ||
          this.recoveringImport)
      ) {
        if (!this.cache || !this.cacheDigest) throw unavailable();
        const t = this.thread;
        const fresh = await remoteConversation(this.cache, t.id, t.channelId);
        if (this.recoveringImport && t.side) {
          // Recheck only the issued parent slice. Later parent rows can
          // neither widen it nor substitute for a withdrawn reference.
          const frozen = this.side;
          const live = orderedSide(fresh.side, fresh.sidePairs);
          if (
            !frozen ||
            !live ||
            frozen.runId !== live.runId ||
            JSON.stringify(frozen.external) !== JSON.stringify(live.external)
          )
            throw unavailable();
          const match = reconcileHistory(frozen.history, live.history);
          if (
            !match.intact ||
            match.history.some(
              (row, i) => row.createdAt !== frozen.history[i]?.createdAt,
            )
          )
            throw unavailable();
        }
        const latest = this.revisedPrefix?.latest;
        // A link can change without moving either row. Recheck it with
        // the same owner read before releasing a selected correction.
        const links = (pairs: RemoteReplay["pairs"]) =>
          new Map(pairs.map((p) => [p.promptId, p.answerId]));
        const prior = links(this.pairs);
        const live = links(fresh.pairs);
        if (
          (this.regrant && !(await this.regrant.recheck(fresh))) ||
          (t.side
            ? fresh.side?.parentAiThreadId !== t.side.parentAiThreadId ||
              fresh.root.parentThreadId !== t.parentThreadId ||
              digest(downloaded(this.store, t, fresh.messages)) !==
                digest(this.remote)
            : !matchesDownload(this.store, t, fresh, this.cacheDigest)) ||
          [...this.editedPrompts].some(
            ([id, key]) =>
              fresh.editedPrompts.get(id) !== key ||
              prior.get(id) !== live.get(id),
          ) ||
          (latest &&
            historyProjection(
              t,
              this.cache,
              undefined,
              fresh.messages,
              latest.through,
            )?.digest !== latest.digest)
        )
          throw unavailable();
      }
      this.check();
    } catch (error) {
      this.check();
      if (denied(error)) this.scrub();
      throw verificationFailure(error);
    }
    if (!allowed) {
      this.scrub();
      this.checkReview();
      if (!rebuild || this.sent) throw unavailable();
      await this.recover();
      return true;
    }
    this.check();
    if (this.revision !== this.state.revision(this.thread.id))
      throw unavailable();
  }
  dispatch() {
    this.check();
    if (this.revision !== this.state.revision(this.thread.id))
      throw unavailable();
    this.checkReview();
    if (!this.dispatched) {
      this.store.plans.dispatched(this.run);
      this.dispatched = true;
    }
    if (!this.staged || (this.sent && this.state.active.has(this.thread.id)))
      return;
    this.store.transaction(() => {
      this.state.invalidate(this.thread.id);
      this.store.delivery.contextAccess(
        this.run.id,
        this.staged?.contextCursor?.accessId,
      );
    });
    this.state.active.set(this.thread.id, this.checkpoint());
    this.sent = true;
  }
  finish(completed: boolean) {
    const run = this.run;
    const t = this.thread;
    const stage = this.staged;
    if (!this.dispatched && !completed) this.store.plans.cancelUndelivered(run);
    this.state.active.delete(t.id);
    if (!completed || !this.sent || !stage || run.reviewTarget) {
      if (
        !stage &&
        !this.state.read(t.id) &&
        (this.initial?.context || this.initial?.contextCursor)
      )
        this.state.invalidate(t.id);
      if (stage && this.sent) this.state.invalidate(t.id);
      // History injection can finish before the current turn is sent.
      // Detach that native session even when dispatch was never reached.
      if (
        !completed &&
        stage &&
        (this.sent || this.newSession || !this.nativeResume)
      ) {
        this.state.discardMemory(t.id);
        if (t.sessionId && this.store.hasThread(t.id)) {
          t.sessionId = null;
          this.store.saveThread(t, false);
        }
      }
      return;
    }
    const text = this.external ?? "";
    this.store.retries.setContext(run, text, stage.contextOffline);
    const composition = stage.contextComposition ?? {
      characters: 0,
      coveredUntil: null,
      eventCount: 0,
      threadIds: [],
      omitted: [],
    };
    const detail = { ...composition, characters: Array.from(text).length };
    if (stage.contextComposition)
      this.store.retries.journal.record(run, this.destination, detail);
    this.store.db
      .prepare("INSERT OR REPLACE INTO context_log VALUES(?,?)")
      .run(run.id, JSON.stringify(detail));
    this.store.events.append(
      run,
      "notification",
      contextAssembledMethod,
      {
        characters: detail.characters,
        coveredAt: detail.coveredUntil,
        eventCount: detail.eventCount,
      },
      { threadId: t.sessionId },
    );
    this.state.commit(t.id, {
      ...this.checkpoint(),
      historyProof: this.historyProof(),
      nativeImport: this.nativeImport,
      // Once the cursor advances we can no longer verify a failed return
      // against its reduced delivery. Never carry an unverified gap forward.
      regrant:
        this.failedReturns.size && !this.verifiedReturn
          ? undefined
          : (this.state.read(t.id)?.saved?.regrant ??
            (!this.replay.length &&
            !this.frozen.length &&
            stage.contextCursor?.receipt
              ? this.loss
              : undefined)),
    });
    if (
      this.compacted ||
      this.withheld.size ||
      stage.contextOffline ||
      !stage.contextCursor
    )
      this.state.invalidate(t.id);
    else if (
      this.locationKey &&
      t.sessionId &&
      run.nativeBoundaryId &&
      stage.contextCursor.receipt
    )
      this.locations?.set(
        t.id,
        this.locationStamp(
          t.sessionId,
          run.nativeBoundaryId,
          stage.contextCursor.receipt,
        ),
      );
  }
}

// A read or manual compaction is not a delivery. Never advance coverage here.
export async function validateCheckpoint(
  store: PrivateStore,
  t: PrivateThread,
  post?: ContextPost,
  branch = false,
) {
  const state = store.retries.checkpoints.read(t.id);
  const { synced, unverified, discarded } = store.delivery.replayStatus(t.id);
  if (discarded.size && !branch) return false;
  if (unverified.size && !branch)
    throw new LocalError(
      "sync_pending",
      "Wait for the preceding tool results to sync before reusing this session.",
      409,
    );
  if (!state && !synced.size) return true;
  const active = store.retries.checkpoints.active.get(t.id);
  const {
    cursor,
    replay: previous,
    frozen,
    maxCharacters,
  } = active ?? state?.saved ?? {};
  const replay = [...new Set([...(previous ?? []), ...synced])];
  if (
    replay.length > 4096 ||
    !post ||
    (state && (!cursor?.receipt || (!branch && !active && state.uncertain)))
  )
    return false;
  const target = scope(store, t);
  if (!target) return false;
  const result = contextCommands.assemble.output.safeParse(
    await post("context.assemble", {
      channelId: t.channelId,
      threadId: target.threadId,
      cursor,
      excludeThreadIds: target.roots,
      ...(replay?.length && { replayAnswerIds: replay }),
      ...(frozen?.length && { frozenItemAnswerIds: frozen }),
      maxCharacters,
      ...(t.side && { excludeBranchIds: target.roots }),
    }),
  );
  if (
    !result.success ||
    result.data.composition.mode !== (cursor ? "delta" : "full") ||
    !result.data.cursor.receipt ||
    ((replay.length || frozen?.length) &&
      result.data.unavailableAnswerIds?.length !== 0)
  )
    return false;
  if (
    state?.saved?.historyProof?.restored &&
    !(await confirmHistory(post, target, state.saved.historyProof))
  )
    return false;
  if (branch) return true;
  // This proof covers the just-validated union, including any answers
  // synchronized since the last checkpoint. It never advances the cursor.
  const prepared = result.data.cursor;
  if (!prepared.accessId) return !result.data.composition.sensitive;
  return () =>
    currentProof(
      post,
      { channelId: target.channelId, threadId: target.threadId },
      prepared,
    );
}
