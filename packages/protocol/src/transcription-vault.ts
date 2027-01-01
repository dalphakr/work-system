import {
  type Chunk,
  nativeRecorder,
  type Track,
} from "./transcription-media.ts";
import {
  type TranscriptionModel,
  type TranscriptionSource,
  transcriptionModel,
} from "./transcriptions.ts";

// A crash must not publish a recording before the user actually pressed Stop.
// The key is non-extractable and per recording. Neither keys nor the local
// queue are part of workspace backup, sync, attachment or analytics APIs.
export type LocalMeeting = {
  id: string;
  scope: string;
  channelId: string;
  language: string;
  source: TranscriptionSource;
  // Local recording facts only. Never use them to select inputs for a new start.
  systemAudio?: boolean;
  microphoneOff?: boolean;
  isPrivate: boolean;
  // A queued choice is explicit but still subject to server approval.
  queuedModel?: Readonly<TranscriptionModel>;
  model?: Readonly<TranscriptionModel>;
  // Only versioned recordings may start without a model.
  modelSelectionVersion?: 1;
  durationMs: number;
  recordedAt?: string;
  incomplete: boolean;
  state: "recording" | "discarding" | "pending" | "processing" | "failed";
  expires: number;
  stopPermit?: string;
  // The vault ID remains bound to its encrypted chunks when a Mac link expires.
  privateRootId?: string;
  key?: CryptoKey;
};
type Part = Pick<Chunk, "track" | "startMs"> & {
  id: string;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
};
const day = 24 * 60 * 60 * 1000;
const meetings = "meetings",
  parts = "audio";
const encode = new TextEncoder();

export const privateConsent =
  "Confirm that the workspace model can process this private recording, or discard it.";
export function needsConsent(row: LocalMeeting) {
  return (
    (row.isPrivate || !!row.privateRootId) &&
    row.model?.scope === "workspace" &&
    row.model.allowPrivate !== true
  );
}
export function recordingModel(model: unknown, isPrivate: boolean) {
  const parsed = transcriptionModel.safeParse(model);
  if (!parsed.success) throw new Error("Choose a model for this recording.");
  if (
    isPrivate &&
    parsed.data.scope === "workspace" &&
    parsed.data.allowPrivate !== true
  )
    throw new Error(privateConsent);
  if (!isPrivate && parsed.data.scope === "workspace")
    delete parsed.data.allowPrivate;
  // Do not let the settings object or a subscriber change a running job.
  return Object.freeze(parsed.data);
}

export function newRecordingModel(model: unknown, isPrivate: boolean) {
  const choice = recordingModel(model, isPrivate);
  if (choice.scope === "workspace" && !choice.selectionKey)
    throw new Error("Choose a model for this recording.");
  return choice;
}

function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}
function commit(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(
        tx.error ?? new Error("Could not save this recording on your device."),
      );
  });
}
let connection: Promise<IDBDatabase> | undefined;
function local() {
  if (!connection)
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("work-system-device-transcription", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore(meetings, { keyPath: "id" });
        db.createObjectStore(parts, { keyPath: ["id", "track", "startMs"] });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          connection = undefined;
        };
        db.onclose = () => {
          connection = undefined;
        };
        resolve(db);
      };
      request.onerror = () => {
        connection = undefined;
        reject(request.error);
      };
    });
  return connection;
}

type LocalVaultInput = {
  op: "list" | "save" | "append" | "read" | "forget";
  id?: string;
  meta?: string;
  track?: Track;
  startMs?: number;
  pcm?: string;
  from?: number;
  to?: number;
};
type NativeVault = (
  input: LocalVaultInput & { workspaceId: string; memberId: string },
) => Promise<{ rows?: string[]; chunks?: { startMs: number; pcm: string }[] }>;
export function hasDeviceVault() {
  return (
    typeof (nativeRecorder() as { vault?: NativeVault } | undefined)?.vault ===
    "function"
  );
}
function vault(scope: string) {
  const recorder = nativeRecorder() as { vault?: NativeVault } | undefined;
  if (!recorder?.vault) return;
  const send = recorder.vault.bind(recorder);
  const [workspaceId, memberId] = JSON.parse(scope);
  return (input: LocalVaultInput) => send({ workspaceId, memberId, ...input });
}

