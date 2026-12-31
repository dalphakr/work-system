import type { SpeechEngine } from "./speech-engine.ts";
import type { TranscriptionOptions } from "./transcription-client.ts";
import { nativeRecorder } from "./transcription-media.ts";
import {
  composeTranscript,
  type SourceTurn,
} from "./transcription-organizer.ts";
import { recognizeMeeting } from "./transcription-processing.ts";
import {
  forgetMeeting,
  hasDeviceVault,
  type LocalMeeting,
  needsConsent,
  recordingModel,
  savedMeetings,
  saveMeeting,
} from "./transcription-vault.ts";
import {
  transcriptionCommands as commands,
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
const accessLost = (e: unknown) =>
  [401, 403, 404, 410].includes(failureStatus(e));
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

type Receipt = (row: LocalMeeting, error?: Error) => void;
const localOnly =
  "Retry on the device that recorded this conversation. Local recordings expire after 24 hours.";
class NoSpeech extends Error {}
type Checkpoint = {
  until: number;
  binding: string;
  turns: SourceTurn[];
  result?: TranscriptionResult;
};
function checkpointBinding(row: LocalMeeting) {
  return JSON.stringify([
    row.scope,
    row.channelId,
    row.privateRootId ?? row.id,
    row.isPrivate,
    row.model,
    row.expires,
    row.durationMs,
  ]);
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
  private enqueue<T>(task: () => Promise<T>) {
    const done = this.processing.then(task);
    this.processing = done.then(
      () => {},
      () => {},
    );
    return done;
  }
  private inFlight = new Map<string, Promise<void>>();
  private processing = Promise.resolve();
  private abort = new AbortController();
  private cleanup?: ReturnType<typeof setTimeout>;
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
    this.receipt = receipt;
    this.changed = changed;
    this.interrupted = interrupted;
    if (!hasDeviceVault() && typeof indexedDB === "undefined") return;
    globalThis.addEventListener?.("online", this.recover);
    queueMicrotask(this.recover);
  }
  dispose() {
    this.disposed = true;
    this.abort.abort();
    this.waiting.clear();
    clearTimeout(this.networkRetry);
    clearTimeout(this.cleanup);
    globalThis.removeEventListener?.("online", this.recover);
  }
  private later() {
    if (this.disposed || this.networkRetry) return;
    this.networkRetry = setTimeout(() => {
      this.networkRetry = undefined;
      this.recover();
    }, 15_000);
  }
  private recover = () => {
    if (this.disposed || this.recovering) return;
    this.recovering = true;
    void this.restore()
      .catch(() => this.later())
      .finally(() => {
        this.recovering = false;
      });
  };
  private async restore() {
    const rows = await savedMeetings(storageScope(this.options));
    for (const [id, saved] of this.waiting)
      if (saved.until <= Date.now() || !rows.some((row) => row.id === id))
        this.waiting.delete(id);
    for (const row of rows) {
      if (this.disposed) return;
      if (row.state === "discarding") {
        await this.remove(row);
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
        await this.publish(row).catch(() => {});
    }
    // Sweep expired failed recordings even if the app stays open overnight.
    if (!this.disposed && !this.cleanup)
      this.cleanup = setTimeout(() => {
        this.cleanup = undefined;
        this.recover();
      }, 3_600_000);
  }
  async retry(id: string) {
    const row = (await savedMeetings(storageScope(this.options))).find(
      (candidate) => (candidate.privateRootId ?? candidate.id) === id,
    );
    if (!row || row.state === "recording" || row.state === "discarding")
      throw new Error(localOnly);
    return this.publish(row, true);
  }
  async publish(row: LocalMeeting, manual = false, prepared?: SpeechEngine) {
    if (this.disposed) return;
    if (
      row.scope !== storageScope(this.options) ||
      row.expires <= Date.now() ||
      row.state === "recording" ||
      row.state === "discarding"
    )
      throw new Error(localOnly);
    const model = recordingModel(
      row.model,
      row.isPrivate || !!row.privateRootId,
    );
    const job = { ...row, model };
    const cached = this.waiting.get(job.id);
    if (cached && cached.binding !== checkpointBinding(job))
      throw new Error("The saved recording changed. Reopen this workspace.");
    if (this.inFlight.has(row.id)) return this.inFlight.get(row.id);
    const task = this.open(job, manual, prepared).finally(() =>
      this.inFlight.delete(job.id),
    );
    this.inFlight.set(row.id, task);
    return task;
  }
  private async recognize(
    row: LocalMeeting,
    signal: AbortSignal,
    prepared?: SpeechEngine,
  ) {
    signal.throwIfAborted();
    const cached = this.waiting.get(row.id);
    if (cached) return cached;
    const turns = await recognizeMeeting(row, signal, prepared);
    signal.throwIfAborted();
    if (!turns.length) throw new NoSpeech();
    const checkpoint: Checkpoint = {
      until: row.expires,
      binding: checkpointBinding(row),
      turns,
    };
    this.waiting.set(row.id, checkpoint);
    return checkpoint;
  }
  private async offline(row: LocalMeeting, prepared?: SpeechEngine) {
    if (this.disposed || this.waiting.has(row.id) || row.expires <= Date.now())
      return;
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
  private async remove(row: LocalMeeting) {
    this.waiting.delete(row.id);
    return forgetMeeting(row.id, row.scope);
  }
  private async open(
    row: LocalMeeting,
    manual = false,
    prepared?: SpeechEngine,
  ) {
    const key = {
      ...identity(this.options),
      rootId: row.privateRootId ?? row.id,
    };
    let status: TranscriptionStatus;
    try {
      const reply = await this.options.command(
        commands.create,
        {
          ...key,
          channelId: row.channelId,
          model: row.model,
          isPrivate: row.privateRootId ? true : row.isPrivate,
          source: row.privateRootId ? "call" : row.source,
          durationMs: row.durationMs,
          recordedAt: row.recordedAt,
          stopPermit: row.stopPermit,
          ...(row.incomplete && { incomplete: true }),
        },
        AbortSignal.any([this.abort.signal, AbortSignal.timeout(8000)]),
      );
      status = reply.status;
      if (this.disposed) return;
      // An explicitly failed server attempt has lost its model receipts.
      // A lost Complete response on a live attempt keeps the validated result.
      if (status === "failed") {
        const cached = this.waiting.get(row.id);
        if (cached) cached.result = undefined;
      }
      if (manual && status === "failed") {
        await this.options.command(
          commands.retry,
          { rootId: key.rootId },
          this.abort.signal,
        );
        status = "receiving";
      }
    } catch (e) {
      if (this.disposed) return;
      if (accessLost(e)) {
        await this.remove(row);
        row.state = "failed";
        const failure = new Error(
          "Channel access changed. This transcription was removed from the device.",
        );
        this.receipt(row, failure);
        throw failure;
      }
      const offline = networkFailure(e);
      const error = new Error(
        offline
          ? "Waiting for a connection to post this transcription."
          : "This recording is still on your device. Try posting again.",
      );
      if (row.state === "pending") this.receipt(row, error);
      if (offline) await this.offline(row, prepared);
      this.later();
      if (manual) throw error;
      return;
    }
    if (this.disposed) return;
    this.receipt(row);
    if (status === "ready") return this.remove(row);
    if (status === "failed") {
      row.state = "failed";
      return saveMeeting(row);
    }
    row.state = "processing";
    await saveMeeting(row);
    await this.process(row, prepared);
  }
  private async invoke(
    row: LocalMeeting,
    key: JobKey,
    batch: string,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    if (row.expires <= Date.now()) throw new Error(localOnly);
    const { model } = row;
    const request = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    if (model.scope === "workspace") {
      const reply = await this.options.command(
        commands.organize,
        { ...key, batch },
        request,
      );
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
    return reply.text;
  }
  private async process(row: LocalMeeting, prepared?: SpeechEngine) {
    if (this.disposed) return;
    const local = new AbortController();
    const cancel = () => local.abort();
    this.abort.signal.addEventListener("abort", cancel, { once: true });
    const key = {
      ...identity(this.options),
      rootId: row.privateRootId ?? row.id,
    };
    let phase: "separating" | "organizing" = "separating";
    let lost = false;
    let interrupted = false;
    const expiry = setTimeout(cancel, Math.max(0, row.expires - Date.now()));
    let ping: ReturnType<typeof setInterval> | undefined;
    const update = async () => {
      const response = await this.options.command(
        commands.advance,
        { ...key, status: phase },
        local.signal,
      );
      if (response.status === "ready") {
        lost = true;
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
        const result = await composeTranscript(
          { turns: checkpoint.turns },
          (batch) => this.invoke(row, key, batch, local.signal),
          local.signal,
        );
        local.signal.throwIfAborted();
        checkpoint.result = transcriptionResult.parse(result);
      }
      local.signal.throwIfAborted();
      if (row.expires <= Date.now()) return this.remove(row);
      stage = "delivery";
      const completed = await this.options.command(
        commands.complete,
        { ...key, result: checkpoint.result },
        local.signal,
      );
      local.signal.throwIfAborted();
      if (completed.status !== "ready")
        throw new Error("Delivery was not confirmed.");
      this.changed(row);
      await this.remove(row);
    } catch (e) {
      if (this.disposed) return;
      if (lost || accessLost(e) || row.expires <= Date.now())
        return this.remove(row);
      if (interrupted) {
        row.state = "failed";
        return saveMeeting(row);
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
        if (response.status === "ready") return this.remove(row);
        this.changed(row);
      } catch (reason) {
        if (accessLost(reason)) return this.remove(row);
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
