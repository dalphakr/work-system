import type {
  CaptureDevices,
  TranscriptionOptions,
} from "./transcription-client.ts";

export type Track = "mic" | "app";
export type Chunk = { track: Track; startMs: number; pcm: Int16Array };
export const sampleRate = 16_000;
export const systemAudioId = "system-audio";
export const microphoneOffId = "off";
type SpeechNative = {
  prepareSpeech(language: string): Promise<boolean>;
  recognize(input: {
    language: string;
    pcm: string;
    final: boolean;
  }): Promise<
    { startMs: number; endMs: number; text: string; uncertain?: boolean }[]
  >;
};
export type NativeRecorder = SpeechNative & {
  devices(): Promise<CaptureDevices>;
  start(input: {
    id: string;
    source: "room" | "call";
    microphoneId?: string;
    appId?: string;
  }): Promise<void>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  settings(): Promise<void>;
};
export const nativeRecorder = () =>
  (
    globalThis as typeof globalThis & {
      workSystemTranscription?: NativeRecorder;
    }
  ).workSystemTranscription;
export interface Recorder {
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
}
export async function discover(
  platform?: TranscriptionOptions["platform"],
): Promise<CaptureDevices> {
  const native = nativeRecorder();
  if (native) {
    // A caller may automatically choose the only app or first microphone.
    // Neither reserved option can ever be a device in those lists.
    const { apps, microphones, systemAudio, ...devices } =
      await native.devices();
    return {
      ...devices,
      apps: apps.filter(({ id }) => id !== systemAudioId),
      microphones: microphones.filter(({ id }) => id !== microphoneOffId),
      ...((platform === undefined || platform === "mac") &&
        typeof systemAudio === "boolean" && { systemAudio }),
    };
  }
  const media = navigator.mediaDevices;
  const list = (await media?.enumerateDevices().catch(() => [])) ?? [];
  const microphones = list
    .filter(
      (d) =>
        d.kind === "audioinput" && d.deviceId && d.deviceId !== microphoneOffId,
    )
    .map((d, i) => ({
      id: d.deviceId,
      name: d.label || `Microphone ${i + 1}`,
    }));
  const allowed = await navigator.permissions
    ?.query({ name: "microphone" as PermissionName })
    .catch(() => undefined);
  return {
    microphones: microphones.length
      ? microphones
      : [{ id: "default", name: "Default microphone" }],
    apps:
      typeof media?.getDisplayMedia === "function"
        ? [{ id: "tab", name: "Choose a tab with audio" }]
        : [],
    permission:
      allowed?.state === "denied"
        ? "denied"
        : allowed?.state === "granted"
          ? "granted"
          : "unknown",
  };
}

type DeviceInput = {
  source: "room" | "call";
  microphoneId?: string;
  appId?: string;
};
type Sink = (chunk: Chunk) => void;
type Interrupted = (message: string, ended: boolean) => void;
export async function systemAudioHost() {
  const native = nativeRecorder();
  if (!native || (await native.devices()).systemAudio !== true)
    throw new Error("System audio recording is unavailable on this Mac.");
  return native;
}
export async function capture(
  input: DeviceInput,
  write: Sink,
  interrupted: Interrupted,
  purpose: "transcription" | "attachment" = "transcription",
  systemHost?: NativeRecorder,
): Promise<Recorder> {
  const native = nativeRecorder();
  const system = input.appId === systemAudioId;
  const microphoneOff = input.microphoneId === microphoneOffId;
  if (microphoneOff && !system)
    throw new Error("Choose a microphone for this recording.");
  if (
    system &&
    (!native ||
      native !== systemHost ||
      input.source !== "call" ||
      purpose !== "transcription")
  )
    throw new Error("Choose system audio on the recording Mac.");
  if (!native) return webCapture(input, write, interrupted, purpose);
  const id = crypto.randomUUID();
  let ended = false;
  function listen(event: Event) {
    const d = (event as CustomEvent).detail;
    if (ended || d?.id !== id) return;
    if (d.type === "audio") {
      try {
        if (
          (!(d.track === "mic" && !microphoneOff) &&
            !(d.track === "app" && input.source === "call")) ||
          !Number.isSafeInteger(d.startMs) ||
          d.startMs < 0 ||
          d.startMs > 86_400_000 ||
          typeof d.pcm !== "string" ||
          d.pcm.length > 43_000
        )
          throw new Error();
        const bytes = Uint8Array.from(atob(d.pcm), (ch) => ch.charCodeAt(0));
        if (bytes.length % 2 || !bytes.length) throw new Error();
        write({
          track: d.track,
          startMs: d.startMs,
          pcm: new Int16Array(bytes.buffer),
        });
      } catch {
        interrupted("An audio segment could not be read.", true);
      }
    } else if (["error", "interrupted", "ended"].includes(d.type)) {
      interrupted(
        d.message || "Recording stopped on this device.",
        d.type !== "interrupted",
      );
    }
  }
  window.addEventListener("work-system-transcription", listen);
  const stop = async () => {
    if (ended) return;
    try {
      await native.stop(id);
    } finally {
      ended = true;
      window.removeEventListener("work-system-transcription", listen);
    }
  };
  try {
    await native.start({ ...input, id });
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  }
  return {
    pause: () => native.pause(id),
    resume: () => native.resume(id),
    stop,
  };
}