function bytesOf(pcm: Int16Array) {
  const raw = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = "";
  for (let i = 0; i < raw.length; i += 8192)
    binary += String.fromCharCode(...raw.subarray(i, i + 8192));
  return btoa(binary);
}

export async function forgetMeeting(id: string, scope: string) {
  const send = vault(scope);
  if (send) {
    await send({ op: "forget", id });
    return;
  }
  const tx = (await local()).transaction([meetings, parts], "readwrite");
  tx.objectStore(meetings).delete(id);
  tx.objectStore(parts).delete(IDBKeyRange.bound([id], [id, []]));
  return commit(tx);
}

// The native vault seals its metadata. Give the browser's model selection,
// consent and audience the same protection as the recording's audio parts.
type Sealed = Pick<LocalMeeting, "id" | "scope" | "expires"> & {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
};
function metadataEnvelope(
  row: Pick<Sealed, "id" | "scope" | "expires" | "iv">,
) {
  return {
    name: "AES-GCM",
    iv: row.iv,
    additionalData: encode.encode(
      JSON.stringify(["meta", row.scope, row.id, row.expires]),
    ),
  };
}
async function sealMetadata(row: LocalMeeting): Promise<Sealed> {
  const { id, scope, expires, key, ...metadata } = row;
  if (!key) throw new Error("Open the original recording device to continue.");
  const header = {
    id,
    scope,
    expires,
    key,
    iv: crypto.getRandomValues(new Uint8Array(12)),
  };
  const data = await crypto.subtle.encrypt(
    metadataEnvelope(header),
    key,
    encode.encode(JSON.stringify(metadata)),
  );
  return { ...header, data };
}
async function readMetadata(row: Sealed): Promise<LocalMeeting> {
  const { id, scope, expires, key } = row;
  const plain = await crypto.subtle.decrypt(
    metadataEnvelope(row),
    key,
    row.data,
  );
  return {
    ...JSON.parse(new TextDecoder().decode(plain)),
    id,
    scope,
    expires,
    key,
  };
}
export async function savedMeetings(scope: string): Promise<LocalMeeting[]> {
  const send = vault(scope);
  const rows: (LocalMeeting | Sealed)[] = send
    ? ((await send({ op: "list" })).rows ?? []).map((s) => JSON.parse(s))
    : await result(
        (await local()).transaction(meetings).objectStore(meetings).getAll(),
      );
  const now = Date.now();
  const saved: LocalMeeting[] = [];
  for (const entry of rows) {
    if (entry.scope !== scope) continue;
    if (entry.expires <= now) {
      await forgetMeeting(entry.id, scope);
      continue;
    }
    // Never treat unsealed browser metadata as consent.
    if (!send && !("data" in entry)) continue;
    const row = "data" in entry ? await readMetadata(entry) : entry;
    if (row.state !== "discarding") {
      if (row.model === undefined) {
        if (row.modelSelectionVersion !== 1) continue;
        if (row.queuedModel !== undefined) {
          if (row.state === "recording") continue;
          try {
            row.queuedModel = newRecordingModel(
              row.queuedModel,
              row.isPrivate || !!row.privateRootId,
            );
          } catch {
            continue;
          }
        }
      } else {
        if (row.queuedModel !== undefined) continue;
        const model = transcriptionModel.safeParse(row.model);
        if (!model.success) continue;
        row.model = Object.freeze(model.data);
      }
    }
    saved.push(row);
  }
  return saved.sort((a, b) => a.expires - b.expires);
}
// The Mac vault has a fixed metadata allowlist. It already seals each
// chunk with its track. Do not persist device choices as new vault keys.
function nativeMetadata(row: LocalMeeting) {
  const { systemAudio, microphoneOff, ...metadata } = row;
  return JSON.stringify(metadata);
}

