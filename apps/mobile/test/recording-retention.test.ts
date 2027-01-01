import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import type {
  RecordingOriginal,
  RecordingRetention,
  TranscriptionClient,
} from "@work-system/protocol/transcription-client";
import { createRecordingRetention } from "@work-system/ui/hooks/use-recording-retention";

function original(rootId: string): RecordingOriginal {
  return {
    rootId,
    channelId: "sample",
    durationMs: 15000,
    source: "room",
    incomplete: false,
    isPrivate: true,
  };
}

function fixture() {
  const session = new AbortController();
  const writes: (boolean | string)[] = [];
  const listeners = new Set<() => void>();
  let saved: RecordingRetention = {
    deleteAfterOrganizing: false,
    originals: [original("new"), original("old")],
  };
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const client: Pick<
    TranscriptionClient,
    | "getRecordingRetention"
    | "setDeleteAfterOrganizing"
    | "deleteOriginal"
    | "subscribeRetention"
  > = {
    subscribeRetention(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async getRecordingRetention() {
      return saved;
    },
    async setDeleteAfterOrganizing(enabled) {
      writes.push(enabled);
      saved = { ...saved, deleteAfterOrganizing: enabled };
      notify();
    },
    async deleteOriginal(rootId) {
      writes.push(rootId);
      saved = {
        ...saved,
        originals: saved.originals.filter((row) => row.rootId !== rootId),
      };
      notify();
    },
  };
  const store = createRecordingRetention(client, session.signal);
  return { client, store, session, writes, notify, listeners };
}

test("saving the preference never removes existing audio and failed saves retain both retry directions", async () => {
  const { client, store, writes } = fixture();
  const disconnect = store.connect();
  await settle();
  const kept = store.snapshot().archive?.originals;
  assert.equal(kept?.length, 2);
  assert.equal(store.snapshot().archive?.deleteAfterOrganizing, false);
  const save = client.setDeleteAfterOrganizing;
  for (const value of [true, false]) {
    client.setDeleteAfterOrganizing = async () => {
      throw Error("Unavailable");
    };
    assert.equal(await store.setPreference(value), false);
    assert.equal(store.snapshot().archive?.deleteAfterOrganizing, !value);
    assert.equal(store.snapshot().retryPreference, value);
    client.setDeleteAfterOrganizing = save;
    assert.equal(await store.setPreference(value), true);
    assert.equal(store.snapshot().retryPreference, undefined);
    assert.equal(store.snapshot().archive?.deleteAfterOrganizing, value);
    assert.deepEqual(store.snapshot().archive?.originals, kept);
  }
  disconnect?.();
  assert.deepEqual(writes, [true, false]);
});

test("removal requires the listed, confirmed original and cannot repeat while pending", async () => {
  const { client, store, writes } = fixture();
  const disconnect = store.connect();
  await settle();
  store.select("pending");
  assert.equal(await store.confirm("pending"), false);
  store.select("new");
  store.cancel();
  assert.equal(await store.confirm("new"), false);
  store.select("old");
  assert.equal(await store.confirm("new"), false);
  const remove = client.deleteOriginal;
  client.deleteOriginal = async () => {
    throw Error("Unavailable");
  };
  assert.equal(await store.confirm("old"), false);
  assert.equal(store.snapshot().selected?.rootId, "old");
  assert.equal(store.snapshot().deleteFailed, true);
  assert.equal(store.snapshot().archive?.originals.length, 2);
  client.deleteOriginal = remove;
  const request = store.confirm("old");
  assert.equal(await store.confirm("old"), false);
  assert.equal(await request, true);
  assert.deepEqual(writes, ["old"]);
  assert.deepEqual(store.snapshot().archive?.originals, [original("new")]);
  assert.equal(store.snapshot().selected, undefined);
  store.select("new");
  await store.confirm("new");
  assert.deepEqual(store.snapshot().archive?.originals, []);
  disconnect?.();
});

test("a newer notification wins over a stale read and invalidates a removed selection", async () => {
  const { client, store, notify, writes } = fixture();
  const disconnect = store.connect();
  await settle();
  store.select("old");
  const saved = await client.getRecordingRetention();
  let finish = () => {};
  client.getRecordingRetention = () =>
    new Promise((resolve) => {
      finish = () => resolve(saved);
    });
  const late = store.refresh();
  assert.equal(await store.confirm("old"), false);
  client.getRecordingRetention = async () => ({ ...saved, originals: [] });
  notify();
  await settle();
  finish();
  await late;
  assert.equal(store.snapshot().selected, undefined);
  assert.deepEqual(store.snapshot().archive?.originals, []);
  assert.equal(await store.confirm("old"), false);
  assert.deepEqual(writes, []);
  disconnect?.();
});

test("a read failure clears obsolete data and retry resubscribes if needed", async () => {
  const { client, store, listeners } = fixture();
  const subscribe = client.subscribeRetention;
  client.subscribeRetention = () => {
    throw Error("Unavailable");
  };
  const disconnect = store.connect();
  assert.equal(store.snapshot().readFailed, true);
  client.subscribeRetention = subscribe;
  await store.refresh();
  assert.equal(listeners.size, 1);
  store.select("old");
  const read = client.getRecordingRetention;
  client.getRecordingRetention = async () => {
    throw Error("Unavailable");
  };
  await store.refresh();
  assert.deepEqual(store.snapshot(), { readFailed: true });
  client.getRecordingRetention = read;
  await store.refresh();
  assert.equal(store.snapshot().archive?.originals.length, 2);
  assert.equal(store.snapshot().selected, undefined);
  disconnect?.();
  assert.equal(listeners.size, 0);
});

test("ending the session drops the confirmation and ignores a delayed write", async () => {
  const { client, store, session, listeners, writes } = fixture();
  const disconnect = store.connect();
  await settle();
  store.select("old");
  let finish = () => {};
  client.deleteOriginal = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const pending = store.confirm("old");
  session.abort();
  assert.equal(listeners.size, 0);
  assert.deepEqual(store.snapshot(), {});
  finish();
  assert.equal(await pending, false);
  await store.refresh();
  store.select("new");
  assert.equal(await store.confirm("new"), false);
  assert.equal(await store.setPreference(true), false);
  assert.deepEqual(store.snapshot(), {});
  assert.deepEqual(writes, []);
  disconnect?.();
});
