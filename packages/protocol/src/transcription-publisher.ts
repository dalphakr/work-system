import type { SpeechEngine } from "./speech-engine.ts";
import type { TranscriptionOptions } from "./transcription-client.ts";
import { recognizeMeeting } from "./transcription-processing.ts";
import {
  forgetMeeting,
  hasDeviceVault,
  type LocalMeeting,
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

// A receipt commits independently of recognition. Retrying always uses the
// original root ID, even when a successful response was lost in transit.
export class DevicePublisher {
  private networkRetry?: ReturnType<typeof setTimeout>;
  private recovering = false;
  private disposed = false;
  // Volatile only. The sealed recording can regenerate the transcript after a restart.
  private waiting = new Map<
    string,
    { until: number; result: TranscriptionResult }
  >();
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
  constructor(
    private options: TranscriptionOptions,
    private receipt: Receipt,
    private changed: (row: LocalMeeting) => void,
    private interrupted?: (row: LocalMeeting) => void,
  ) {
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
      if (row.state === "recording" && row.durationMs > 0 && hasDeviceVault()) {
        this.interrupted?.(row);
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
    if (this.inFlight.has(row.id)) return this.inFlight.get(row.id);
    const task = this.open(row, manual, prepared).finally(() =>
      this.inFlight.delete(row.id),
    );
    this.inFlight.set(row.id, task);
    return task;
  }
  private async offline(row: LocalMeeting, prepared?: SpeechEngine) {
    if (this.disposed || this.waiting.has(row.id) || row.expires <= Date.now())
      return;
    // Offline recognition never needs a transport. Keep the local pending
    // receipt visible and recheck access before sending any resulting words.
    await this.enqueue(async () => {
      try {
        const result = await recognizeMeeting(
          row,
          this.abort.signal,
          async () => {},
          prepared,
        );
        if (!this.disposed && result.turns.length)
          this.waiting.set(row.id, {
            until: row.expires,
            result: transcriptionResult.parse(result),
          });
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
    // Keep only one final decoder in memory. Other receipts remain interactive.
    await this.enqueue(() => this.process(row, prepared));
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
      if (response.status === "failed")
        throw new Error("The device disconnected. Try again.");
      this.changed(row);
    };
    let dispatching = false;
    let commandFailed = false;
    try {
      dispatching = true;
      await update();
      local.signal.throwIfAborted();
      dispatching = false;
      ping = setInterval(() => {
        void update().catch((e) => {
          if (accessLost(e)) {
            lost = true;
            cancel();
          }
        });
      }, 30_000);
      const previouslyRecognized = this.waiting.get(row.id);
      const organize = async () => {
        phase = "organizing";
        dispatching = true;
        await update();
        dispatching = false;
      };
      if (previouslyRecognized) await organize();
      const result =
        previouslyRecognized?.result ??
        (await recognizeMeeting(row, local.signal, organize, prepared));
      local.signal.throwIfAborted();
      if (!result.turns.length) throw new NoSpeech();
      const validated = transcriptionResult.parse(result);
      this.waiting.set(row.id, { until: row.expires, result: validated });
      dispatching = true;
      await this.options.command(
        commands.complete,
        { ...key, result: validated },
        local.signal,
      );
      this.changed(row);
      await this.remove(row);
    } catch (e) {
      if (this.disposed) return;
      if (lost || accessLost(e)) return this.remove(row);
      if (dispatching && networkFailure(e)) {
        this.later();
        return;
      }
      try {
        const response = await this.options.command(
          commands.advance,
          {
            ...key,
            status: "failed",
            reason: e instanceof NoSpeech ? "empty" : "processing",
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
      this.abort.signal.removeEventListener("abort", cancel);
      cancel();
    }
  }
}
