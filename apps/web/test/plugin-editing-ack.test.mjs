import assert from "node:assert/strict";
import test from "node:test";
import { pluginEdits } from "../src/features/plugins/editing.ts";

async function dirtyView() {
  const started = Promise.withResolvers();
  const ack = Promise.withResolvers();
  const flags = [];
  const edits = pluginEdits(async (dirty) => {
    flags.push(dirty);
    if (!dirty && flags.length === 2) {
      started.resolve();
      await ack.promise;
    }
  });
  await edits.mark(true);
  return { edits, started: started.promise, ack, flags };
}

test("a clean notification during the save acknowledgment does not block close", async () => {
  const { edits, started, ack, flags } = await dirtyView();
  const save = edits.save(async () => true);
  await started;
  const notice = edits.mark(false);
  assert.equal(edits.dirty, true);
  ack.resolve();
  assert.equal(await save, true);
  await notice;
  assert.equal(edits.dirty, false);
  assert.deepEqual(flags, [true, false]);
});

test("a save reply joins the guest's pending clean and shares its rejection", async () => {
  const { edits, started, ack, flags } = await dirtyView();
  const reply = Promise.withResolvers();
  const save = edits.save(() => reply.promise);
  const notice = edits.mark(false);
  await started;
  reply.resolve(true);
  await Promise.resolve();
  const results = Promise.allSettled([save, notice]);
  const error = Error("offline");
  ack.reject(error);
  assert.deepEqual(await results, [
    { status: "rejected", reason: error },
    { status: "rejected", reason: error },
  ]);
  assert.equal(edits.dirty, true);
  assert.deepEqual(flags, [true, false]);
  assert.equal(await edits.save(async () => true), true);
  assert.equal(edits.dirty, false);
  assert.deepEqual(flags, [true, false, false]);
});

test("a new edit supersedes both overlapping clean marks", async () => {
  const { edits, started, ack, flags } = await dirtyView();
  const save = edits.save(async () => true);
  await started;
  const notice = edits.mark(false);
  const changed = edits.mark(true);
  ack.resolve();
  assert.equal(await save, false);
  await Promise.all([notice, changed]);
  assert.equal(edits.dirty, true);
  assert.deepEqual(flags, [true, false, true]);
});

test("a later edit has its own clean acknowledgment even while the first is pending", async () => {
  const { edits, started, ack, flags } = await dirtyView();
  const first = edits.mark(false);
  await started;
  const changed = edits.mark(true);
  const second = edits.mark(false);
  ack.resolve();
  await first;
  assert.equal(edits.dirty, true);
  assert.equal(edits.mark(false), second);
  await Promise.all([changed, second]);
  assert.deepEqual(flags, [true, false, true, false]);
  assert.equal(edits.dirty, false);
});

test("another view's clean cannot override a negative save on a new load", async () => {
  const old = await dirtyView();
  const clean = old.edits.mark(false);
  await old.started;
  const next = await dirtyView();
  assert.equal(await next.edits.save(async () => false), false);
  old.ack.resolve();
  await clean;
  assert.equal(old.edits.dirty, false);
  assert.equal(next.edits.dirty, true);
  assert.deepEqual(next.flags, [true]);
});

test("a later Save retries a failed dirty flag before asking the guest", async () => {
  const first = Promise.withResolvers();
  const flags = [];
  const edits = pluginEdits(async (dirty) => {
    flags.push(dirty);
    if (flags.length === 1) await first.promise;
    if (flags.length === 2) throw Error("still offline");
  });
  const request = async () => {
    flags.push("save");
    return true;
  };
  const marking = edits.mark(true);
  const saving = edits.save(request);
  first.reject(Error("offline"));
  await assert.rejects(marking, /offline/);
  await assert.rejects(saving, /offline/);
  await assert.rejects(edits.save(request), /still offline/);
  assert.equal(edits.dirty, true);
  assert.equal(await edits.save(request), true);
  assert.deepEqual(flags, [true, true, true, "save", false]);
});

test("a rejected clean requires a fresh positive guest reply before retry", async () => {
  const { edits, started, ack, flags } = await dirtyView();
  const save = edits.save(async () => true);
  await started;
  ack.reject(Error("offline"));
  await assert.rejects(save, /offline/);
  assert.equal(await edits.save(async () => false), false);
  assert.equal(edits.dirty, true);
  assert.deepEqual(flags, [true, false]);
  assert.equal(await edits.save(async () => true), true);
  assert.deepEqual(flags, [true, false, false]);
});

test("a delayed save reply cannot retry a clean that failed during the request", async () => {
  const { edits, started, ack, flags } = await dirtyView();
  const reply = Promise.withResolvers();
  const save = edits.save(() => reply.promise);
  const clean = edits.mark(false);
  await started;
  ack.reject(Error("offline"));
  await assert.rejects(clean, /offline/);
  reply.resolve(true);
  assert.equal(await save, false);
  assert.equal(edits.dirty, true);
  assert.deepEqual(flags, [true, false]);
  assert.equal(await edits.save(async () => true), true);
});
