import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";

type Archive<T> = {
  deleteAfterOrganizing: boolean;
  originals: T[];
};

// The caller owns the authenticated client. Only local archive operations
// belong here, never transcription, post deletion or client disposal.
type Source<T> = {
  getRecordingRetention(): Promise<Archive<T>>;
  subscribeRetention(notify: () => void): () => void;
  setDeleteAfterOrganizing(enabled: boolean): Promise<void>;
  deleteOriginal(rootId: string): Promise<void>;
};

type State<T> = {
  archive?: Archive<T>;
  pending?: "read" | "save" | "delete";
  readFailed?: boolean;
  retryPreference?: boolean;
  selected?: T;
  deleteFailed?: boolean;
};

export function createRecordingRetention<T extends { rootId: string }>(
  client: Source<T>,
  signal?: AbortSignal,
) {
  let state: State<T> = {};
  let attached = false;
  let sequence = 0;
  let unsubscribe: (() => void) | undefined;
  const listeners = new Set<() => void>();

  function update(next: State<T>) {
    state = next;
    for (const listener of listeners) listener();
  }

  async function refresh() {
    // Writes can notify before their promises resolve. Read once after the
    // write instead of re-enabling a pending confirmation from a stale list.
    if (!attached || state.pending === "save" || state.pending === "delete")
      return;
    const ticket = ++sequence;
    update({ ...state, pending: "read", readFailed: false });
    try {
      unsubscribe ??= client.subscribeRetention(refresh);
      const archive = await client.getRecordingRetention();
      if (ticket !== sequence) return;
      const selected = archive.originals.find(
        (item) => item.rootId === state.selected?.rootId,
      );
      update({
        archive,
        selected,
        deleteFailed: !!selected && state.deleteFailed,
        retryPreference:
          state.retryPreference === archive.deleteAfterOrganizing
            ? undefined
            : state.retryPreference,
      });
    } catch {
      if (ticket === sequence) update({ readFailed: true });
    }
  }

  function disconnect() {
    attached = false;
    ++sequence;
    unsubscribe?.();
    unsubscribe = undefined;
    signal?.removeEventListener("abort", disconnect);
    update({});
  }

  async function write(
    change:
      | { kind: "save"; enabled: boolean }
      | { kind: "delete"; rootId: string },
  ) {
    const { archive, selected, pending } = state;
    if (!attached || !archive || pending) return false;
    const saving = change.kind === "save";
    if (
      saving
        ? selected || change.enabled === archive.deleteAfterOrganizing
        : !selected || selected.rootId !== change.rootId
    )
      return false;
    const ticket = ++sequence;
    update({ ...state, pending: change.kind });
    try {
      if (saving) await client.setDeleteAfterOrganizing(change.enabled);
      else await client.deleteOriginal(change.rootId);
    } catch {
      if (ticket !== sequence) return false;
      update(
        saving
          ? { archive, retryPreference: change.enabled }
          : { ...state, pending: undefined, deleteFailed: true },
      );
      await refresh();
      return false;
    }
    if (ticket !== sequence) return false;
    update({
      archive: saving
        ? { ...archive, deleteAfterOrganizing: change.enabled }
        : {
            ...archive,
            originals: archive.originals.filter(
              (item) => item.rootId !== change.rootId,
            ),
          },
      retryPreference: saving ? undefined : state.retryPreference,
    });
    await refresh();
    return attached;
  }

  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect() {
      if (signal?.aborted) return;
      attached = true;
      signal?.addEventListener("abort", disconnect, { once: true });
      void refresh();
      return disconnect;
    },
    refresh,
    setPreference: (enabled: boolean) => write({ kind: "save", enabled }),
    select(rootId: string) {
      if (!attached || state.pending || state.selected) return;
      const selected = state.archive?.originals.find(
        (item) => item.rootId === rootId,
      );
      if (selected) update({ ...state, selected });
    },
    cancel() {
      if (state.selected && state.pending !== "delete")
        update({ ...state, selected: undefined, deleteFailed: false });
    },
    confirm: (rootId: string) => write({ kind: "delete", rootId }),
  };
}

export function useRecordingRetention<T extends { rootId: string }>(
  client: Source<T>,
  signal?: AbortSignal,
) {
  // A new scope starts empty in the first render, before effects run.
  const store = useMemo(
    () => createRecordingRetention(client, signal),
    [client, signal],
  );
  const state = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  useLayoutEffect(() => {
    const disconnect = store.connect();
    if (!disconnect) return;
    const refresh = () => {
      if (!document.hidden) void store.refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disconnect();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [store]);
  const { refresh, select, cancel, confirm, setPreference } = store;
  return { state, refresh, select, cancel, confirm, setPreference };
}
