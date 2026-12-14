import assert from "node:assert/strict";
import test from "node:test";
import { pluginEdits } from "../src/features/plugins/editing.ts";
import { ownView } from "../src/features/plugins/media.ts";

import { saveBeforeReleaseReload } from "../src/features/plugins/release-reload.ts";
import { viewAccess } from "../src/features/plugins/view-access.ts";

test("a failed save keeps the grant and input until an explicit discard", async (t) => {
  const events = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    events.push(url);
    return Response.json({ ok: true });
  });
  const edits = pluginEdits(async (dirty) => {
    events.push(dirty);
  });
  const lease = ownView(Promise.resolve({ viewId: "this-view" }));
  await edits.mark(true);
  if (await edits.save(async () => false)) await lease.close();
  assert.equal(edits.dirty, true);
  assert.deepEqual(events, [true]);
  await edits.mark(false);
  assert.equal(edits.dirty, false);
  await lease.close();
  assert.deepEqual(events, [true, false, "/api/commands/plugin.closeView"]);
});
test("a save acknowledgment cannot clear an edit made after the request", async () => {
  const changes = [];
  const edits = pluginEdits(async (flag) => {
    changes.push(flag);
  });
  await edits.mark(true);
  const entered = Promise.withResolvers(),
    reply = Promise.withResolvers();
  const save = edits.save(() => {
    entered.resolve();
    return reply.promise;
  });
  await entered.promise;
  await edits.mark(true);
  reply.resolve(true);
  assert.equal(await save, false);
  assert.equal(edits.dirty, true);
  assert.equal(await edits.save(async () => true), true);
  assert.deepEqual(changes, [true, false]);
});
test("dirty state survives a failed server acknowledgment and can be retried", async () => {
  let fail = true;
  const edits = pluginEdits(async (flag) => {
    if (!flag && fail) throw Error("offline");
  });
  await edits.mark(true);
  await assert.rejects(edits.mark(false), /offline/);
  assert.equal(edits.dirty, true);
  fail = false;
  await edits.mark(false);
  assert.equal(edits.dirty, false);
});

test("a branch switch flushes a clean host and waits for the guest's pending write", async () => {
  const flags = [];
  const edits = pluginEdits(async (value) => flags.push(value));
  const writing = Promise.withResolvers();
  let completed = false;
  const save = edits
    .save(() => writing.promise, true)
    .then((saved) => {
      completed = saved;
      return saved;
    });
  await edits.settled();
  assert.equal(completed, false);
  writing.resolve(true);
  assert.equal(await save, true);
  assert.deepEqual(flags, []);
  await edits.mark(true);
  assert.equal(await edits.save(async () => false, true), false);
  assert.equal(edits.dirty, true);
});

function releaseFile(t, writable) {
  const viewId = "old-release-grant";
  const status = {
    state: "active",
    writable,
    canComment: true,
    attachment: false,
  };
  const request = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/commands/plugin.viewStatus");
    assert.deepEqual(JSON.parse(options.body), { viewId });
    return Response.json(status);
  });
  const flags = [];
  const edits = pluginEdits(async (dirty) => flags.push(dirty));
  const access = viewAccess(viewId, "ws-file://project/note");
  const view = {
    viewId,
    edits,
    access,
    hostContext: { writable, file: { writable } },
  };
  return { view, flags, request };
}

test("release Reload retains the dirty grant on failure and saves it on explicit retry", async (t) => {
  const { view, flags } = releaseFile(t, true);
  const signal = new AbortController().signal;
  await view.access.refresh();
  await view.edits.mark(true);
  const writes = [];
  const retry = async (clean) => {
    assert.equal(clean, false);
    if (!writes.length) {
      writes.push("failed");
      throw Error("disk unavailable");
    }
    writes.push("saved");
    return true;
  };
  assert.equal(await saveBeforeReleaseReload(view, retry, signal), false);
  assert.equal(view.access.get().state, "active");
  assert.equal(view.edits.dirty, true);
  assert.deepEqual(writes, ["failed"]);
  assert.equal(await saveBeforeReleaseReload(view, retry, signal), true);
  assert.deepEqual(writes, ["failed", "saved"]);
  assert.deepEqual(flags, [true, false]);
});

test("release Reload rechecks a read-only File and sends no save, including after revocation", async (t) => {
  const { view, request } = releaseFile(t, false);
  const save = t.mock.fn();
  const signal = new AbortController().signal;
  await view.access.refresh();
  assert.equal(await saveBeforeReleaseReload(view, save, signal), true);
  request.mock.mockImplementation(async () =>
    Response.json(
      { error: { code: "not_found", message: "Unavailable" } },
      { status: 404 },
    ),
  );
  assert.equal(await saveBeforeReleaseReload(view, save, signal), false);
  assert.equal(view.access.get().state, "revoked");
  assert.equal(save.mock.callCount(), 0);
});

test("a retired File cannot complete a release Reload after a delayed save", async (t) => {
  const { view } = releaseFile(t, true);
  await view.access.refresh();
  await view.edits.mark(true);
  const entered = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const lifetime = new AbortController();
  const result = saveBeforeReleaseReload(
    view,
    () => {
      entered.resolve();
      return reply.promise;
    },
    lifetime.signal,
  );
  await entered.promise;
  lifetime.abort();
  reply.resolve(true);
  assert.equal(await result, false);
});
