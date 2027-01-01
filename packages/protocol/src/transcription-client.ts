import type { z } from "zod";
import type { CommandDefinition } from "./command.ts";
import type {
  TranscriptionModel,
  TranscriptionSource,
  TranscriptionSpeaker,
} from "./transcriptions.ts";

export type TranscriptionCommand = <I extends z.ZodType, O extends z.ZodType>(
  definition: CommandDefinition<I, O>,
  input: z.input<I>,
  signal?: AbortSignal,
) => Promise<z.output<O>>;
export type LiveTurn = {
  id: string;
  startMs: number;
  endMs: number;
  speaker: TranscriptionSpeaker;
  text: string;
  uncertain?: boolean;
  interim?: boolean;
};
export type CaptureDevices = {
  microphones: { id: string; name: string }[];
  apps: { id: string; name: string }[];
  // A capability on the recording Mac, never a default app or a remote choice.
  systemAudio?: boolean;
  permission: "unknown" | "granted" | "denied";
  macName?: string;
};
export type CaptureRequest = {
  id: string;
  channelId: string;
  channelName: string;
  isPrivate: boolean;
};
export type TranscriptionState = {
  phase:
    | "idle"
    | "starting"
    | "requesting"
    | "recording"
    | "paused"
    | "stopping"
    | "pending"
    | "error";
  rootId?: string;
  channelId?: string;
  source: TranscriptionSource;
  // Local to this recording. Never included in the paired control channel.
  readonly systemAudio?: boolean;
  readonly microphoneOff?: boolean;
  model?: TranscriptionModel;
  isPrivate: boolean;
  elapsedMs: number;
  turns: LiveTurn[];
  error?: string;
  macName?: string;
  request?: CaptureRequest;
  incomplete?: boolean;
  level?: number;
  cannotResume?: boolean;
  awaitingMacConsent?: boolean;
};
export type RecordingSelection = {
  rootId: string;
  channelId: string;
  isPrivate: boolean;
  incomplete?: boolean;
  // Deprecated. Kept for older clients only. Device recordings do not expire.
  expires?: number;
};
export type RecordingOriginal = {
  rootId: string;
  channelId: string;
  recordedAt?: string;
  durationMs: number;
  source: TranscriptionSource;
  isPrivate: boolean;
  incomplete: boolean;
};
export type RecordingRetention = {
  deleteAfterOrganizing: boolean;
  originals: RecordingOriginal[];
};
export type RecordingConfirmation = {
  name: string;
  scope: "workspace" | "personal";
  isPrivate: boolean;
  costNotice?: "premium" | "unpriced";
};
export type StartTranscription = {
  channelId: string;
  isPrivate: boolean;
  source: TranscriptionSource;
  microphoneId?: string;
  appId?: string;
  file?: File;
};
export type TranscriptionOptions = {
  workspaceId: string;
  memberId: string;
  command: TranscriptionCommand;
  personalModel?: (
    input: {
      expectedWorkspaceId: string;
      expectedMemberId: string;
      rootId: string;
      aiModelId: string;
      modelId: string;
      batch: string;
    },
    signal: AbortSignal,
  ) => Promise<{ text: string }>;
  registrationId?: string;
  displayName?: string;
  platform: "mac" | "web" | "ipad" | "ios" | "android";
};
export interface TranscriptionClient {
  subscribe(listener: () => void): () => void;
  snapshot(): TranscriptionState;
  subscribePosted(
    listener: (rootId: string, channelId: string) => void,
  ): () => void;
  subscribeSelection(
    listener: (recording: RecordingSelection) => void,
  ): () => void;
  getRecordingRetention(): Promise<RecordingRetention>;
  setDeleteAfterOrganizing(enabled: boolean): Promise<void>;
  deleteOriginal(rootId: string): Promise<void>;
  subscribeRetention(listener: () => void): () => void;
  getSelection(rootId: string): Promise<RecordingSelection | undefined>;
  organize(rootId: string, model: TranscriptionModel): Promise<void>;
  devices(): Promise<CaptureDevices>;
  models(channelId: string): Promise<z.output<typeof commands.models.output>>;
  settings(): Promise<void>;
  start(options: StartTranscription): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  discard(): Promise<void>;
  stop(): Promise<void>;
  retry(
    rootId?: string,
    confirmModel?: (notice: RecordingConfirmation) => Promise<boolean>,
  ): Promise<void>;
  setPrivate(value: boolean, allowPrivate?: true): Promise<void>;
  resetError(): void;
  dispose(): void;
  host(name: string): () => void;
  accept(options: {
    id: string;
    microphoneId?: string;
    appId: string;
    isPrivate: boolean;
  }): Promise<void>;
  decline(id: string): Promise<void>;
  recordVoice(
    onStop: (file: File) => void,
  ): Promise<{ finish: () => Promise<void>; cancel: () => Promise<void> }>;
}

import {
  type Chunk,
  capture,
  discover,
  importAudio,
  microphoneOffId,
  nativeRecorder,
  type Recorder,
  systemAudioHost,
  systemAudioId,
  voiceFile,
} from "./transcription-media.ts";
import {
  caption,
  LiveSpeech,
  localEngine,
} from "./transcription-processing.ts";
import {
  accessLost,
  canUsePersonal,
  DevicePublisher,
  failureStatus,
  identity,
  networkFailure,
  storageScope,
} from "./transcription-publisher.ts";
import {
  appendPart,
  endRecording,
  forgetMeeting,
  hasDeviceVault,
  type LocalMeeting,
  needsConsent,
  openMeeting,
  privateConsent,
  recordingModel,
  saveMeeting,
} from "./transcription-vault.ts";
import { transcriptionCommands as commands } from "./transcriptions.ts";

