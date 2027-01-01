import type { SpeechEngine } from "./speech-engine.ts";
import type {
  RecordingConfirmation,
  RecordingRetention,
  RecordingSelection,
  TranscriptionOptions,
} from "./transcription-client.ts";
import { nativeRecorder } from "./transcription-media.ts";
import {
  composeTranscript,
  organizerBatchStart,
  type SourceTurn,
} from "./transcription-organizer.ts";
import { recognizeMeeting } from "./transcription-processing.ts";
import {
  deleteAfterOrganizing,
  forgetMeeting,
  hasDeviceVault,
  type LocalMeeting,
  needsConsent,
  newRecordingModel,
  recordingArchive,
  recordingModel,
  savedMeetings,
  saveMeeting,
  setRecordingPreference,
} from "./transcription-vault.ts";
import {
  transcriptionCommands as commands,
  type TranscriptionModel,
  type TranscriptionResult,
  type TranscriptionStatus,
  transcriptionResult,
} from "./transcriptions.ts";

export function failureStatus(e: unknown) {
  return typeof e === "object" &&
    e !== null &&
    "status" in e &&
    typeof e.status === "number"
    ? e.status
    : 0;
}
export function networkFailure(e: unknown) {
  const status = failureStatus(e);
  return !status || status === 408 || status === 429 || status >= 500;
}
function errorCode(e: unknown) {
  return typeof e === "object" && e && "code" in e && typeof e.code === "string"
    ? e.code
    : "";
}
// The Mac adapter preserves the command code but not the HTTP status.
export const accessLost = (e: unknown) =>
  [401, 403, 404, 410].includes(failureStatus(e)) ||
  ["forbidden", "unauthorized", "unauthenticated", "not_found"].includes(
    errorCode(e),
  );
export function identity(options: TranscriptionOptions) {
  const { workspaceId, memberId } = options;
  return { workspaceId, memberId };
}
export function canUsePersonal(options: TranscriptionOptions) {
  return (
    options.platform === "mac" && !!nativeRecorder() && !!options.personalModel
  );
}
export function storageScope(options: TranscriptionOptions) {
  return JSON.stringify([
    options.workspaceId,
    options.memberId,
    // Native hosts already derive the registration from the verified login.
    // Their ephemeral loopback origin is a transport, not a storage key.
    hasDeviceVault() &&
    (options.platform === "ipad" || options.platform === "mac")
      ? options.platform
      : (options.registrationId ?? ""),
  ]);
}

type BoundMeeting = LocalMeeting & { model: Readonly<TranscriptionModel> };
type ConfirmModel = (notice: RecordingConfirmation) => Promise<boolean>;
type Receipt = (row: LocalMeeting, error?: Error) => void;
const localOnly = "Retry on the device that made this recording.";
// Limit device resources independently of the lifetime of encrypted audio.
const decoderLifetime = 5 * 60_000;
const checkpointLifetime = 24 * 60 * 60_000;
class NoSpeech extends Error {}
type AcceptedBatch = {
  firstDigest: string;
  digest: string;
  text: string;
};
type PersonalPrefix = {
  adapter: NonNullable<TranscriptionOptions["personalModel"]>;
  command: TranscriptionOptions["command"];
  registrationId?: string;
  batches: AcceptedBatch[];
};
type OwnerWatch = { timer?: ReturnType<typeof setTimeout> };
type Checkpoint = {
  until: number;
  binding: string;
  turns: SourceTurn[];
  result?: TranscriptionResult;
  deleteOnSuccess?: boolean;
  prefix?: PersonalPrefix;
  expiry: ReturnType<typeof setTimeout>;
  ownerWatch?: OwnerWatch;
};
// Cover the five-minute device watchdog and its next one-minute sweep.
// A contender never keeps the owner's progress timestamp alive.
const ownerCheckDelays = [2, 5, 15, 30, 60, 120, 150];
function checkpointBinding(row: LocalMeeting) {
  return JSON.stringify([
    row.scope,
    row.channelId,
    row.privateRootId ?? row.id,
    row.isPrivate,
    row.model ?? row.queuedModel,
    row.stopPermit,
    row.expires,
    row.durationMs,
    row.source,
    row.language,
    row.recordedAt,
    row.incomplete,
    // Preserve the original binding for all existing recordings.
    ...(row.systemAudio ? [true, !!row.microphoneOff] : []),
  ]);
}
async function promptDigest(prompt: string) {
  const bytes = new TextEncoder().encode(prompt);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}
type JobKey = ReturnType<typeof identity> & { rootId: string };