export function microphoneConstraints(
  input: DeviceInput,
  purpose: "transcription" | "attachment",
): MediaTrackConstraints {
  // Speech enhancement for a close microphone can erase the person across
  // the table. Keep the browser's call echo cancellation for calls and clips.
  const room = input.source === "room" && purpose === "transcription";
  return {
    channelCount: 1,
    echoCancellation: !room,
    ...(room && { noiseSuppression: false, autoGainControl: false }),
    ...(input.microphoneId &&
      input.microphoneId !== "default" && {
        deviceId: { exact: input.microphoneId },
      }),
  };
}

async function webCapture(
  input: DeviceInput,
  write: Sink,
  interrupted: Interrupted,
  purpose: "transcription" | "attachment",
): Promise<Recorder> {
  const devices = navigator.mediaDevices;
  if (!devices?.getUserMedia)
    throw new Error("Allow microphone access on this device.");
  const streams: { source: MediaStream; track: Track }[] = [];
  const processors: AudioWorkletNode[] = [];
  const context = new AudioContext({ sampleRate });
  let closed = false;
  const cleanup = async () => {
    closed = true;
    for (const { source } of streams)
      for (const track of source.getTracks()) track.stop();
    for (const node of processors) {
      node.port.close();
      node.disconnect();
    }
    await context.close();
  };
  const control = async (action: "pause" | "resume" | "stop") => {
    if (closed) return;
    const resume = action === "resume";
    for (const { source } of streams)
      for (const track of source.getAudioTracks()) track.enabled = resume;
    if (resume) await context.resume();
    await Promise.all(
      processors.map(
        (n) =>
          new Promise<void>((resolve, reject) => {
            const finish = (failure?: Error) => {
              clearTimeout(timeout);
              n.port.removeEventListener("message", onMessage);
              if (failure) reject(failure);
              else resolve();
            };
            const timeout = setTimeout(
              () => finish(new Error("The audio input stopped responding.")),
              1500,
            );
            const onMessage = (e: MessageEvent) => {
              if (e.data === action) finish();
            };
            n.port.addEventListener("message", onMessage);
            n.port.postMessage(action);
          }),
      ),
    );
  };
  let disconnected = false;
  let started = false;
  function watch(source: MediaStream, kind: Track) {
    for (const t of source.getAudioTracks()) {
      t.addEventListener(
        "ended",
        () => {
          disconnected = true;
          if (started && !closed)
            interrupted(
              kind === "app"
                ? "The meeting audio ended."
                : "The microphone disconnected.",
              true,
            );
        },
        { once: true },
      );
    }
  }
  try {
    if (input.source === "call") {
      const source = await devices.getDisplayMedia({
        audio: true,
        video: { displaySurface: "browser" },
        systemAudio: "exclude",
      } as DisplayMediaStreamOptions);
      streams.push({ source, track: "app" });
      watch(source, "app");
      if (
        source.getVideoTracks()[0]?.getSettings().displaySurface !==
          "browser" ||
        !source.getAudioTracks().length
      )
        throw new Error("Choose only the meeting tab and enable tab audio.");
      // Discard video immediately. Only the audio track enters the graph.
      for (const video of source.getVideoTracks()) video.stop();
    }
    const source = await devices.getUserMedia({
      audio: microphoneConstraints(input, purpose),
    });
    streams.push({ source, track: "mic" });
    watch(source, "mic");
    await context.resume();
    await context.audioWorklet.addModule(
      new URL("./transcription-processor.js?no-inline", import.meta.url),
    );
    for (const { source, track } of streams) {
      let samples = 0;
      const node = new AudioWorkletNode(context, "meeting-input", {
        channelCount: 1,
        channelCountMode: "explicit",
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      processors.push(node);
      node.port.onmessage = ({ data }) => {
        if (!(data instanceof Int16Array) || closed) return;
        write({ track, startMs: Math.round(samples / 16), pcm: data });
        samples += data.length;
      };
      const lost = () => {
        if (!closed)
          interrupted(
            track === "app"
              ? "The meeting audio ended."
              : "The microphone disconnected.",
            true,
          );
      };

      node.onprocessorerror = lost;
      context.createMediaStreamSource(source).connect(node);
      node.connect(context.destination);
    }
    if (
      disconnected ||
      streams.some(
        ({ source }) =>
          !source.getAudioTracks().some((t) => t.readyState === "live"),
      )
    )
      throw new Error(
        "An audio source stopped. Choose the microphone and tab again.",
      );
    started = true;
    return {
      pause: () => control("pause"),
      resume: () => control("resume"),
      stop: async () => {
        if (closed) return;
        try {
          await control("stop");
        } finally {
          await cleanup();
        }
      },
    };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

// Decode in the local WebView. The file and its filename never enter a command.
export async function importAudio(
  file: File,
  signal: AbortSignal,
  write: (chunk: Chunk) => Promise<void>,
) {
  if (!file.size || file.size > 512 * 1024 ** 2)
    throw new Error("Choose a non-empty audio file up to 512 MB.");
  const decoder = new OfflineAudioContext(1, 1, sampleRate);
  const audio = await decoder.decodeAudioData(await file.arrayBuffer());
  signal.throwIfAborted();
  if (!audio.length || audio.duration > 86_400)
    throw new Error("Choose a recording up to 24 hours long.");
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) =>
    audio.getChannelData(i),
  );
  for (let offset = 0; offset < audio.length; offset += sampleRate * 4) {
    signal.throwIfAborted();
    const pcm = new Int16Array(Math.min(audio.length - offset, sampleRate * 4));
    for (let i = 0; i < pcm.length; i++) {
      let value = 0;
      for (const channel of channels) value += channel[offset + i] ?? 0;
      pcm[i] = Math.max(
        -32768,
        Math.min(32767, Math.round((value * 32768) / channels.length)),
      );
    }
    await write({ track: "mic", startMs: offset / 16, pcm });
  }
}

export function voiceFile(pcm: Int16Array[]) {
  const bytes = pcm.reduce((size, p) => size + p.byteLength, 0);
  if (!bytes) throw new Error("Record a voice message first.");
  const header = new ArrayBuffer(44),
    d = new DataView(header);
  for (const [i, tag] of [
    [0, "RIFF"],
    [8, "WAVEfmt "],
    [36, "data"],
  ] as const)
    for (let j = 0; j < tag.length; j++) d.setUint8(i + j, tag.charCodeAt(j));
  d.setUint32(4, 36 + bytes, true);
  d.setUint32(16, 16, true);
  d.setUint16(20, 1, true);
  d.setUint16(22, 1, true);
  d.setUint32(24, sampleRate, true);
  d.setUint32(28, sampleRate * 2, true);
  d.setUint16(32, 2, true);
  d.setUint16(34, 16, true);
  d.setUint32(40, bytes, true);
  return new File(
    [header, ...pcm.map((p) => p.slice().buffer)],
    "Voice message.wav",
    { type: "audio/wav" },
  );
}