const idle = (): TranscriptionState => ({
  phase: "idle",
  source: "room",
  systemAudio: undefined,
  microphoneOff: undefined,
  model: undefined,
  isPrivate: false,
  elapsedMs: 0,
  turns: [],
  level: 0,
  cannotResume: false,
  awaitingMacConsent: undefined,
});
type Action = z.input<typeof commands.sync.input>["action"];
type Session = {
  id: string;
  channelId: string;
  role: "owner" | "host" | "remote";
  abort: AbortController;
  row?: LocalMeeting;
  recorder?: Recorder;
  live?: LiveSpeech;
  writes: Promise<void>;
  closed: boolean;
  stopping?: Promise<void>;
  changingPrivacy?: { isPrivate: boolean; ready: Promise<void> };
  sync?: ReturnType<typeof setInterval>;
  syncing: boolean;
  lastSync: number;
  sent?: LiveTurn[];
  revision: number;
  inputFailed?: boolean;
  startFailure?: string;

  opening?: Promise<void>;
  closedInput?: Promise<void>;
  discardPending?: boolean;
  recovered?: boolean;
  heard?: Set<"mic" | "app">;

  pausedAt?: number;
};
function activity(pcm: Int16Array) {
  let energy = 0;
  for (let i = 0; i < pcm.length; i += 8) {
    const sample = pcm[i] ?? 0;
    energy += sample * sample;
  }
  return Math.min(1, Math.sqrt(energy / Math.max(1, pcm.length / 8)) / 4000);
}
export function liveTurns(
  segments: LiveTurn[],
  options: Pick<TranscriptionOptions, "memberId" | "displayName">,
) {
  const turns: LiveTurn[] = [];
  for (const part of segments) {
    const last = turns.at(-1);
    if (
      last &&
      last.speaker.id === part.speaker.id &&
      part.startMs - last.endMs < 4500 &&
      last.text.length + part.text.length < 2400
    ) {
      last.text = `${last.text.trimEnd()} ${part.text.trimStart()}`;
      last.endMs = Math.max(last.endMs, part.endMs);
      last.uncertain ||= part.uncertain;
    } else {
      const speaker =
        part.speaker.id === "me"
          ? {
              ...part.speaker,
              name: options.displayName ?? "You",
              memberId: options.memberId,
            }
          : part.speaker;
      turns.push({ ...part, speaker, interim: false });
    }
  }
  const last = turns.at(-1);
  if (last && segments.at(-1)?.interim) last.interim = true;
  return turns;
}
const clientKey = (options: TranscriptionOptions) =>
  JSON.stringify([
    options.workspaceId,
    options.memberId,
    options.registrationId ?? "",
    options.platform,
  ]);
const clients = new Map<string, Controller>();
const message = (e: unknown) =>
  e instanceof Error && e.message
    ? e.message
    : "Couldn't start transcription on this device.";
function pairExpired(e: unknown) {
  return (
    failureStatus(e) === 409 && (e as { code?: string }).code === "unavailable"
  );
}
function detach(row: LocalMeeting) {
  row.incomplete = true;
  row.isPrivate = true;
  row.privateRootId ??= crypto.randomUUID();
  row.stopPermit = undefined;
}
const lostPair =
  "The Mac connection ended. Choose Stop to post a private copy, or discard the recording.";
function safeDeviceError(e: unknown, microphoneOff = false) {
  if (e instanceof DOMException) {
    if (e.name === "NotAllowedError")
      return microphoneOff
        ? "Allow system audio recording on this Mac."
        : "Allow microphone access in Settings to start recording.";
    if (e.name === "QuotaExceededError")
      return "Free up space on this device and try again.";
  }
  return message(e);
}
export function transcriptionClient(
  options: TranscriptionOptions,
): TranscriptionClient {
  const key = clientKey(options);
  const existing = clients.get(key);
  if (existing) {
    existing.options.command = options.command;
    existing.options.personalModel = options.personalModel;
    existing.options.displayName = options.displayName;
    return existing;
  }
  const created = new Controller({ ...options });
  clients.set(key, created);
  return created;
}

class Controller implements TranscriptionClient {
  private state = idle();
  private listeners = new Set<() => void>();
  private arrivals = new Set<(id: string, channelId: string) => void>();
  private selections = new Set<(recording: RecordingSelection) => void>();
  private ending = new Map<
    string,
    {
      selection: RecordingSelection;
      ready: Promise<void>;
    }
  >();
  private session?: Session;
  private voice?: () => Promise<void>;
  private disposed = false;
  private publisher: DevicePublisher;
  private hostId?: string;
  private macId?: string;
  private stopHost?: () => void;

