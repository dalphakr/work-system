import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

const MiB = 1024 * 1024;
const memoryLimit = 128 * MiB;
const diskLimit = 256 * MiB;
const cacheName = "work-system-static-editors-v1";

export type Editor = { text: string; sha256: string; size: number };

async function digest(bytes: Uint8Array<ArrayBuffer>) {
  if (globalThis.crypto?.subtle)
    return bytesToHex(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    );
  return bytesToHex(sha256(bytes));
}

export async function fingerprint(text: string): Promise<Editor> {
  const bytes = new TextEncoder().encode(text);
  return { text, size: bytes.length, sha256: await digest(bytes) };
}

// WebKit can discard Cache Storage on navigation. IndexedDB keeps the body
// and the eviction index in the same transaction. Keys disclose no identities.
function address(key: string) {
  return bytesToHex(sha256(new TextEncoder().encode(key)));
}

function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(cacheName, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore("editors", {
        keyPath: "id",
      });
      store.createIndex("age", ["time", "id", "size"]);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function load(key: string) {
  const db = await database();
  try {
    const row = await new Promise<
      { text?: unknown; size?: unknown } | undefined
    >((resolve, reject) => {
      const request = db
        .transaction("editors")
        .objectStore("editors")
        .get(address(key));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (
      typeof row?.text !== "string" ||
      !row.text ||
      row.text.length > memoryLimit
    )
      return;
    // The disk and its metadata are untrusted. Offer only the digest of the
    // actual body. The host must confirm it in a new authorized response.
    const editor = await fingerprint(row.text);
    if (editor.size === row.size && editor.size <= memoryLimit) return editor;
  } finally {
    db.close();
  }
}

async function save(key: string, editor: Editor) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("editors", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      const store = transaction.objectStore("editors");
      const id = address(key);
      // Only read keys while trimming the budget across accounts and tabs.
      const scan = store.index("age").openKeyCursor(null, "prev");
      let total = editor.size;
      let count = 1;
      scan.onsuccess = () => {
        const cursor = scan.result;
        if (!cursor) {
          store.put({
            id,
            time: Date.now(),
            text: editor.text,
            size: editor.size,
          });
          return;
        }
        if (cursor.primaryKey !== id) {
          const size: unknown = Array.isArray(cursor.key)
            ? cursor.key[2]
            : undefined;
          if (
            typeof size !== "number" ||
            !Number.isSafeInteger(size) ||
            size <= 0 ||
            total + size > diskLimit ||
            count >= 32
          ) {
            store.delete(cursor.primaryKey);
          } else {
            total += size;
            count++;
          }
        }
        cursor.continue();
      };
    });
  } finally {
    db.close();
  }
}

export class EditorStorage {
  private readonly memory = new Map<string, Editor>();
  private size = 0;

  keep(key: string, editor: Editor, persist: boolean) {
    if (!editor.size || editor.size > memoryLimit) return;
    this.size -= this.memory.get(key)?.size ?? 0;
    this.memory.delete(key);
    this.memory.set(key, editor);
    this.size += editor.size;
    for (const [name, old] of this.memory) {
      if (this.size <= memoryLimit && this.memory.size <= 32) break;
      this.size -= old.size;
      this.memory.delete(name);
    }
    if (persist) void save(key, editor).catch(() => {});
  }

  async get(key: string) {
    const hit = this.memory.get(key);
    if (hit) return hit;
    let timeout: ReturnType<typeof globalThis.setTimeout> | number | undefined;
    try {
      return await Promise.race([
        load(key),
        new Promise<undefined>((resolve) => {
          timeout = globalThis.setTimeout(resolve, 1500);
        }),
      ]);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timeout);
    }
  }
}
