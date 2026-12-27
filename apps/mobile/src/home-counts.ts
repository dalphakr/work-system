import type { Session, Workspace } from "./api";

export type HomeCounts = {
  workspace: number;
  projects: (number | null)[];
};

const prefix = "ws-mobile:home-rows:1:";
type Registration = Pick<Workspace, "origin" | "lifetime" | "platform">;
type Owner = {
  signal: AbortSignal;
  key?: string;
  counts?: HomeCounts;
};
let owner: Owner | undefined;

function readCounts(raw: string | null): HomeCounts | undefined {
  if (!raw) return;
  const value: unknown = JSON.parse(raw);
  if (
    !value ||
    typeof value !== "object" ||
    !("workspace" in value) ||
    typeof value.workspace !== "number" ||
    !Number.isSafeInteger(value.workspace) ||
    value.workspace < 0 ||
    !("projects" in value) ||
    !Array.isArray(value.projects)
  )
    return;
  // Never expand a corrupt stored number into an unbounded DOM allocation.
  let rows = value.workspace + value.projects.length;
  for (const count of value.projects) {
    if (count === null) continue;
    if (!Number.isSafeInteger(count) || count < 1) return;
    rows += count;
  }
  if (rows > 10000) return;
  return { workspace: value.workspace, projects: value.projects };
}

function removeOtherCounts(keep?: string) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix) && key !== keep) localStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable. A different registration cannot read the old slot.
  }
}

// Android may terminate its WebView before a localStorage change reaches
// disk. Keep one counts-only record, committed independently of chat drafts.
const storeName = "rows";
let opening: Promise<IDBDatabase | undefined> | undefined;

function storage() {
  if (typeof indexedDB === "undefined") return;
  opening ??= new Promise<IDBDatabase | undefined>((resolve) => {
    const request = indexedDB.open("work-system-mobile-home", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = request.onblocked = () => resolve(undefined);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = db.onclose = () => {
        db.close();
        opening = undefined;
      };
      resolve(db);
    };
  }).catch(() => undefined);
  return opening;
}

async function restoreCounts(current: Owner, key: string) {
  const db = await storage();
  if (current !== owner) return;
  if (!db) {
    removeOtherCounts(key);
    return readCounts(localStorage.getItem(key));
  }
  removeOtherCounts();
  return new Promise<HomeCounts | undefined>((resolve, reject) => {
    const store = db.transaction(storeName, "readwrite").objectStore(storeName);
    const read = store.get(key);
    read.onsuccess = () => {
      // There is at most one record. Never reuse a prior account's shape.
      let counts: HomeCounts | undefined;
      try {
        if (typeof read.result === "string") counts = readCounts(read.result);
      } catch {
        // Treat damaged shape data like a first visit.
      }
      if (!counts) store.clear();
      resolve(counts);
    };
    read.onerror = () => reject(read.error);
  });
}

async function persistCounts(current?: Owner) {
  const key = current?.key;
  try {
    const wait = storage();
    const db = wait && (await wait);
    if (current && owner !== current) return;
    if (!db) {
      if (key && current?.counts)
        localStorage.setItem(key, JSON.stringify(current.counts));
      return;
    }
    const tx = db.transaction(storeName, "readwrite", { durability: "strict" });
    const rows = tx.objectStore(storeName);
    if (key && current?.counts) rows.put(JSON.stringify(current.counts), key);
    else rows.clear();
  } catch {
    // Unavailable device storage must not affect a signed-in workspace.
  }
}

export function clearHomeCounts() {
  owner = undefined;
  removeOtherCounts();
  void persistCounts();
}

// Only a verified registration may restore a shape. The storage key scopes
// counts without persisting an origin, member ID or workspace ID in clear text.
export async function activateHomeCounts(
  api: Registration,
  me: {
    member: Pick<Session["member"], "id">;
    workspace: Pick<Session["workspace"], "id">;
  },
  appleKey?: () => Promise<string>,
) {
  const { signal } = api.lifetime;
  if (signal.aborted) return;
  const current: Owner = { signal };
  owner = current;
  signal.addEventListener(
    "abort",
    () => {
      if (owner === current) clearHomeCounts();
    },
    { once: true },
  );
  try {
    // WebKit can withhold SubtleCrypto on the app's custom URL scheme.
    // Both paths derive only a storage namespace, never an access token.
    const key =
      api.platform === "ios" && appleKey
        ? await appleKey()
        : Array.from(
            new Uint8Array(
              await crypto.subtle.digest(
                "SHA-256",
                new TextEncoder().encode(
                  JSON.stringify([api.origin, me.workspace.id, me.member.id]),
                ),
              ),
            ),
            (byte) => byte.toString(16).padStart(2, "0"),
          ).join("");
    if (owner !== current || !/^[a-f0-9]{64}$/.test(key)) return;
    current.key = prefix + key;
    const counts = await restoreCounts(current, current.key);
    if (owner === current) current.counts = counts;
  } catch {
    if (owner === current) removeOtherCounts();
  }
}

export function homeCounts(api: Registration) {
  return owner?.signal === api.lifetime.signal ? owner.counts : undefined;
}

export function rememberHomeCounts(api: Registration, counts: HomeCounts) {
  if (!owner || owner.signal !== api.lifetime.signal) return;
  const previous = owner.counts;
  if (
    previous &&
    previous.workspace === counts.workspace &&
    previous.projects.length === counts.projects.length &&
    counts.projects.every((v, i) => v === previous.projects[i])
  )
    return;
  owner.counts = counts;
  if (owner.key) void persistCounts(owner);
}

const workspaceWidths = [64, 118, 56, 92, 76, 104];
const childWidths = [52, 64, 86, 70];

export function placeholderRows(counts?: HomeCounts) {
  const workspace = Array.from(
    // Reserve the discovery action without counting it as a joined channel.
    { length: Math.max(1, counts?.workspace ?? 3) },
    (_, index) => ({
      position: index,
      width: workspaceWidths[index % workspaceWidths.length],
      child: false,
    }),
  );
  const projects = [];
  if (counts && !counts.projects.length) {
    // The empty Projects note occupies a row of its own.
    projects.push({ position: 0, width: 92, child: false });
  }
  for (const children of counts?.projects ?? []) {
    projects.push({ position: projects.length, width: 92, child: false });
    for (let i = 0; i < (children ?? 0); i++) {
      projects.push({
        position: projects.length,
        width: childWidths[i % childWidths.length],
        child: true,
      });
    }
  }
  return { workspace, projects };
}