  readonly options: TranscriptionOptions;
  constructor(options: TranscriptionOptions) {
    this.options = options;
    this.publisher = new DevicePublisher(
      options,
      (row, error) => {
        if (this.disposed) return;
        if (
          error &&
          (row.state === "pending" || row.state === "failed") &&
          this.state.phase === "idle" &&
          !this.session
        ) {
          this.set({
            phase: row.state === "failed" ? "error" : "pending",
            channelId: row.channelId,
            rootId: row.privateRootId ?? row.id,
            isPrivate: row.isPrivate,
            model: row.model,
            elapsedMs: row.durationMs,
            source: row.source,
            systemAudio: row.systemAudio,
            microphoneOff: row.microphoneOff,
            error: error.message,
          });
        }
        if (
          this.state.rootId === (row.privateRootId ?? row.id) &&
          !this.session
        ) {
          if (error)
            this.set({
              phase: row.state === "failed" ? "error" : "pending",
              error: error.message,
            });
          else
            this.set({
              ...idle(),
              rootId: undefined,
              channelId: undefined,
              error: undefined,
              incomplete: undefined,
            });
        }
        if (!error) {
          this.changed(row);
          if (row.source === "mac" && !row.privateRootId)
            void this.options
              .command(commands.sync, {
                ...identity(this.options),
                rootId: row.id,
                action: "posted",
              })
              .catch(() => {});
        }
      },
      (row) => this.changed(row),
      (row) => {
        void this.recoverInterrupted(row).catch(() => {});
      },
    );
  }
  private async recoverInterrupted(row: LocalMeeting) {
    if (
      this.disposed ||
      this.session ||
      this.voice ||
      this.state.phase !== "idle"
    )
      return;
    try {
      await this.options.command(commands.check, {
        ...identity(this.options),
        channelId: row.channelId,
      });
    } catch (e) {
      if (!this.disposed && accessLost(e)) await this.publisher.archive(row);
      return;
    }
    if (
      this.disposed ||
      this.session ||
      this.voice ||
      this.state.phase !== "idle"
    )
      return;
    row.incomplete = true;
    const s: Session = {
      id: row.id,
      row,
      channelId: row.channelId,
      role: row.source === "mac" && !row.privateRootId ? "host" : "owner",
      abort: new AbortController(),
      closed: false,
      writes: Promise.resolve(),
      syncing: false,
      lastSync: Date.now(),
      revision: 0,
      recovered: true,
    };
    this.session = s;
    if (s.role === "host" && !row.stopPermit) {
      // Rejoin a live link without reopening either input. A discard that
      // won while this Mac was down must take precedence over recovery.
      row.isPrivate = true;
      try {
        const reply = await this.options.command(
          commands.sync,
          {
            ...identity(this.options),
            rootId: s.id,
            action: "pause",
            recovering: true,
            isPrivate: true,
            cannotResume: true,
          },
          AbortSignal.any([s.abort.signal, AbortSignal.timeout(5500)]),
        );
        if (s.closed) return;
        if (reply.phase === "discarding") return this.discardHost(s);
        if (reply.phase === "discarded") return this.drop(s);
        if (reply.phase === "posted" || reply.phase === "declined")
          return this.closeUnposted(s);
        if (reply.phase === "stopping" && reply.isPrivate && reply.stopPermit)
          row.stopPermit = reply.stopPermit;
      } catch (e) {
        if (s.closed) return;
        if (pairExpired(e)) {
          detach(row);
          s.role = "owner";
        } else if (accessLost(e)) {
          return this.closeUnposted(s);
        }
      }
    }
    if (s.closed || this.disposed) return;
    // Freeze a private recovery before exposing any action. Even a second
    // crash after consent must not turn a paused recovery into a queued post.
    let storageError: string | undefined;
    if (row.source === "mac" || needsConsent(row)) {
      row.state = "recording";
      row.isPrivate = true;
      await this.persist(s, () => saveMeeting(row)).catch((error) => {
        storageError = safeDeviceError(error, row.microphoneOff);
      });
      if (s.closed || this.disposed) return;
    }
    this.set({
      phase: "paused",
      rootId: row.privateRootId ?? row.id,
      channelId: row.channelId,
      source: row.privateRootId ? "call" : row.source,
      systemAudio: row.systemAudio,
      microphoneOff: row.microphoneOff,
      isPrivate: row.isPrivate,
      model: row.model,
      elapsedMs: row.durationMs,
      cannotResume: true,
      incomplete: true,
      error:
        storageError ??
        (needsConsent(row)
          ? privateConsent
          : row.privateRootId
            ? lostPair
            : "Recording was interrupted. Post the captured part or discard it."),
    });
    if (s.role === "host") {
      this.monitor(s);
      if (row.stopPermit) await this.syncConsent(s);
    }
  }
  private changed(
    row: Pick<LocalMeeting, "id" | "channelId" | "privateRootId">,
  ) {
    if (!this.disposed)
      for (const listener of this.arrivals)
        listener(row.privateRootId ?? row.id, row.channelId);
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  subscribePosted = (fn: (id: string, channelId: string) => void) => {
    this.arrivals.add(fn);
    return () => {
      this.arrivals.delete(fn);
    };
  };
  subscribeSelection = (fn: (recording: RecordingSelection) => void) => {
    this.selections.add(fn);
    return () => {
      this.selections.delete(fn);
    };
  };
  getRecordingRetention() {
    return this.publisher.getRecordingRetention();
  }
  setDeleteAfterOrganizing(enabled: boolean) {
    return this.publisher.setDeleteAfterOrganizing(enabled);
  }
  deleteOriginal(rootId: string) {
    return this.publisher.deleteOriginal(rootId);
  }
  subscribeRetention = (listener: () => void) =>
    this.publisher.subscribeRetention(listener);
  async getSelection(rootId: string) {
    if (this.disposed) return;
    return (
      this.ending.get(rootId)?.selection ?? this.publisher.getSelection(rootId)
    );
  }
  async organize(rootId: string, model: TranscriptionModel) {
    // The picker may submit synchronously, including before the file is decoded.
    const choice = { ...model };
    const ending = this.ending.get(rootId);
    await ending?.ready;
    return this.publisher.organize(rootId, choice, ending?.selection.isPrivate);
  }
  private selectOnStop(s: Session, finalize: () => Promise<void>) {
    if (s.row?.model) return finalize();
    const rootId = s.row?.privateRootId ?? s.id;
    const selection = Object.freeze({
      rootId,
      channelId: s.channelId,
      ...(s.row?.incomplete && { incomplete: true }),
      isPrivate:
        !!s.changingPrivacy?.isPrivate ||
        !!s.row?.isPrivate ||
        this.state.isPrivate,
    });
    // Register the pending local save before notifying the UI. No receipt,
    // permission lookup, file decoding or final speech pass gates this event.
    const ready = Promise.resolve()
      .then(finalize)
      .finally(() => {
        this.ending.delete(rootId);
      });
    this.ending.set(rootId, { selection, ready });
    for (const listener of this.selections) listener(selection);
    return ready;
  }
  snapshot = () => this.state;
  private set(part: Partial<TranscriptionState>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...part };
    for (const listener of this.listeners) listener();
  }
  private reset() {
    this.set({
      ...idle(),
      rootId: undefined,
      channelId: undefined,
      error: undefined,
      incomplete: undefined,
      request: undefined,
    });
  }
  resetError() {
    if (this.state.phase === "error") this.reset();
    else this.set({ error: undefined });
  }
  async devices() {
    const local = await discover(this.options.platform);
    if (["mac", "web"].includes(this.options.platform)) return local;
    try {
      const remote = await this.options.command(
        commands.available,
        identity(this.options),
      );
      this.macId = remote.hostId;
      this.set({ macName: remote.macName });
      return { ...local, macName: remote.macName };
    } catch {
      return local;
    }
  }
  async models(channelId: string) {
    if (this.disposed) throw new Error("Reopen this workspace.");
    const models = await this.options.command(commands.models, {
      ...identity(this.options),
      channelId,
    });
    return canUsePersonal(this.options) ? models : { ...models, personal: [] };
  }
  async settings() {
    const native = nativeRecorder();
    if (native) return native.settings();
    throw new Error("Use the microphone permission in your browser settings.");
  }
  private available() {
    if (this.disposed) throw new Error("Reopen this workspace.");
    if (this.voice || this.session || this.state.phase === "stopping")
      throw new Error("Finish the current recording first.");
  }
  private begin(input: StartTranscription, hostId?: string) {
    this.available();
    const systemAudio = input.appId === systemAudioId;
    const microphoneOff = input.microphoneId === microphoneOffId;
    if (microphoneOff && !systemAudio)
      throw new Error("Choose a microphone for this recording.");
    // Only accept() can supply a host ID. A phone's "mac" request may
    // never nominate an input on the Mac, even for the same account.
    if (
      systemAudio &&
      (this.options.platform !== "mac" ||
        !nativeRecorder() ||
        (input.source !== "call" && !(hostId && input.source === "mac")))
    )
      throw new Error("Choose system audio on the recording Mac.");
    if (
      (input.source === "call" || hostId) &&
      this.options.platform === "mac" &&
      nativeRecorder() &&
      !input.appId
    )
      throw new Error("Choose an audio source on this Mac.");
    this.publisher.releaseDecoder();
    const session: Session = {
      id: hostId ?? crypto.randomUUID(),
      channelId: input.channelId,
      role: hostId ? "host" : input.source === "mac" ? "remote" : "owner",
      abort: new AbortController(),
      closed: false,
      writes: Promise.resolve(),
      syncing: false,
      lastSync: Date.now(),
      revision: 0,
    };
    this.session = session;
    this.set({
      phase: "starting",
      source: input.source,
      systemAudio: systemAudio || undefined,
      microphoneOff: microphoneOff || undefined,
      channelId: input.channelId,
      rootId: session.id,
      isPrivate: input.isPrivate,
      awaitingMacConsent: undefined,
      model: undefined,
      elapsedMs: 0,
      turns: [],
      error: undefined,
      incomplete: undefined,
      request: undefined,
    });
    return session;
  }
  async start(input: StartTranscription) {
    const capture = { ...input };
    const s = this.begin(capture);
    if (capture.source === "file" && capture.file)
      return this.selectOnStop(s, () => this.startSession(s, capture));
    await this.startSession(s, capture);
  }
  private async check(s: Session) {
    try {
      await this.options.command(
        commands.check,
        { ...identity(this.options), channelId: s.channelId },
        AbortSignal.any([s.abort.signal, AbortSignal.timeout(3500)]),
      );
    } catch (e) {
      if (accessLost(e) || !networkFailure(e) || s.role !== "owner") throw e;
    }
  }
  private async startSession(s: Session, input: StartTranscription) {
    const { signal } = s.abort;
    try {
      if (s.role === "remote") {
        if (!this.macId)
          throw new Error("Open Work System on your Mac and try again.");
        await this.options.command(
          commands.request,
          {
            ...identity(this.options),
            hostId: this.macId,
            rootId: s.id,
            channelId: s.channelId,
            isPrivate: input.isPrivate,
          },
          signal,
        );
        signal.throwIfAborted();
        this.set({ phase: "requesting" });
        this.monitor(s);
        return;
      }
      // A browser tab picker requires the original activation. Do not await
      // model loading, a server round trip or even a permission lookup first.
      const webCall = input.source === "call" && !nativeRecorder();
      const systemHost =
        input.appId === systemAudioId ? await systemAudioHost() : undefined;
      signal.throwIfAborted();
      const buffered: Chunk[] = [];
      const startCapture = async () => {
        const recorder = await capture(
          {
            source: input.source === "room" ? "room" : "call",
            microphoneId: input.microphoneId,
            appId: input.appId,
          },
          (chunk) => {
            if (s.row) this.append(s, chunk);
            else buffered.push(chunk);
          },
          (error, ended) => this.interrupt(s, error, ended),
          "transcription",
          systemHost,
        );
        if (s.closed) {
          await recorder.stop();
          signal.throwIfAborted();
        }
        s.recorder = recorder;
        if (s.row) s.row.recordedAt = new Date().toISOString();
      };
      if (s.role === "host") {
        const link = await this.exchange(s);
        if (link.phase !== "requesting")
          throw new Error("The meeting request expired.");
        if (link.isPrivate) input.isPrivate = true;
      }
      if (webCall) {
        s.opening = startCapture();
        await s.opening;
      }
      await this.check(s);
      signal.throwIfAborted();
      const row = await openMeeting({
        id: s.id,
        scope: storageScope(this.options),
        channelId: s.channelId,
        isPrivate: input.isPrivate,
        source: input.source,
        systemAudio: !!systemHost,
        microphoneOff: input.microphoneId === microphoneOffId,
        language: navigator.language || "en-US",
      });
      s.row = row;
      if (webCall) row.recordedAt = new Date().toISOString();
      signal.throwIfAborted();
      if (input.source === "file") {
        if (!input.file) throw new Error("Choose an audio file.");
        await importAudio(input.file, signal, (chunk) =>
          appendPart(row, chunk),
        );
        signal.throwIfAborted();
        return await this.finalize(s);
      }
      const engine = await localEngine(row, signal);
      signal.throwIfAborted();
      s.live = new LiveSpeech(
        row,
        engine,
        (turns) => {
          if (this.session === s && !s.closed)
            this.set({ turns: liveTurns(turns, this.options) });
        },
        () => {
          s.live?.stop();
          if (this.session === s && !s.closed)
            this.set({
              error:
                "Live transcription paused. Stop to process the recording on this device.",
            });
        },
      );
      // Atomically reserve the inputs before opening them. From this point
      // the phone cannot consider a cancellation complete until the Mac acks.
      if (s.role === "host") {
        const result = await this.exchange(s, "accept");
        if (result.phase !== "recording")
          throw new Error("This request was canceled.");
        if (result.isPrivate) row.isPrivate = true;
      }
      signal.throwIfAborted();
      if (!webCall) {
        s.opening = startCapture();
        await s.opening;
      }
      signal.throwIfAborted();
      for (const part of buffered) this.append(s, part);
      if (s.startFailure) throw new Error(s.startFailure);
      this.set({
        phase: "recording",
        isPrivate: row.isPrivate,
        cannotResume: false,
        level: 0,
      });
      this.monitor(s);
    } catch (e) {
      if (s.closed || this.session !== s) return;
      if (s.role === "host") {
        const link = await this.exchange(s, "decline").catch(() => undefined);
        if (link?.phase === "discarding") return this.discardHost(s);
      }
      await this.closeUnposted(s);
      const explanation = safeDeviceError(
        e,
        input.microphoneId === microphoneOffId,
      );
      this.set({ phase: "error", channelId: s.channelId, error: explanation });
      throw new Error(explanation);
    }
  }
  private append(s: Session, chunk: Chunk) {
    const row = s.row;
    if (!row || s.closed || s.inputFailed) return;
    s.writes = s.writes
      .then(async () => {
        if (s.inputFailed || s.abort.signal.aborted) return;
        if (chunk.startMs + chunk.pcm.length / 16 > 86_400_000)
          throw new Error("Recording reached the 24-hour limit.");
        await appendPart(row, chunk);
        if (this.session === s && !s.closed) {
          const level = activity(chunk.pcm);
          s.heard ??= new Set();
          if (level > 0) s.heard.add(chunk.track);
          const silent =
            row.durationMs >= 10000 &&
            (row.source === "mac" || row.source === "call") &&
            !s.heard.has("app");
          const warning = row.systemAudio
            ? "No system sound yet. Check that audio is playing on this Mac."
            : "No meeting sound yet. Check that your meeting app is sharing audio.";
          this.set({
            elapsedMs: row.durationMs,
            level,
            ...(this.state.phase === "recording" &&
              (!this.state.error || this.state.error === warning) && {
                error: silent ? warning : undefined,
              }),
          });
          s.live?.tick();
        }
      })
      .catch((e) => {
        s.inputFailed = true;
        queueMicrotask(() =>
          this.interrupt(s, safeDeviceError(e, row.microphoneOff), true),
        );
      });
  }
  private stopInput(s: Session) {
    s.closedInput ??=
      s.recorder?.stop().catch(() => {
        if (s.row) s.row.incomplete = true;
      }) ?? Promise.resolve();
    return s.closedInput;
  }
  private interrupt(s: Session, error: string, ended: boolean) {
    if (s.closed || s.stopping || this.session !== s) return;
    if (this.state.phase === "starting") {
      s.startFailure = error;
      return;
    }
    if (s.row) s.row.incomplete = true;
    s.pausedAt = Date.now();
    this.set({
      phase: "paused",
      error,
      incomplete: true,
      cannotResume: ended,
      level: 0,
    });
    // A device error must never be treated as permission to post.
    if (ended) void this.stopInput(s);
    if (s.role === "host") void this.exchange(s, "pause").catch(() => {});
  }
  async pause() {
    const s = this.session;
    if (!s || this.state.phase !== "recording" || s.stopping) return;
    if (s.role !== "remote") {
      try {
        await s.recorder?.pause();
      } catch (e) {
        this.interrupt(s, safeDeviceError(e, s.row?.microphoneOff), true);
        return;
      }
      if (s.closed) return;
      s.pausedAt = Date.now();
      this.set({ phase: "paused", level: 0 });
    }
    if (s.role !== "owner")
      await this.apply(s, await this.exchange(s, "pause"));
  }
  async resume() {
    const s = this.session;
    if (
      !s ||
      this.state.phase !== "paused" ||
      s.stopping ||
      this.state.cannotResume
    )
      return;
    if (s.role === "remote")
      return this.apply(s, await this.exchange(s, "resume"));
    if (s.role === "host") {
      const result = await this.exchange(s, "resume");
      if (result.phase !== "recording") return this.apply(s, result);
    }
    try {
      await s.recorder?.resume();
    } catch (e) {
      if (s.role === "host") await this.exchange(s, "pause").catch(() => {});
      throw e;
    }
    if (s.closed) return;
    // Pauses are not in the media clock. Keep elapsed offsets whenever a
    // wall-clock time would be misleading after resuming.
    if (s.row && s.pausedAt) s.row.recordedAt = undefined;
    this.set({ phase: "recording", error: undefined });
  }
  // A later audio part must not undo a privacy decision. Keep the queue
  // usable for a fresh confirmation or discard after a rejected write.
  private persist(s: Session, write: () => Promise<void>) {
    const saved = s.writes.then(write);
    s.writes = saved.catch(() => {});
    return saved;
  }
  async setPrivate(value: boolean, allowPrivate?: true) {
    const s = this.session;
    if (!s || s.closed || s.stopping || s.discardPending || s.changingPrivacy)
      throw new Error("The recording audience cannot be changed right now.");
    if (this.state.phase === "starting" || (!s.row && s.role !== "remote"))
      throw new Error("Wait for recording to start.");
    if (s.role === "remote" && allowPrivate === true)
      throw new Error("Confirm private processing on the recording Mac.");
    if (
      !value &&
      (s.role !== "owner" || s.recovered) &&
      (s.row?.isPrivate || this.state.isPrivate)
    )
      throw new Error("A linked private recording stays private.");
    s.changingPrivacy = {
      isPrivate: value,
      ready: this.changePrivacy(s, value, allowPrivate),
    };
    try {
      await s.changingPrivacy.ready;
    } finally {
      s.changingPrivacy = undefined;
    }
  }
  private async changePrivacy(s: Session, value: boolean, allowPrivate?: true) {
    const row = s.row;
    const model =
      row?.model &&
      recordingModel(
        value && row.model.scope === "workspace" && allowPrivate === true
          ? { ...row.model, allowPrivate: true }
          : row.model,
        value,
      );
    // A phone may narrow the audience. It cannot approve processing on the Mac.
    if (
      s.role === "remote" ||
      (s.role === "host" && row?.isPrivate !== value)
    ) {
      const result = await this.exchange(s, undefined, value);
      if (result.isPrivate !== value)
        throw new Error("The audience was already confirmed.");
      if (
        !row ||
        ["discarded", "discarding", "declined", "posted"].includes(result.phase)
      )
        return this.apply(s, result);
    }
    if (!row || s.closed) return;
    await this.persist(s, async () => {
      // Stop freezes the audience shown by the picker. If a public save
      // already started, restore privacy while the vault is still recording.
      const keepPrivate = () => s.stopping && row.isPrivate && !value;
      if (s.closed || keepPrivate()) return;
      await saveMeeting({ ...row, isPrivate: value, model });
      if (keepPrivate()) return saveMeeting(row);
      row.isPrivate = value;
      row.model = model;
      if (!s.closed)
        this.set({
          isPrivate: value,
          model,
          awaitingMacConsent: undefined,
          ...(this.state.error === privateConsent && { error: undefined }),
        });
    });
    if (!s.closed && s.role === "host" && row.stopPermit)
      await this.syncConsent(s);
  }
  async discard() {
    const s = this.session;
    if (!s) return;
    if (s.discardPending && s.closed)
      return s.role === "host" ? this.discardHost(s) : this.drop(s);
    if (s.stopping) throw new Error("This transcription is already posting.");
    if (s.role === "owner") return this.drop(s);
    if (s.role === "host" && s.row?.stopPermit) return this.discardHost(s);
    if (s.role === "host") await this.stopInput(s);
    s.discardPending = true;
    try {
      const response = await this.exchange(s, "discard");
      if (response.phase === "discarding" && s.role === "remote") {
        this.set({
          error: "Waiting for your Mac to confirm that recording stopped.",
        });
        for (let i = 0; i < 7 && !s.closed; i++) {
          await new Promise((resolve) => setTimeout(resolve, 450));
          if (s.closed) return;
          const current = await this.exchange(s);
          if (current.phase === "discarded") return this.drop(s);
        }
        if (!s.closed)
          throw new Error("Waiting for your Mac to confirm discard.");
        return;
      }
      if (response.phase === "discarding" && s.role === "host")
        return this.discardHost(s);
      if (response.phase !== "discarded" && response.phase !== "declined")
        throw new Error("This transcription is already posting.");
      return this.drop(s);
    } catch (e) {
      if (s.role === "host") {
        // Hardware is already off. Never queue a failed cancellation for posting.
        await this.drop(s);
        return;
      }
      if (!s.closed)
        this.set({
          error:
            "Discard hasn’t been confirmed. Check the connection to your Mac.",
        });
      throw e;
    }
  }
  private async discardHost(s: Session) {
    await this.drop(s);
    await this.options
      .command(commands.sync, {
        ...identity(this.options),
        rootId: s.id,
        action: "discarded",
      })
      .catch(() => {});
  }
  private async closeInput(s: Session) {
    s.closed = true;
    if (!s.recorder) s.abort.abort();
    clearInterval(s.sync);
    s.live?.stop();
    await s.opening?.catch(() => {});
    await this.stopInput(s);
    await s.writes;
    s.abort.abort();
  }
  // Closing the workspace or losing channel access is never a discard.
  private async closeUnposted(s: Session) {
    try {
      await this.closeInput(s);
      const row = s.row;
      if (!row || s.discardPending) return;
      if (this.disposed) {
        // Native vaults restore an interrupted capture only after rechecking
        // access. An abandoned browser capture cannot be resumed by another tab.
        if (row.key && !hasDeviceVault() && row.durationMs)
          await saveMeeting({ ...row, state: "archived", incomplete: true });
        return;
      }
      if (row.durationMs) await this.publisher.archive(row);
      else await forgetMeeting(row.id, row.scope);
    } finally {
      if (s === this.session) {
        this.session = undefined;
        this.reset();
      }
    }
  }
  private async drop(s: Session) {
    s.discardPending = true;
    s.abort.abort();
    await this.closeInput(s);
    if (s.row) {
      // Persist deletion intent across restarts. Still attempt erasure when a
      // full disk prevents writing the marker. Never acknowledge a failed erase.
      s.row.state = "discarding";
      await saveMeeting(s.row).catch(() => {});
      try {
        await forgetMeeting(s.id, s.row.scope);
      } catch {
        const error =
          "Recording stopped. Couldn’t delete the local copy. Try discarding again.";
        if (this.session === s)
          this.set({
            phase: "paused",
            error,
            cannotResume: true,
            level: 0,
            turns: [],
            channelId: s.channelId,
            rootId: s.id,
            isPrivate: s.row.isPrivate,
          });
        throw new Error(error);
      }
    }
    if (s === this.session) {
      this.session = undefined;
      this.reset();
    }
  }
  async stop() {
    const s = this.session;
    if (!s || s.closed) return;
    if (s.discardPending)
      throw new Error("Wait for the Mac to confirm discard.");
    if (s.role === "remote") {
      if (s.changingPrivacy) await s.changingPrivacy.ready;
      if (s.closed) return;
      this.set({ phase: "stopping", turns: [] });
      try {
        await this.apply(s, await this.exchange(s, "stop"));
      } catch (e) {
        if (this.session === s)
          this.set({ phase: "pending", error: message(e) });
        throw e;
      }
      return;
    }
    await this.finish(s);
  }
  private finish(s: Session) {
    if (s.stopping) return s.stopping;
    const current = this.ending.get(s.row?.privateRootId ?? s.id);
    if (current) return current.ready;
    const privacy = s.changingPrivacy?.ready;
    s.stopping = this.selectOnStop(s, () => this.finalize(s, privacy));
    void this.stopInput(s);
    return s.stopping;
  }
  private async finalize(s: Session, privacy?: Promise<void>) {
    clearInterval(s.sync);
    const row = s.row;
    if (!row) return this.drop(s);
    this.set({ phase: "stopping", turns: [] });
    if (s.role === "host") s.live?.stop();
    const prepared = s.live?.takeForFinal();
    try {
      await Promise.all([this.stopInput(s), privacy]);
    } catch (error) {
      prepared?.dispose();
      s.stopping = undefined;
      this.set({ phase: "paused", cannotResume: true, error: message(error) });
      throw error;
    }
    await s.writes;
    if (s.closed || this.disposed) {
      prepared?.dispose();
      return;
    }
    if ((row.source === "call" || row.source === "mac") && !s.heard?.has("app"))
      row.incomplete = true;
    if (s.role === "host" && !row.stopPermit) {
      try {
        const state = await this.exchange(s, "stop");
        if (state.phase === "discarding") return this.discardHost(s);
        if (state.phase === "discarded") return this.drop(s);
        if (state.phase === "declined") return this.closeUnposted(s);
        if (!state.stopPermit) throw new Error("Confirm Stop on the Mac.");
        if (row.isPrivate && !state.isPrivate)
          throw new Error("The recording must stay private.");
        row.isPrivate = state.isPrivate;
        row.stopPermit = state.stopPermit;
      } catch (e) {
        s.stopping = undefined;
        if (pairExpired(e)) {
          // Expiration is final. A later Stop is a separate, explicit
          // private post and cannot reuse the old pair's publication grant.
          detach(row);
          s.role = "owner";
          s.recovered = true;
          const saved = this.persist(s, () => saveMeeting(row));
          this.set({
            phase: "paused",
            source: "call",
            rootId: row.privateRootId,
            cannotResume: true,
            incomplete: true,
            isPrivate: true,
            error: needsConsent(row) ? privateConsent : lostPair,
          });
          await saved;
          return;
        }
        this.set({
          phase: "paused",
          cannotResume: true,
          error:
            "Reconnect to confirm Stop or discard this recording. Nothing has been posted.",
        });
        throw e;
      }
    }
    if (needsConsent(row)) {
      prepared?.dispose();
      // A remote Stop may already have frozen the audience and the permit.
      // Keep the recording unposted until a local user confirms or discards.
      s.stopping = undefined;
      const saved = this.persist(s, () => saveMeeting(row));
      this.set({
        phase: "paused",
        isPrivate: true,
        cannotResume: true,
        error: privateConsent,
      });
      await saved;
      if (s.role === "host" && !s.closed && !s.stopping && row.stopPermit) {
        this.monitor(s);
        await this.syncConsent(s);
      }
      return;
    }
    s.closed = true;
    this.session = undefined;
    if (!row.durationMs) {
      prepared?.dispose();
      s.abort.abort();
      await forgetMeeting(row.id, row.scope);
      this.set({
        phase: "error",
        error: row.microphoneOff
          ? "No system audio was recorded. Check playback on this Mac and try again."
          : "No audio was recorded. Check the microphone and try again.",
      });
      return;
    }
    try {
      await endRecording(row);
    } catch (e) {
      prepared?.dispose();
      s.abort.abort();
      this.set({
        phase: "error",
        error: safeDeviceError(e, row.microphoneOff),
      });
      throw e;
    }
    if (prepared) this.publisher.holdDecoder(row, prepared);
    else s.abort.abort();
    this.reset();
    // Publication and any subsequent model work belong to the recording,
    // independently of the next capture or draft in the composer.
    void this.publisher.publish(row).catch(() => {});
  }
  async retry(
    rootId?: string,
    confirmModel?: (notice: RecordingConfirmation) => Promise<boolean>,
  ) {
    const id = rootId ?? this.state.rootId;
    if (!id) throw new Error("No recording is waiting to post.");
    if (this.session?.role === "remote" && this.session.id === id) {
      if (this.state.phase !== "pending")
        throw new Error("No recording is waiting to post.");
      return this.stop();
    }
    await this.publisher.retry(id, confirmModel);
  }