// A receipt commits independently of recognition. Retrying always uses the
// original root ID, even when a successful response was lost in transit.
export class DevicePublisher {
  private networkRetry?: ReturnType<typeof setTimeout>;
  private recovering = false;
  private disposed = false;
  // Never put recognized text, model replies or prompts in recording metadata.
  // The sealed recording can regenerate speech after a process restart.
  private waiting = new Map<string, Checkpoint>();
  // Carry the recording Mac's track choice across the Stop / Organize gap.
  // Cold recovery instead reads the tracks actually present in the vault.
  private systemRecordings = new Map<string, boolean>();
  private enqueue<T>(task: () => Promise<T>) {
    const done = this.processing.then(task);
    this.processing = done.then(
      () => {},
      () => {},
    );
    return done;
  }
  private inFlight = new Map<string, Promise<void>>();
  // Retain at most one live decoder for an immediate offline choice. The
  // recorder has already closed. No inference runs until explicit Organize.
  private decoder?: {
    id: string;
    engine: SpeechEngine;
    until: number;
    expiry: ReturnType<typeof setTimeout>;
  };
  releaseDecoder() {
    if (!this.decoder) return;
    clearTimeout(this.decoder.expiry);
    this.decoder.engine.dispose();
    this.decoder = undefined;
  }
  holdDecoder(row: LocalMeeting, engine: SpeechEngine) {
    this.releaseDecoder();
    if (this.disposed) return engine.dispose();
    this.decoder = {
      id: row.id,
      engine,
      until: Date.now() + decoderLifetime,
      expiry: setTimeout(() => this.releaseDecoder(), decoderLifetime),
    };
  }
  private processing = Promise.resolve();
  private writes = Promise.resolve();
  private abort = new AbortController();
  private readonly scope: string;
  private retentionListeners = new Set<() => void>();
  private readonly options: TranscriptionOptions;
  private readonly receipt: Receipt;
  private readonly changed: (row: LocalMeeting) => void;
  private readonly interrupted?: (row: LocalMeeting) => void;
  constructor(
    options: TranscriptionOptions,
    receipt: Receipt,
    changed: (row: LocalMeeting) => void,
    interrupted?: (row: LocalMeeting) => void,
  ) {
    this.options = options;
    this.scope = storageScope(options);
    this.receipt = receipt;
    this.changed = changed;
    this.interrupted = interrupted;
    if (!hasDeviceVault() && typeof indexedDB === "undefined") return;
    globalThis.addEventListener?.("online", this.recover);
    globalThis.addEventListener?.("pageshow", this.wake);
    globalThis.document?.addEventListener("visibilitychange", this.wake);
    queueMicrotask(this.recover);
  }
  dispose() {
    this.disposed = true;
    this.releaseDecoder();
    this.abort.abort();
    this.systemRecordings.clear();
    for (const id of this.waiting.keys()) this.forgetCheckpoint(id);
    clearTimeout(this.networkRetry);
    this.retentionListeners.clear();
    globalThis.removeEventListener?.("online", this.recover);
    globalThis.removeEventListener?.("pageshow", this.wake);
    globalThis.document?.removeEventListener("visibilitychange", this.wake);
  }
  private later() {
    if (this.disposed || this.networkRetry) return;
    this.networkRetry = setTimeout(() => {
      this.networkRetry = undefined;
      this.recover();
    }, 15_000);
  }
  // A suspended tab may resume with a delayed timer and no online event.
  private wake = () => {
    if (this.networkRetry && globalThis.document?.visibilityState !== "hidden")
      this.recover();
  };
  private recover = () => {
    if (this.disposed) return;
    if (this.recovering) return this.later();
    this.recovering = true;
    void this.restore()
      .catch(() => this.later())
      .finally(() => {
        this.recovering = false;
      });
  };
  private async storedJobs() {
    const rows = await savedMeetings(this.currentScope());
    this.currentScope();
    const ids = new Set(rows.map(({ id }) => id));
    if (
      this.decoder &&
      (this.decoder.until <= Date.now() || !ids.has(this.decoder.id))
    )
      this.releaseDecoder();
    for (const id of this.systemRecordings.keys())
      if (!ids.has(id)) this.systemRecordings.delete(id);
    for (const row of rows) {
      const microphoneOff = this.systemRecordings.get(row.id);
      if (microphoneOff !== undefined) {
        row.systemAudio = true;
        if (microphoneOff) row.microphoneOff = true;
      }
    }
    for (const [id, saved] of this.waiting)
      if (saved.until <= Date.now() || !ids.has(id)) this.forgetCheckpoint(id);
    return rows;
  }
  private async restore() {
    const rows = await this.storedJobs();
    for (const row of rows) {
      if (this.disposed) return;
      if (row.source === "mac" && this.options.platform !== "mac") continue;
      if (row.state === "discarding") {
        this.release(row.id);
        await forgetMeeting(row.id, row.scope);
        if (row.source === "mac" && !row.privateRootId)
          await this.options
            .command(commands.sync, {
              ...identity(this.options),
              rootId: row.id,
              action: "discarded",
            })
            .catch(() => {});
        continue;
      }
      if (
        needsConsent(row) ||
        (row.state === "recording" && row.durationMs > 0 && hasDeviceVault())
      ) {
        this.interrupted?.(row);
        continue;
      }
      if (row.state === "processing" || row.state === "pending")
        void this.publish(row).catch(() => this.later());
    }
  }
  private async find(rootId: string) {
    if (
      this.disposed ||
      (!hasDeviceVault() && typeof indexedDB === "undefined")
    )
      return;
    const row = (await this.storedJobs()).find(
      (candidate) => (candidate.privateRootId ?? candidate.id) === rootId,
    );
    if (
      this.disposed ||
      !row ||
      row.state === "recording" ||
      row.state === "discarding" ||
      row.state === "archived" ||
      (row.source === "mac" && this.options.platform !== "mac")
    )
      return;
    return row;
  }
  private currentScope() {
    if (this.disposed || this.scope !== storageScope(this.options))
      throw new Error("Reopen this workspace.");
    return this.scope;
  }
  subscribeRetention(listener: () => void) {
    this.currentScope();
    this.retentionListeners.add(listener);
    return () => {
      this.retentionListeners.delete(listener);
    };
  }
  private retentionChanged() {
    if (!this.disposed)
      for (const listener of this.retentionListeners) listener();
  }
  async getRecordingRetention(): Promise<RecordingRetention> {
    const scope = this.currentScope();
    const { enabled, rows } = await recordingArchive(scope);
    this.currentScope();
    return {
      deleteAfterOrganizing: enabled,
      originals: rows.reverse().map((row) => ({
        rootId: row.privateRootId ?? row.id,
        channelId: row.channelId,
        ...(row.recordedAt && { recordedAt: row.recordedAt }),
        source: row.privateRootId ? "call" : row.source,
        durationMs: row.durationMs,
        isPrivate: !!row.privateRootId || row.isPrivate,
        incomplete: row.incomplete,
      })),
    };
  }
  async setDeleteAfterOrganizing(enabled: boolean) {
    await this.serialize("retention", async () => {
      await setRecordingPreference(this.currentScope(), enabled);
      this.currentScope();
      if (!enabled) {
        for (const checkpoint of this.waiting.values())
          if (checkpoint.deleteOnSuccess) checkpoint.deleteOnSuccess = false;
      }
      this.retentionChanged();
    });
  }
  async deleteOriginal(rootId: string) {
    await this.serialize(rootId, async () => {
      const rows = await savedMeetings(this.currentScope(), true);
      const row = rows.find(
        (item) => (item.privateRootId ?? item.id) === rootId,
      );
      if (row?.state !== "archived")
        throw new Error(
          "This original recording is not available on this device.",
        );
      await forgetMeeting(row.id, this.currentScope(), true);
      this.retentionChanged();
    });
  }
  // Only serialize local writes. Server receipts and model calls can be slow.
  private serialize<T>(rootId: string, save: () => Promise<T>) {
    const task = this.writes.then(() =>
      globalThis.navigator?.locks
        ? navigator.locks.request(`transcription:${rootId}`, save)
        : save(),
    );
    this.writes = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  private edit<T>(rootId: string, update: (row: LocalMeeting) => Promise<T>) {
    return this.serialize(rootId, async () => {
      const row = await this.find(rootId);
      if (row?.modelSelectionVersion !== 1) throw new Error(localOnly);
      return update(row);
    });
  }
  // A pre-upgrade Stop may have failed only because no model was chosen.
  // Only the matching server receipt can establish that it is still unbound.
  private async renewSelection(row: LocalMeeting) {
    if (
      row.modelSelectionVersion !== 1 ||
      row.model ||
      row.queuedModel ||
      row.state !== "failed" ||
      (row.source === "mac" && !row.privateRootId && !row.stopPermit)
    )
      return;
    const receipt = await this.readReceipt(row).catch(
      async (error: unknown) => {
        if (!this.disposed && accessLost(error)) await this.archive(row);
      },
    );
    if (!receipt || this.disposed) return;
    if (receipt.status === "ready") {
      await this.archive(row);
      return;
    }
    if (receipt.status !== "selecting") return;
    return this.serialize(receipt.rootId, async () => {
      const current = await this.find(receipt.rootId);
      if (
        !current ||
        current.id !== row.id ||
        current.state !== "failed" ||
        current.modelSelectionVersion !== 1 ||
        current.model ||
        current.queuedModel ||
        checkpointBinding(current) !== checkpointBinding(row)
      )
        return;
      current.state = "processing";
      await saveMeeting(current);
      if (!this.disposed) return current;
    });
  }
  async getSelection(rootId: string): Promise<RecordingSelection | undefined> {
    let row = await this.find(rootId);
    if (row?.state === "failed") row = await this.renewSelection(row);
    if (row?.modelSelectionVersion !== 1 || row.model || row.queuedModel)
      return;
    return {
      rootId,
      channelId: row.channelId,
      isPrivate: row.isPrivate || !!row.privateRootId,
      ...(row.incomplete && { incomplete: true }),
    };
  }
  async organize(
    rootId: string,
    choice: TranscriptionModel,
    expectedPrivate?: boolean,
  ) {
    const requested = { ...choice };
    const original = await this.find(rootId);
    if (
      original?.state === "failed" &&
      !original.model &&
      !original.queuedModel &&
      !(await this.renewSelection(original))
    )
      throw new Error(localOnly);
    const queued = await this.edit(rootId, async (row) => {
      const isPrivate = row.isPrivate || !!row.privateRootId;
      const model = newRecordingModel(requested, isPrivate);
      if (expectedPrivate !== undefined && expectedPrivate !== isPrivate)
        throw new Error(
          "The recording audience changed. Check the recording and choose a model again.",
        );
      if (model.scope === "personal" && !canUsePersonal(this.options))
        throw new Error("Choose a personal model on the recording Mac.");
      const previous = row.model ?? row.queuedModel;
      if (previous) {
        if (JSON.stringify(previous) === JSON.stringify(model)) return;
        throw new Error("This recording already has a model.");
      }
      if (row.state === "failed") throw new Error(localOnly);
      await saveMeeting({ ...row, queuedModel: model });
      return row;
    });
    if (!queued || this.disposed) return;
    if (queued.state === "processing") this.changed(queued);
    // A Stop receipt may still be in flight. Its only job is to establish
    // the ordinary post. Re-read the queue after it settles, even on failure.
    const submit = async () => {
      await this.inFlight.get(queued.id)?.catch(() => {});
      const current = await this.find(rootId);
      if (current?.queuedModel && current.state !== "failed")
        await this.publish(current);
    };
    void submit().catch(() => this.later());
  }
  async retry(id: string, confirmModel?: ConfirmModel) {
    const row = await this.find(id);
    if (!row) throw new Error(localOnly);
    if (!row.model && row.state === "failed") {
      if (!(await this.renewSelection(row))) throw new Error(localOnly);
      this.changed(row);
      return;
    }
    return this.publish(row, true, undefined, confirmModel);
  }
  async publish(
    row: LocalMeeting,
    manual = false,
    prepared?: SpeechEngine,
    confirmModel?: ConfirmModel,
  ) {
    if (this.disposed) return;
    if (
      row.scope !== this.currentScope() ||
      (row.source === "mac" && this.options.platform !== "mac") ||
      row.state === "archived" ||
      row.state === "recording" ||
      row.state === "discarding"
    )
      throw new Error(localOnly);
    const model =
      row.model &&
      recordingModel(row.model, row.isPrivate || !!row.privateRootId);
    if (!model && row.modelSelectionVersion !== 1) throw new Error(localOnly);
    const cached = this.cached(row.id);
    if (cached && cached.binding !== checkpointBinding(row)) {
      cached.prefix = undefined;
      throw new Error("The saved recording changed. Reopen this workspace.");
    }
    if (this.inFlight.has(row.id)) return this.inFlight.get(row.id);
    if (cached?.ownerWatch && !manual) return;
    if (row.systemAudio) this.systemRecordings.set(row.id, !!row.microphoneOff);
    const task = this.find(row.privateRootId ?? row.id)
      .then(async (stored) => {
        if (
          !stored ||
          stored.id !== row.id ||
          stored.expires !== row.expires ||
          stored.channelId !== row.channelId ||
          stored.isPrivate !== row.isPrivate
        )
          return;
        if (
          model &&
          (!stored.model ||
            checkpointBinding(stored) !== checkpointBinding(row))
        )
          throw new Error(localOnly);
        if (!model && stored.model) return;
        return model
          ? this.open({ ...stored, model }, manual, prepared, confirmModel)
          : this.postSelection(stored, manual, prepared);
      })
      .finally(() => this.inFlight.delete(row.id));
    this.inFlight.set(row.id, task);
    return task;
  }
  private cached(id: string) {
    const checkpoint = this.waiting.get(id);
    if (checkpoint && checkpoint.until <= Date.now()) {
      this.forgetCheckpoint(id);
      return;
    }
    return checkpoint;
  }
  private async recognize(
    row: LocalMeeting,
    signal: AbortSignal,
    prepared?: SpeechEngine,
  ) {
    signal.throwIfAborted();
    const cached = this.cached(row.id);
    if (cached) return cached;
    if (this.decoder && this.decoder.until <= Date.now()) this.releaseDecoder();
    if (!prepared && this.decoder?.id === row.id) {
      clearTimeout(this.decoder.expiry);
      prepared = this.decoder.engine;
      this.decoder = undefined;
    }
    const turns = await recognizeMeeting(row, signal, prepared);
    signal.throwIfAborted();
    if (!turns.length) throw new NoSpeech();
    const checkpoint: Checkpoint = {
      until: Date.now() + checkpointLifetime,
      binding: checkpointBinding(row),
      turns,
      expiry: setTimeout(
        () => this.forgetCheckpoint(row.id),
        checkpointLifetime,
      ),
    };
    this.waiting.set(row.id, checkpoint);
    return checkpoint;
  }
  private async offline(row: LocalMeeting, prepared?: SpeechEngine) {
    if (this.disposed || this.waiting.has(row.id)) return;
    // Offline recognition never needs a transport. Keep the local pending
    // receipt visible and recheck access before sending any resulting words.
    await this.enqueue(async () => {
      try {
        await this.recognize(row, this.abort.signal, prepared);
      } catch {
        // An unavailable model or a backgrounded worker can be retried on return.
      }
    });
  }
  private forgetCheckpoint(id: string) {
    const checkpoint = this.waiting.get(id);
    if (!checkpoint) return;
    clearTimeout(checkpoint.expiry);
    clearTimeout(checkpoint.ownerWatch?.timer);
    checkpoint.prefix = undefined;
    checkpoint.result = undefined;
    this.waiting.delete(id);
  }
  private release(id: string) {
    if (this.decoder?.id === id) this.releaseDecoder();
    this.systemRecordings.delete(id);
    this.forgetCheckpoint(id);
  }
  // Terminal writes share the selection lock. Read the authoritative metadata
  // again so a delayed acknowledgement cannot recreate a discarded original.
  async archive(row: LocalMeeting, completed = false) {
    if (row.scope !== this.currentScope()) throw new Error(localOnly);
    const rootId = row.privateRootId ?? row.id;
    await this.serialize(rootId, async () => {
      const saved = (await this.storedJobs()).find(
        (candidate) => candidate.id === row.id,
      );
      const checkpoint = this.cached(row.id);
      this.release(row.id);
      if (
        !saved ||
        saved.state === "discarding" ||
        (saved.privateRootId ?? saved.id) !== rootId ||
        saved.channelId !== row.channelId ||
        saved.expires !== row.expires
      )
        return;
      this.currentScope();
      await saveMeeting({ ...saved, state: "archived" });
      // Only a confirmed delivery started under this preference can remove
      // audio. A discovered past success, access loss or restart cannot.
      try {
        if (
          completed &&
          checkpoint?.deleteOnSuccess &&
          checkpoint.binding === checkpointBinding(saved) &&
          !this.disposed &&
          (await deleteAfterOrganizing(this.currentScope()).catch(
            () => false,
          )) &&
          !this.disposed
        ) {
          await forgetMeeting(row.id, this.currentScope(), true);
        }
      } finally {
        this.retentionChanged();
      }
    });
  }
  private async revoke(row: LocalMeeting): Promise<never> {
    await this.archive(row);
    const failure = new Error(
      "Channel access changed. The original recording stays on this device.",
    );
    this.receipt({ ...row, state: "failed" }, failure);
    throw failure;
  }
  private async readReceipt(row: LocalMeeting) {
    // Create is idempotent for the original recording. Reopening it checks
    // the current actor, channel, audience and model without a heartbeat.
    const receipt = await this.options.command(
      commands.create,
      {
        ...identity(this.options),
        rootId: row.privateRootId ?? row.id,
        channelId: row.channelId,
        model: row.model ?? null,
        isPrivate: row.privateRootId ? true : row.isPrivate,
        source: row.privateRootId ? "call" : row.source,
        durationMs: row.durationMs,
        recordedAt: row.recordedAt,
        stopPermit: row.stopPermit,
        ...(row.incomplete && { incomplete: true }),
      },
      AbortSignal.any([this.abort.signal, AbortSignal.timeout(8000)]),
    );
    if (receipt.rootId !== (row.privateRootId ?? row.id))
      throw new Error(localOnly);
    return receipt;
  }
  private async postSelection(
    row: LocalMeeting,
    manual: boolean,
    prepared?: SpeechEngine,
  ) {
    const rootId = row.privateRootId ?? row.id;
    const choice = row.queuedModel;
    let request: "post" | "bind" | undefined;
    try {
      if (row.state === "pending" || !choice) {
        // Even a choice submitted during Stop must follow a null create.
        request = "post";
        const { status } = await this.readReceipt(row);
        request = undefined;
        if (this.disposed) return;
        if (status === "ready") {
          this.receipt(row);
          return this.archive(row, true);
        }
        if (row.state === "pending" || status === "failed") {
          row = await this.edit(rootId, async (current) => {
            if (current.model) return current;
            current.state = status === "failed" ? "failed" : "processing";
            await saveMeeting(current);
            return current;
          });
        }
        this.receipt(row);
        if (row.model || !choice || status === "failed") return;
      }
      if (choice.scope === "personal" && !canUsePersonal(this.options))
        throw new Error("Reconnect the selected personal model on your Mac.");
      const model = newRecordingModel(
        choice,
        row.isPrivate || !!row.privateRootId,
      );
      const bindingKey = checkpointBinding({ ...row, model });
      const check = (current: LocalMeeting) => {
        if (
          current.model ||
          !current.queuedModel ||
          current.state !== row.state ||
          checkpointBinding(current) !== bindingKey ||
          this.disposed
        )
          throw new Error(localOnly);
      };
      const current = await this.find(rootId);
      if (!current) return;
      check(current);
      request = "bind";
      const { status } = await this.readReceipt({ ...row, model });
      request = undefined;
      if (this.disposed) return;
      if (status === "ready") {
        this.receipt(row);
        return this.archive(row, true);
      }
      if (status === "selecting") {
        this.later();
        return;
      }
      const accepted = await this.edit(rootId, async (current) => {
        check(current);
        // Native vaults require a choice-only write after acceptance.
        const accepted = { ...current, model };
        delete accepted.queuedModel;
        await saveMeeting(accepted);
        return accepted;
      });
      if (this.disposed) return;
      this.changed(accepted);
      if (status === "failed") {
        accepted.state = "failed";
        await saveMeeting(accepted);
        if (manual) return this.open(accepted, true, prepared);
        return;
      }
      return this.process(accepted, prepared);
    } catch (error) {
      if (this.disposed) return;
      if (accessLost(error)) return this.revoke(row);
      const code = errorCode(error);
      if (
        request === "bind" &&
        (["model_unavailable", "confirmation_required", "conflict"].includes(
          code,
        ) ||
          !networkFailure(error))
      ) {
        // Revalidation can reject a route after its first acceptance was
        // lost in transit. A null receipt can prove the root is unbound,
        // but can never authorize processing on the device.
        const receipt = await this.readReceipt(row).catch(
          (failure: unknown) => {
            if (!this.disposed && accessLost(failure)) return this.revoke(row);
          },
        );
        if (this.disposed) return;
        if (receipt?.rootId === rootId && receipt.status === "ready") {
          this.receipt(row);
          return this.archive(row, true);
        }
        if (receipt?.rootId === rootId && receipt.status === "selecting") {
          const unchosen = await this.edit(rootId, async (current) => {
            if (
              current.model ||
              checkpointBinding(current) !== checkpointBinding(row)
            )
              throw new Error(localOnly);
            delete current.queuedModel;
            await saveMeeting(current);
            return current;
          });
          this.forgetCheckpoint(row.id);
          this.changed(unchosen);
        } else this.later();
        if (manual) throw error;
        return;
      }
      const offline = request && networkFailure(error);
      const failure = new Error(
        offline
          ? "Waiting for a connection to post this transcription."
          : "This recording is still on your device. Try posting again.",
      );
      if (row.state === "pending") this.receipt(row, failure);
      if (choice && offline) await this.offline(row, prepared);
      // A reconnect during recognition joins this in-flight job. Arm its
      // next retry after recognition, so the only timer cannot be consumed.
      this.later();
      if (manual) throw failure;
    }
  }
  private followOwner(row: LocalMeeting) {
    const checkpoint = this.waiting.get(row.id);
    if (!checkpoint || checkpoint.ownerWatch) return;
    // Retain the passive state after the final poll. Only a confirmed
    // failure and an explicit retry can take over from this owner.
    const watch: OwnerWatch = {};
    checkpoint.ownerWatch = watch;
    const current = () =>
      !this.disposed &&
      checkpoint.ownerWatch === watch &&
      this.waiting.get(row.id) === checkpoint &&
      Date.now() < checkpoint.until &&
      storageScope(this.options) === row.scope;
    let next = 0;
    const schedule = () => {
      const seconds = ownerCheckDelays[next++];
      if (seconds !== undefined)
        watch.timer = setTimeout(() => void poll(), seconds * 1000);
    };
    const poll = async () => {
      watch.timer = undefined;
      if (!current()) return;
      if (this.inFlight.has(row.id)) return schedule();
      try {
        const { status } = await this.readReceipt(row);
        if (!current()) return;
        if (status !== "ready" && status !== "failed") return schedule();
        this.changed(row);
        if (status === "ready") await this.archive(row, true);
      } catch (error) {
        if (!current()) return;
        if (accessLost(error))
          await this.archive(row).catch(() => this.later());
        else if (networkFailure(error)) schedule();
        else checkpoint.prefix = undefined;
      }
    };
    schedule();
  }
  private async confirmLegacy(
    row: BoundMeeting,
    confirm: ConfirmModel,
    cause: unknown,
  ) {
    const { model } = row;
    const cached = this.cached(row.id);
    if (
      this.disposed ||
      row.modelSelectionVersion !== undefined ||
      model.confirmedCost ||
      (model.scope === "workspace"
        ? model.selectionKey
        : !canUsePersonal(this.options)) ||
      cached?.result ||
      cached?.prefix ||
      cached?.ownerWatch
    )
      throw cause;

    const { command, personalModel, registrationId } = this.options;
    const list = await command(
      commands.models,
      { ...identity(this.options), channelId: row.channelId },
      this.abort.signal,
    );
    const choice =
      model.scope === "workspace"
        ? list.workspace
        : list.personal.find(
            (item) =>
              item.aiModelId === model.aiModelId &&
              item.modelId === model.modelId,
          );
    const selectionKey =
      model.scope === "workspace" ? list.workspace?.selectionKey : undefined;
    if (
      !choice ||
      (model.scope === "workspace" ? !selectionKey : !choice.costNotice)
    )
      throw cause;
    const { name, costNotice } = choice;
    const isPrivate = row.isPrivate || !!row.privateRootId;
    this.abort.signal.throwIfAborted();
    const approved = await confirm({
      name,
      scope: model.scope,
      isPrivate,
      ...(costNotice && { costNotice }),
    });
    if (approved !== true) return;

    // A confirmation can outlive the recording or the login that opened it.
    const check = async () => {
      const current = (await this.storedJobs()).find(
        (item) => item.id === row.id,
      );
      if (
        this.disposed ||
        !current ||
        current.state !== row.state ||
        current.modelSelectionVersion !== undefined ||
        checkpointBinding(current) !== checkpointBinding(row) ||
        current.stopPermit !== row.stopPermit ||
        this.options.command !== command ||
        this.options.registrationId !== registrationId ||
        (model.scope === "personal" &&
          this.options.personalModel !== personalModel)
      )
        throw new Error(localOnly);
    };
    await check();
    const next = recordingModel(
      {
        ...model,
        ...(selectionKey && { selectionKey }),
        ...(costNotice && { confirmedCost: true }),
      },
      isPrivate,
    );
    const updated = { ...row, model: next, modelSelectionVersion: 1 as const };
    // The server compares against the original root and both pinned IDs.
    // No model is invoked until the accepted selection is durable locally.
    const reply = await this.readReceipt(updated);
    if (reply.status === "ready" || reply.status === "selecting") return reply;
    await check();
    await saveMeeting(updated);
    row.model = next;
    row.modelSelectionVersion = 1;
    if (cached) cached.binding = checkpointBinding(row);
    return reply;
  }
  private async open(
    row: BoundMeeting,
    manual = false,
    prepared?: SpeechEngine,
    confirmModel?: ConfirmModel,
  ) {
    const cached = this.cached(row.id);
    let status: TranscriptionStatus;
    let confirming = false;
    try {
      const reply = await this.readReceipt(row).catch((error: unknown) => {
        if (
          !manual ||
          !confirmModel ||
          errorCode(error) !== "confirmation_required"
        )
          throw error;
        confirming = true;
        return this.confirmLegacy(row, confirmModel, error);
      });
      confirming = false;
      if (!reply) return;
      status = reply.status;
      if (this.disposed || status === "selecting") return;
      if (cached?.ownerWatch && status !== "failed" && status !== "ready")
        return;
      // A live attempt cannot move backwards from organizing. An earlier
      // phase means another device already reset the failed attempt.
      if (cached && status !== "organizing") cached.result = undefined;
      if (manual && status === "failed") {
        await this.options.command(
          commands.retry,
          { rootId: row.privateRootId ?? row.id },
          this.abort.signal,
        );
        if (cached) {
          clearTimeout(cached.ownerWatch?.timer);
          cached.ownerWatch = undefined;
        }
        status = "receiving";
      }
    } catch (e) {
      if (this.disposed) return;
      if (accessLost(e)) return this.revoke(row);
      if (confirming)
        throw new Error(
          "This recording is still on your device. Try posting again.",
        );
      if (errorCode(e) === "model_unavailable") this.forgetCheckpoint(row.id);
      const offline = networkFailure(e);
      const error = new Error(
        offline
          ? "Waiting for a connection to post this transcription."
          : "This recording is still on your device. Try posting again.",
      );
      if (row.state === "pending") this.receipt(row, error);
      if (offline) await this.offline(row, prepared);
      if (!cached?.ownerWatch) this.later();
      if (manual) throw error;
      return;
    }
    if (this.disposed) return;
    this.receipt(row);
    if (status === "ready") return this.archive(row, true);
    if (status === "failed") {
      row.state = "failed";
      return saveMeeting(row);
    }
    if (row.state !== "processing") {
      row.state = "processing";
      await saveMeeting(row);
    }
    await this.process(row, prepared);
  }
  private async invoke(
    row: BoundMeeting,
    key: JobKey,
    batch: string,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const { model } = row;
    const request = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    if (model.scope === "workspace") {
      const reply = await this.options.command(
        commands.organize,
        { ...key, batch },
        request,
      );
      request.throwIfAborted();
      return reply.text;
    }
    if (!canUsePersonal(this.options) || !this.options.personalModel)
      throw new Error("Reconnect the selected personal model on your Mac.");
    const reply = await this.options.personalModel(
      {
        expectedWorkspaceId: key.workspaceId,
        expectedMemberId: key.memberId,
        rootId: key.rootId,
        aiModelId: model.aiModelId,
        modelId: model.modelId,
        batch,
      },
      request,
    );
    request.throwIfAborted();
    return reply.text;
  }
  private async compose(
    row: BoundMeeting,
    key: JobKey,
    checkpoint: Checkpoint,
    signal: AbortSignal,
  ) {
    const invoke = (batch: string) => this.invoke(row, key, batch, signal);
    const { turns } = checkpoint;
    if (row.model.scope === "workspace")
      return composeTranscript({ turns }, invoke, signal);

    // Create has just rechecked the recorder, destination, model and private
    // audience. Every outstanding call goes through the Mac's per-call grant.
    const { personalModel: adapter, command, registrationId } = this.options;
    if (!adapter || !canUsePersonal(this.options)) {
      checkpoint.prefix = undefined;
      throw new Error("Reconnect the selected personal model on your Mac.");
    }
    const previous = checkpoint.prefix;
    const batches: AcceptedBatch[] = [];
    checkpoint.prefix = { adapter, command, registrationId, batches };
    let replay =
      previous?.adapter === adapter &&
      previous.command === command &&
      previous.registrationId === registrationId;
    let firstDigest: string | undefined;
    let candidate: AcceptedBatch | undefined;
    let offset = 0;
    // Bound retained model output to the post's existing character budget.
    // If unusually verbose replies exceed it, only keep the contiguous prefix.
    let remaining = 2_000_000;
    const check = () => {
      signal.throwIfAborted();
      if (
        Date.now() >= checkpoint.until ||
        this.waiting.get(row.id) !== checkpoint ||
        this.options.personalModel !== adapter ||
        this.options.command !== command ||
        this.options.registrationId !== registrationId ||
        !canUsePersonal(this.options) ||
        storageScope(this.options) !== row.scope
      ) {
        checkpoint.prefix = undefined;
        throw new Error("The personal model session changed.");
      }
    };
    return composeTranscript(
      { turns },
      async (batch) => {
        check();
        if (organizerBatchStart(batch) !== offset)
          throw new Error("Unexpected transcription batch.");
        // A second prompt for this offset means the first answer was rejected.
        // Drop that answer before awaiting anything else.
        candidate = undefined;
        const digest = await promptDigest(batch);
        check();
        const saved = replay ? previous?.batches[batches.length] : undefined;
        const initial = firstDigest === undefined;
        firstDigest ??= digest;
        if (saved && saved.firstDigest === firstDigest) {
          // Only the retry was accepted. Let the composer issue its canonical
          // retry prompt without retaining or replaying the invalid answer.
          if (initial && saved.digest !== digest) return "";
          if (saved.digest === digest) {
            candidate = saved;
            return saved.text;
          }
        }
        // Changed input invalidates all later context, even at matching offsets.
        replay = false;
        const text = await invoke(batch);
        check();
        candidate = Object.freeze({ firstDigest, digest, text });
        return text;
      },
      signal,
      ({ start, endExclusive }) => {
        check();
        if (
          !candidate ||
          start !== offset ||
          endExclusive <= start ||
          endExclusive > turns.length
        )
          throw new Error("Invalid transcription batch receipt.");
        // A reset cannot finish on a previous attempt's authority. The last
        // batch is reusable only via the intact, live delivery result.
        remaining -= candidate.text.length;
        if (endExclusive < turns.length && remaining >= 0)
          batches.push(candidate);
        candidate = undefined;
        firstDigest = undefined;
        offset = endExclusive;
      },
    );
  }
  private async process(row: BoundMeeting, prepared?: SpeechEngine) {
    if (this.disposed) return;
    const local = new AbortController();
    const cancel = () => local.abort();
    this.abort.signal.addEventListener("abort", cancel, { once: true });
    const key = {
      ...identity(this.options),
      rootId: row.privateRootId ?? row.id,
    };
    let phase: "separating" | "organizing" = "separating";
    let alreadyReady = false;
    let lost = false;
    let interrupted = false;
    let selecting = false;
    const expiry = setTimeout(cancel, checkpointLifetime);
    let ping: ReturnType<typeof setInterval> | undefined;
    const update = async () => {
      const response = await this.options.command(
        commands.advance,
        { ...key, status: phase },
        local.signal,
      );
      if (response.status === "ready") {
        alreadyReady = true;
        cancel();
      }
      if (response.status === "selecting") {
        selecting = true;
        cancel();
      }
      if (response.status === "failed") {
        interrupted = true;
        cancel();
      }
      this.changed(row);
      local.signal.throwIfAborted();
    };
    let stage: "delivery" | "recognition" | "model" = "delivery";
    let commandFailed = false;
    try {
      await update();
      local.signal.throwIfAborted();
      ping = setInterval(() => {
        void update().catch((e) => {
          if (accessLost(e)) {
            lost = true;
            cancel();
          }
        });
      }, 30_000);
      // A slow model must not block offline recognition or another job's
      // heartbeat. Only the device decoder needs the serial queue.
      stage = "recognition";
      const checkpoint = await this.enqueue(() =>
        this.recognize(row, local.signal, prepared),
      );
      local.signal.throwIfAborted();
      phase = "organizing";
      stage = "delivery";
      await update();
      if (!checkpoint.result) {
        stage = "model";
        const result = await this.compose(row, key, checkpoint, local.signal);
        local.signal.throwIfAborted();
        checkpoint.result = transcriptionResult.parse(result);
      }
      local.signal.throwIfAborted();
      // Record consent before the first delivery attempt. A late receipt for an
      // earlier success must never inherit a newly enabled preference.
      checkpoint.deleteOnSuccess ??= await deleteAfterOrganizing(
        row.scope,
      ).catch(() => false);
      local.signal.throwIfAborted();
      stage = "delivery";
      const completed = await this.options.command(
        commands.complete,
        { ...key, result: checkpoint.result },
        local.signal,
      );
      local.signal.throwIfAborted();
      if (completed.rootId !== key.rootId || completed.status !== "ready")
        throw new Error("Delivery was not confirmed.");
      this.changed(row);
      // A local storage error after an accepted post cannot fail that post.
      return this.archive(row, true).catch(() => this.later());
    } catch (e) {
      if (this.disposed) return;
      if (selecting) return;
      if (lost || accessLost(e)) return this.archive(row);
      if (alreadyReady) return this.archive(row, true);
      if (
        [
          "wrong_account",
          "model_unavailable",
          "not_connected",
          "runtime_unavailable",
        ].includes(errorCode(e))
      )
        this.forgetCheckpoint(row.id);
      if (interrupted) {
        row.state = "failed";
        return saveMeeting(row);
      }
      // A competing model window or personal preflight owns this attempt.
      // Reporting a failure here would invalidate its in-flight response.
      if (
        stage === "model" &&
        ["model_busy", "conflict"].includes(errorCode(e))
      ) {
        this.followOwner(row);
        return;
      }
      if (stage === "delivery" && networkFailure(e)) {
        this.later();
        return;
      }
      try {
        const response = await this.options.command(
          commands.advance,
          {
            ...key,
            status: "failed",
            reason:
              e instanceof NoSpeech
                ? "empty"
                : stage === "model"
                  ? "model"
                  : "processing",
          },
          this.abort.signal,
        );
        if (response.status === "ready") return this.archive(row, true);
        this.changed(row);
      } catch (reason) {
        if (accessLost(reason)) return this.archive(row);
        commandFailed = true;
      }
      if (commandFailed) this.later();
      else {
        row.state = "failed";
        await saveMeeting(row);
      }
    } finally {
      clearInterval(ping);
      clearTimeout(expiry);
      this.abort.signal.removeEventListener("abort", cancel);
      cancel();
    }
  }
}
