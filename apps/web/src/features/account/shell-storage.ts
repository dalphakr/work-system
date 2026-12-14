import type { Session } from "../../feature";
import {
  layoutKey,
  projectDraftItems,
  projectDraftShellKey,
  readStorage,
  readStorageJson,
  removeStorage,
  type StorageTarget,
  storageArea,
  storedShellObject,
  writeStorage,
} from "../../storage.ts";

export { layoutKey };

export function readShellState(key: string, storage: StorageTarget = "local") {
  return storedShellObject(readStorageJson(key, storage));
}

export function savedDataBranch(state: object) {
  return "dataBranch" in state && typeof state.dataBranch === "string"
    ? state.dataBranch
    : undefined;
}

type DraftAccount = {
  workspace: { id: string };
  member: { id: string };
};

export function conversationDraftKey(
  session: DraftAccount,
  channelId: string,
  parentId?: string,
) {
  const account = JSON.stringify([session.workspace.id, session.member.id]);
  return JSON.stringify(["draft", account, channelId, parentId]);
}

function draftItems(state: object): Record<string, string> {
  if (
    !("conversationDrafts" in state) ||
    !state.conversationDrafts ||
    typeof state.conversationDrafts !== "object" ||
    Array.isArray(state.conversationDrafts)
  )
    return {};
  return Object.fromEntries(
    Object.entries(state.conversationDrafts).filter(
      ([, value]) => typeof value === "string",
    ),
  );
}

/** The desktop already saves and restores the account's shell across gateway ports. */
export function conversationDraftStorage(
  session: DraftAccount,
  storage: StorageTarget = "local",
) {
  const shellKey = layoutKey(session.workspace.id, session.member.id);
  function update(changes: Record<string, string | undefined>) {
    const state = readShellState(shellKey, storage);
    const items = draftItems(state);
    let changed = false;
    for (const [key, value] of Object.entries(changes)) {
      if (items[key] === value) continue;
      changed = true;
      if (value === undefined) delete items[key];
      else items[key] = value;
    }
    if (
      changed &&
      !writeStorage(
        shellKey,
        JSON.stringify({ ...state, conversationDrafts: items }),
        storage,
      )
    )
      return false;
    for (const key of Object.keys(changes)) removeStorage(key, storage);
    return true;
  }
  return {
    getItem(key: string) {
      const items = draftItems(readShellState(shellKey, storage));
      return (
        (Object.hasOwn(items, key) ? items[key] : undefined) ??
        readStorage(key, storage)
      );
    },
    setItem(key: string, value: string) {
      update({ [key]: value });
    },
    removeItem(key: string) {
      update({ [key]: undefined });
    },
    saveMessage(
      key: string,
      body: string,
      delivery: "private" | "ai" | "channel" | null,
    ) {
      // A quota error must never leave a new body with the previous audience.
      return update({
        [key]: body || undefined,
        [`${key}:delivery`]: body.trim() && delivery ? delivery : undefined,
      });
    },
  };
}

function migrateAccountDrafts(session: DraftAccount, storage: Storage | null) {
  if (!storage) return;
  // Legacy keys remain readable in this origin until it is replaced by a new gateway.
  const account = JSON.stringify([session.workspace.id, session.member.id]);
  const prefix = `["draft",${JSON.stringify(account)},`;
  const shellKey = layoutKey(session.workspace.id, session.member.id);
  const state = readShellState(shellKey, storage);
  const conversationDrafts = draftItems(state);
  const projectDrafts = projectDraftItems(state, shellKey);
  const legacy: string[] = [];
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key) continue;
      const items = key.startsWith(prefix)
        ? conversationDrafts
        : projectDraftShellKey(key) === shellKey
          ? projectDrafts
          : undefined;
      if (!items) continue;
      const item = storage.getItem(key);
      if (item === null) continue;
      if (!Object.hasOwn(items, key)) items[key] = item;
      legacy.push(key);
    }
  } catch {
    return;
  }
  if (
    legacy.length &&
    writeStorage(
      shellKey,
      JSON.stringify({ ...state, conversationDrafts, projectDrafts }),
      storage,
    )
  )
    for (const key of legacy) removeStorage(key, storage);
}

export function openShellStorage(session: Session) {
  const key = layoutKey(session.workspace.id, session.member.id);
  const storage = storageArea("local") ?? null;
  try {
    migrateAccountDrafts(session, globalThis.localStorage ?? null);
  } catch {
    // Sandboxed browsers can deny localStorage entirely.
  }
  return {
    read() {
      return readStorage(key, storage);
    },
    save(value: string) {
      // The desktop transfers this snapshot to the next loopback origin.
      const state = readShellState(key, storage);
      const dataBranch = savedDataBranch(state);
      const conversationDrafts = draftItems(state);
      const projectDrafts = projectDraftItems(state, key);
      if (
        !dataBranch &&
        !Object.keys(conversationDrafts).length &&
        !Object.keys(projectDrafts).length
      ) {
        writeStorage(key, value, storage);
        return;
      }
      writeStorage(
        key,
        JSON.stringify({
          ...JSON.parse(value),
          dataBranch,
          conversationDrafts,
          projectDrafts,
        }),
        storage,
      );
    },
  };
}
export type ShellStorage = ReturnType<typeof openShellStorage>;