  host(name: string) {
    this.stopHost?.();
    this.hostId ??= crypto.randomUUID();
    const hostId = this.hostId;
    const signal = new AbortController();
    let polling = false;
    const poll = async () => {
      if (
        polling ||
        signal.signal.aborted ||
        this.session ||
        this.disposed ||
        this.voice
      )
        return;
      polling = true;
      try {
        const { request } = await this.options.command(
          commands.host,
          { ...identity(this.options), name, hostId },
          signal.signal,
        );
        if (
          !signal.signal.aborted &&
          !this.session &&
          (this.state.request?.id !== request?.id ||
            this.state.request?.isPrivate !== request?.isPrivate)
        )
          this.set({ request });
      } catch {
        if (!this.session && this.state.request)
          this.set({ request: undefined });
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 5500);
    const close = () => {
      clearInterval(timer);
      signal.abort();
    };
    this.stopHost = close;
    return close;
  }
  async accept(options: {
    id: string;
    microphoneId?: string;
    appId: string;
    isPrivate: boolean;
  }) {
    const request = this.state.request;
    if (!request || request.id !== options.id)
      throw new Error("This request expired.");
    const input: StartTranscription = {
      source: "mac",
      channelId: request.channelId,
      isPrivate: options.isPrivate || request.isPrivate,
      microphoneId: options.microphoneId,
      appId: options.appId,
    };
    const s = this.begin(input, request.id);
    await this.startSession(s, input);
  }
  async decline(id: string) {
    if (this.state.request?.id !== id) return;
    await this.options.command(commands.sync, {
      ...identity(this.options),
      rootId: id,
      action: "decline",
    });
    this.set({ request: undefined });
  }
  // A stop permit freezes the audience. Only the recording Mac can signal
  // that it is waiting, and only the server knows which device requested Stop.
  private async syncConsent(s: Session) {
    try {
      await this.apply(s, await this.exchange(s));
    } catch (e) {
      if (s.closed || this.session !== s) return;
      if (accessLost(e)) {
        await this.closeUnposted(s);
        throw new Error("Access changed. Recording has stopped.");
      }
      // Transient failures are retried by the paired heartbeat. A signed
      // permit survives link expiry but there is no longer a waiting phone.
      if (pairExpired(e)) this.endConsentSync(s);
    }
  }
  private endConsentSync(s: Session) {
    clearInterval(s.sync);
    this.set({ awaitingMacConsent: undefined });
  }
  private async exchange(s: Session, action?: Action, privacy?: boolean) {
    const turns = this.state.turns;
    const changed = s.role === "host" && s.sent !== turns;
    const response = await this.options.command(
      commands.sync,
      {
        ...identity(this.options),
        rootId: s.id,
        action,
        since: s.revision,
        isPrivate: privacy ?? this.state.isPrivate,
        ...(s.role === "host" && {
          elapsedMs: s.row?.durationMs,
          cannotResume: this.state.cannotResume,
          ...(s.row?.model &&
            s.row.stopPermit &&
            s.row.isPrivate && {
              awaitingMacConsent:
                this.state.phase === "paused" &&
                !s.discardPending &&
                needsConsent(s.row),
            }),
          ...(s.recovered && { recovering: true as const }),
        }),
        ...(changed && {
          captions: turns.slice(-60).map(({ speaker, ...value }) => ({
            ...value,
            speaker: speaker.id,
          })),
        }),
      },
      AbortSignal.any([s.abort.signal, AbortSignal.timeout(5500)]),
    );
    if (changed) s.sent = turns;
    s.lastSync = Date.now();
    return response;
  }
  private monitor(s: Session) {
    const linked = s.role !== "owner";
    s.sync = setInterval(
      () => {
        if (s.closed || s.stopping || s.syncing || s.changingPrivacy) return;
        s.syncing = true;
        const sync = async () => {
          try {
            if (linked)
              await this.apply(
                s,
                await this.exchange(
                  s,
                  s.discardPending ? "discard" : undefined,
                ),
              );
            else await this.check(s);
          } catch (e) {
            if (s.closed || s.stopping) return;
            if (pairExpired(e) && s.role === "host" && s.row?.stopPermit) {
              this.endConsentSync(s);
            } else if (pairExpired(e) && s.role === "remote") {
              await this.drop(s);
              this.set({
                phase: "error",
                error:
                  "The Mac connection ended. Check the recording on your Mac.",
              });
            } else if (accessLost(e) || (!networkFailure(e) && !linked)) {
              await this.closeUnposted(s);
              this.set({
                phase: "error",
                error: "Access changed. Recording has stopped.",
              });
            } else if (linked && Date.now() - s.lastSync > 15_000) {
              if (s.role === "remote") {
                this.set({
                  error: "Waiting for your Mac to reconnect.",
                  awaitingMacConsent: undefined,
                });
                if (Date.now() - s.lastSync > 90_000) {
                  await this.drop(s);
                  this.set({
                    phase: "error",
                    error:
                      "The Mac connection ended. Check the recording on your Mac.",
                  });
                }
              } else {
                if (this.state.phase === "recording") {
                  try {
                    await s.recorder?.pause();
                    s.pausedAt = Date.now();
                    this.set({
                      phase: "paused",
                      level: 0,
                      error: "Connection lost. Confirm Resume on this Mac.",
                    });
                  } catch (e) {
                    this.interrupt(
                      s,
                      safeDeviceError(e, s.row?.microphoneOff),
                      true,
                    );
                  }
                }
              }
            }
          } finally {
            s.syncing = false;
          }
        };
        void sync().catch(() => {});
      },
      linked ? 1000 : 20_000,
    );
  }
  private async apply(
    s: Session,
    response: z.infer<typeof commands.sync.output>,
  ) {
    if (this.session !== s || s.closed || s.stopping) return;
    if (response.phase === "posted") {
      // A recovered Mac can learn about an already committed root while
      // waiting. Retire its sealed job as well as the phone's control state.
      await this.closeUnposted(s);
      this.changed(s);
      return;
    }
    if (response.phase === "declined" || response.phase === "discarded") {
      if (response.phase === "discarded") await this.drop(s);
      else await this.closeUnposted(s);
      if (response.phase === "declined")
        this.set({
          phase: "error",
          error: "The meeting request was declined on your Mac.",
        });
      return;
    }
    if (response.phase === "discarding") {
      if (s.role === "host") return this.discardHost(s);
      this.set({
        error: "Waiting for your Mac to confirm discard.",
        awaitingMacConsent: undefined,
      });
      return;
    }
    if (response.phase === "requesting") {
      if (s.role === "remote" && response.isPrivate)
        this.set({ isPrivate: true });
      return;
    }
    const waiting =
      response.phase === "stopping" &&
      response.isPrivate &&
      response.awaitingMacConsent === true;
    if (s.role === "remote") {
      let turns = this.state.turns;
      if (response.captions && response.revision > s.revision) {
        const items = response.captions.map(({ id, interim, ...turn }) =>
          caption(turn, id, !!interim),
        );
        const start = items[0]?.startMs ?? 0;
        turns = [...turns.filter((t) => t.endMs <= start), ...items];
        s.revision = response.revision;
      }
      this.set({
        phase: response.phase,
        elapsedMs: response.elapsedMs,
        turns: liveTurns(turns, this.options),
        isPrivate: response.isPrivate,
        cannotResume: response.cannotResume,
        awaitingMacConsent: waiting || undefined,
        error: waiting
          ? undefined
          : response.resumeRequested
            ? "Confirm Resume on your Mac."
            : response.cannotResume
              ? "Audio stopped on the Mac. Post what was captured or discard it."
              : undefined,
      });
      return;
    }
    if (s.role !== "host" || !s.row) return;
    if (s.changingPrivacy) return;
    if (response.phase === "stopping" && !s.recovered && !s.row.stopPermit) {
      // Open the recording Mac's picker before any privacy write or network
      // round trip. The phone may narrow the audience but cannot grant consent.
      if (response.isPrivate) s.row.isPrivate = true;
      if (response.isPrivate === s.row.isPrivate)
        s.row.stopPermit = response.stopPermit;
      return this.finish(s);
    }
    if (response.isPrivate && !s.row.isPrivate) {
      s.row.isPrivate = true;
      this.set({
        isPrivate: true,
        ...(needsConsent(s.row) && { error: privateConsent }),
      });
      const row = s.row;
      await this.persist(s, () => saveMeeting(row));
      if (s.closed || s.stopping || s.changingPrivacy) return;
    }
    if (response.phase === "stopping") {
      // Polling a frozen stop must never simulate the recorder's next Stop.
      if (!s.row.stopPermit && response.isPrivate && response.stopPermit) {
        const row = s.row;
        row.stopPermit = response.stopPermit;
        await this.persist(s, () => saveMeeting(row));
        if (s.closed || s.stopping) return;
        return this.syncConsent(s);
      }
      const awaitingMacConsent = (waiting && needsConsent(s.row)) || undefined;
      if (awaitingMacConsent !== this.state.awaitingMacConsent)
        this.set({ awaitingMacConsent });
      return;
    }
    if (response.phase === "paused" && this.state.phase === "recording") {
      try {
        await s.recorder?.pause();
        s.pausedAt = Date.now();
        this.set({ phase: "paused", level: 0 });
      } catch (e) {
        this.interrupt(s, safeDeviceError(e, s.row.microphoneOff), true);
      }
    }
    if (response.resumeRequested && this.state.phase === "paused")
      this.set({ error: "Choose Resume to continue recording on this Mac." });
  }
  async recordVoice(onStop: (file: File) => void) {
    this.available();
    const pcm: Int16Array[] = [];
    let recorder: Recorder | undefined;
    let ended = false;
    let bytes = 0;
    const end = async (save: boolean) => {
      if (ended) return;
      ended = true;
      try {
        await recorder?.stop();
        if (save && !this.disposed) onStop(voiceFile(pcm));
      } finally {
        pcm.length = 0;
        this.voice = undefined;
      }
    };
    const cancel = () => end(false);
    const finish = () => end(true);
    this.voice = cancel;
    try {
      recorder = await capture(
        { source: "room" },
        (part) => {
          pcm.push(part.pcm);
          bytes += part.pcm.byteLength;
          if (bytes >= 32 * 1024 * 1024) void finish().catch(() => {});
        },
        () => {
          void finish().catch(() => {});
        },
        "attachment",
      );
      if (ended) await recorder.stop();
      return { finish, cancel };
    } catch (e) {
      this.voice = undefined;
      throw new Error(safeDeviceError(e));
    }
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopHost?.();
    this.publisher.dispose();
    this.listeners.clear();
    this.arrivals.clear();
    this.selections.clear();
    this.ending.clear();
    clients.delete(clientKey(this.options));
    if (this.session && !this.session.closed)
      void this.closeUnposted(this.session).catch(() => {});
    void this.voice?.().catch(() => {});
  }
}
