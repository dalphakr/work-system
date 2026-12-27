// The WebView can defer flushing localStorage until after Android kills the
// process. Keep a draft and its pending message IDs in the same transaction.
const name = "work-system-mobile-drafts";
const bucket = "conversations";
const legacy = "ws-mobile:1:";
const errors = new Set<string>();
const listeners = new Set<() => void>();
let database: IDBDatabase | undefined;
let initializing: Promise<void> | undefined;
const revision = new Map<string, number>();
let sequence = 0;

function complete(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Draft storage is unavailable."));
  });
}

function write(db: IDBDatabase) {
  return db.transaction(bucket, "readwrite", { durability: "strict" });
}

function legacyKeys() {
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(legacy)) keys.push(key);
    }
  } catch {}
  return keys;
}

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(bucket);
      for (const key of legacyKeys()) {
        const value = localStorage.getItem(key);
        if (value) store.put(value, key.slice(legacy.length));
      }
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error("The local draft store is busy."));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

async function restore(load: (key: string, serialized: string) => void) {
  let db: IDBDatabase | undefined;
  try {
    db = await open();
    const tx = db.transaction(bucket, "readonly");
    const done = complete(tx);
    const store = tx.objectStore(bucket);
    const keys = store.getAllKeys();
    const records = store.getAll();
    await done;
    database = db;
    for (const [i, key] of keys.result.entries()) {
      const record: unknown = records.result[i];
      if (typeof key === "string" && typeof record === "string")
        load(key, record);
    }
    db.onversionchange = () => db?.close();
    // Only clean up the previous format after the import transaction and
    // recovery have both completed. Never restore it on top of newer data.
    try {
      for (const key of legacyKeys()) localStorage.removeItem(key);
    } catch {}
  } catch {
    db?.close();
    database = undefined;
    // Same-origin storage remains available on engines without IndexedDB.
    for (const key of legacyKeys()) {
      const value = localStorage.getItem(key);
      if (value) load(key.slice(legacy.length), value);
    }
  }
}

export function prepareDraftStorage(
  load: (key: string, serialized: string) => void,
) {
  initializing ??= restore(load);
  return initializing;
}

export function hasStorageError(key: string) {
  return errors.has(key);
}
export function watchStorage(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function notify(key: string, failed: boolean) {
  if (failed === errors.has(key)) return;
  if (failed) errors.add(key);
  else errors.delete(key);
  for (const listener of listeners) listener();
}

export function persistDraft(key: string, serialized: string | null) {
  try {
    if (!database) {
      if (serialized === null) localStorage.removeItem(legacy + key);
      else localStorage.setItem(legacy + key, serialized);
      notify(key, false);
      return true;
    }
    const tx = write(database);
    const store = tx.objectStore(bucket);
    if (serialized === null) store.delete(key);
    else store.put(serialized, key);
    const current = ++sequence;
    revision.set(key, current);
    const settled = (failed: boolean) => {
      if (revision.get(key) !== current) return;
      revision.delete(key);
      notify(key, failed);
    };
    void complete(tx).then(
      () => settled(false),
      () => settled(true),
    );
    return true;
  } catch {
    revision.delete(key);
    notify(key, true);
    return false;
  }
}

export async function eraseDraftStorage() {
  revision.clear();
  errors.clear();
  try {
    for (const key of legacyKeys()) localStorage.removeItem(key);
  } catch {}
  if (!database) return;
  try {
    const tx = write(database);
    tx.objectStore(bucket).clear();
    await complete(tx);
  } catch {
    database.close();
    database = undefined;
    initializing = undefined;
    try {
      indexedDB.deleteDatabase(name);
    } catch {}
  }
}