export async function saveMeeting(row: LocalMeeting) {
  const send = vault(row.scope);
  if (send) {
    await send({ op: "save", id: row.id, meta: nativeMetadata(row) });
    return;
  }
  const sealed = await sealMetadata(row);
  const tx = (await local()).transaction(meetings, "readwrite");
  tx.objectStore(meetings).put(sealed);
  return commit(tx);
}
export async function openMeeting(
  input: Pick<
    LocalMeeting,
    | "id"
    | "scope"
    | "channelId"
    | "language"
    | "source"
    | "isPrivate"
    | "systemAudio"
    | "microphoneOff"
  >,
): Promise<LocalMeeting> {
  const { id, scope, channelId, language, source, isPrivate } = input;
  const initial = {
    id,
    scope,
    channelId,
    language,
    source,
    ...(input.systemAudio && { systemAudio: true }),
    ...(input.microphoneOff && { microphoneOff: true }),
    isPrivate,
    modelSelectionVersion: 1 as const,
    durationMs: 0,
    incomplete: false,
    state: "recording" as const,
    expires: Date.now() + day,
  };
  if (vault(input.scope)) {
    await saveMeeting(initial);
    return initial;
  }
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const row: LocalMeeting = { ...initial, key };
  const sealed = await sealMetadata(row);
  const tx = (await local()).transaction(meetings, "readwrite");
  tx.objectStore(meetings).add(sealed);
  await commit(tx);
  return row;
}

const envelope = (
  row: LocalMeeting,
  track: Track,
  startMs: number,
  iv: Uint8Array<ArrayBuffer>,
) => ({
  name: "AES-GCM",
  iv,
  additionalData: encode.encode(
    JSON.stringify([row.scope, row.channelId, row.id, track, startMs]),
  ),
});
export async function appendPart(
  row: LocalMeeting,
  { track, pcm, startMs }: Chunk,
) {
  if (row.microphoneOff && track === "mic")
    throw new Error("This recording does not include microphone audio.");
  const durationMs = Math.max(
    row.durationMs,
    Math.ceil(startMs + pcm.length / 16),
  );
  const send = vault(row.scope);
  if (send)
    await send({
      op: "append",
      id: row.id,
      track,
      startMs,
      pcm: bytesOf(pcm),
      meta: nativeMetadata({ ...row, durationMs }),
    });
  else {
    if (!row.key)
      throw new Error("Open the original recording device to continue.");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      envelope(row, track, startMs, iv),
      row.key,
      pcm.slice().buffer,
    );
    const sealed = await sealMetadata({ ...row, durationMs });
    const tx = (await local()).transaction([meetings, parts], "readwrite");
    tx.objectStore(parts).add({
      id: row.id,
      track,
      startMs,
      iv,
      data,
    } satisfies Part);
    tx.objectStore(meetings).put(sealed);
    await commit(tx);
  }
  row.durationMs = durationMs;
}
export async function readClip(
  row: LocalMeeting,
  track: Track,
  from: number,
  to: number,
) {
  const send = vault(row.scope);
  const lower = Math.max(0, from - 4000);
  // Older or interrupted calls may have only one actual track. Pad gaps
  // within a clip, but never create audio for an absent call input.
  const length = (to - from) * 16;
  let pcm: Int16Array | undefined;
  function add(startMs: number, raw: Int16Array) {
    const offset = (startMs - from) * 16;
    if (offset + raw.length <= 0 || offset >= length || !raw.length) return;
    pcm ??= new Int16Array(length);
    pcm.set(
      raw.subarray(
        Math.max(0, -offset),
        Math.min(raw.length, pcm.length - offset),
      ),
      Math.max(0, offset),
    );
  }
  if (send) {
    const { chunks } = await send({
      op: "read",
      id: row.id,
      track,
      from: lower,
      to,
    });
    for (const part of chunks ?? []) {
      const bytes = Uint8Array.from(atob(part.pcm), (b) => b.charCodeAt(0));
      add(part.startMs, new Int16Array(bytes.buffer));
    }
  } else {
    if (!row.key)
      throw new Error("Open the original recording device to continue.");
    const tx = (await local()).transaction(parts);
    const range = IDBKeyRange.bound(
      [row.id, track, lower],
      [row.id, track, to],
      false,
      true,
    );
    const chunks: Part[] = await result(tx.objectStore(parts).getAll(range));
    for (const part of chunks) {
      add(
        part.startMs,
        new Int16Array(
          await crypto.subtle.decrypt(
            envelope(row, track, part.startMs, part.iv),
            row.key,
            part.data,
          ),
        ),
      );
    }
  }
  return (
    pcm ??
    (row.source === "call" || row.source === "mac"
      ? undefined
      : new Int16Array(length))
  );
}
export function endRecording(row: LocalMeeting) {
  if (row.model)
    recordingModel(row.model, row.isPrivate || !!row.privateRootId);
  row.state = "pending";
  return saveMeeting(row);
}
