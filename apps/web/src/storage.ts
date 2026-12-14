export type StorageArea = Partial<
  Pick<Storage, "getItem" | "setItem" | "removeItem">
>;
export type StorageTarget = "local" | "session" | StorageArea | null;

export function storageArea(
  kind: "local" | "session",
): StorageArea | undefined {
  try {
    return kind === "local"
      ? globalThis.localStorage
      : globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

function resolveStorage(target: StorageTarget): StorageArea | undefined {
  if (!target) return undefined;
  if (typeof target === "string") return storageArea(target);
  return target;
}

export function layoutKey(workspaceId: string, memberId: string) {
  return `work-system:shell:v1:${JSON.stringify([workspaceId, memberId])}`;
}

const pullDraftSuffixes = new Set([
  "",
  "/description",
  "/device-upload",
  "/device-upload/attach-files",
  "/device-upload/mixed",
]);

export function projectDraftShellKey(key: string) {
  if (
    !key.startsWith('["pull-composer",') &&
    !key.startsWith('["review-draft",') &&
    !key.startsWith('["data-review-draft",')
  )
    return;
  const suffixStart = key.indexOf("]/") + 1;
  const draftKey = suffixStart ? key.slice(0, suffixStart) : key;
  const suffix = key.slice(draftKey.length);
  try {
    const draft: unknown = JSON.parse(draftKey);
    if (!Array.isArray(draft)) return;
    const [kind, workspaceId, memberId, targetId, pullId] = draft;
    if (
      typeof workspaceId !== "string" ||
      typeof memberId !== "string" ||
      typeof targetId !== "string"
    )
      return;
    if (
      ((kind === "review-draft" || kind === "data-review-draft") &&
        draft.length === 4 &&
        !suffix) ||
      (kind === "pull-composer" &&
        draft.length === 5 &&
        (pullId === null || typeof pullId === "string") &&
        pullDraftSuffixes.has(suffix))
    )
      return layoutKey(workspaceId, memberId);
  } catch {
    // Other local storage keys may look like, but are not, draft keys.
  }
}

export function storedShellObject(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

export function projectDraftItems(
  state: object,
  shellKey: string,
): Record<string, string> {
  if (!("projectDrafts" in state)) return {};
  return Object.fromEntries(
    Object.entries(storedShellObject(state.projectDrafts)).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" &&
        projectDraftShellKey(entry[0]) === shellKey,
    ),
  );
}

function updateProjectDraft(
  storage: StorageArea,
  shellKey: string,
  key: string,
  value?: string,
) {
  const state = storedShellObject(readStorageJson(shellKey, storage));
  const projectDrafts = projectDraftItems(state, shellKey);
  if (value === undefined) {
    if (!Object.hasOwn(projectDrafts, key)) return removeStorage(key, storage);
    delete projectDrafts[key];
  } else projectDrafts[key] = value;

  if (
    !writeStorage(
      shellKey,
      JSON.stringify({ ...state, projectDrafts }),
      storage,
    )
  )
    return false;
  removeStorage(key, storage);
  return true;
}

export function readStorage(
  key: string,
  target: StorageTarget = "local",
): string | null {
  try {
    const storage = resolveStorage(target);
    const shellKey = target === "local" && projectDraftShellKey(key);
    if (storage && shellKey) {
      const state = storedShellObject(readStorageJson(shellKey, storage));
      const items = projectDraftItems(state, shellKey);
      if (Object.hasOwn(items, key)) return items[key] ?? null;
    }
    return storage?.getItem?.(key) ?? null;
  } catch {
    return null;
  }
}

export function readStorageJson(
  key: string,
  target: StorageTarget = "local",
): unknown {
  const raw = readStorage(key, target);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function writeStorage(
  key: string,
  value: string,
  target: StorageTarget = "local",
): boolean {
  try {
    const storage = resolveStorage(target);
    if (!storage?.setItem) return false;
    const shellKey = target === "local" && projectDraftShellKey(key);
    if (shellKey) return updateProjectDraft(storage, shellKey, key, value);
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorage(
  key: string,
  target: StorageTarget = "local",
): boolean {
  try {
    const storage = resolveStorage(target);
    if (!storage?.removeItem) return false;
    const shellKey = target === "local" && projectDraftShellKey(key);
    if (shellKey) return updateProjectDraft(storage, shellKey, key);
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
