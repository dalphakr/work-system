import {
  type Chunk,
  nativeRecorder,
  type Track,
} from "./transcription-media.ts";
import type { TranscriptionSource } from "./transcriptions.ts";

// A crash must not publish a recording before the user actually pressed Stop.
// The key is non-extractable and per recording. Neither keys nor the local
// queue are part of workspace backup, sync, attachment or analytics APIs.
export type LocalMeeting = {
  id: string;
  scope: string;
  channelId: string;
  language: string;
  source: TranscriptionSource;
  isPrivate: boolean;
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
export async function savedMeetings(scope: string): Promise<LocalMeeting[]> {
  const send = vault(scope);
  const rows: LocalMeeting[] = send
    ? ((await send({ op: "list" })).rows ?? []).map(
        (s) => JSON.parse(s) as LocalMeeting,
      )
    : await result(
        (await local()).transaction(meetings).objectStore(meetings).getAll(),
      );
  const now = Date.now();
  for (const row of rows)
    if (row.expires <= now && row.scope === scope)
      await forgetMeeting(row.id, row.scope);
  return rows
    .filter((row) => row.scope === scope && row.expires > now)
    .sort((a, b) => a.expires - b.expires);
}
export async function saveMeeting(row: LocalMeeting) {
  const send = vault(row.scope);
  if (send) {
    await send({ op: "save", id: row.id, meta: JSON.stringify(row) });
    return;
  }
  const tx = (await local()).transaction(meetings, "readwrite");
  tx.objectStore(meetings).put(row);
  return commit(tx);
}
export async function openMeeting(
  input: Omit<
    LocalMeeting,
    "expires" | "key" | "durationMs" | "state" | "incomplete"
  >,
): Promise<LocalMeeting> {
  if (vault(input.scope)) {
    const row: LocalMeeting = {
      ...input,
      durationMs: 0,
      incomplete: false,
      state: "recording",
      expires: Date.now() + day,
    };
    await saveMeeting(row);
    return row;
  }
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const row: LocalMeeting = {
    ...input,
    durationMs: 0,
    incomplete: false,
    state: "recording",
    expires: Date.now() + day,
    key,
  };
  const tx = (await local()).transaction(meetings, "readwrite");
  tx.objectStore(meetings).add(row);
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
      meta: JSON.stringify({ ...row, durationMs }),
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
    const tx = (await local()).transaction([meetings, parts], "readwrite");
    tx.objectStore(parts).add({
      id: row.id,
      track,
      startMs,
      iv,
      data,
    } satisfies Part);
    tx.objectStore(meetings).put({ ...row, durationMs });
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
  const pcm = new Int16Array((to - from) * 16);
  function add(startMs: number, raw: Int16Array) {
    const offset = (startMs - from) * 16;
    if (offset + raw.length <= 0) return;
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
  return pcm;
}
export function endRecording(row: LocalMeeting) {
  row.state = "pending";
  return saveMeeting(row);
}
