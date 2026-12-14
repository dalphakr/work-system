import assert from "node:assert/strict";
import test from "node:test";
import { observedPaste } from "../src/features/plugins/observed-paste.ts";

function fixture() {
  const current = { uri: "ws-file://P/doc.md", ifMatch: "etag", revision: 4 };
  const calls = [],
    canceled = [];
  const input = { data: "YWJj", mimeType: "image/png" };
  const image = new Blob(["abc"], { type: input.mimeType });
  const session = observedPaste({
    version: () => current,
    prepare: async (request) => {
      calls.push(request);
      return {
        operationId: request.operationId,
        revision: request.revision,
        paths: request.images.map(
          (image) => "assets/" + (image.originalName ?? "pasted.png"),
        ),
      };
    },
    cancel: async (id) => {
      canceled.push(id);
    },
  });
  return { current, session, calls, canceled, input, image };
}
test("a paste is bound to the observed bytes and original revision and retries return one staged path", async () => {
  const { session, input, image, calls, current } = fixture();
  const first = await session.observe(crypto.randomUUID(), image);
  const second = await session.observe(crypto.randomUUID(), image);
  assert.notEqual(first.operationId, second.operationId);
  const request = {
    operationId: first.operationId,
    revision: first.revision,
    ...input,
  };
  await assert.rejects(
    session.paste({ ...request, operationId: crypto.randomUUID() }),
    { code: "forbidden" },
  );
  await assert.rejects(session.paste({ ...request, data: "Y2Jh" }), {
    code: "forbidden",
  });
  await assert.rejects(session.paste({ ...request, data: "YQ==" }), {
    code: "forbidden",
  });
  assert.equal(calls.length, 0);
  const [a, b] = await Promise.all([
    session.paste(request),
    session.paste(request),
  ]);
  assert.deepEqual(a, b);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    ...current,
    operationId: first.operationId,
    kind: "paste",
    images: [input],
  });
  const write = {
    uri: current.uri,
    revision: 5,
    ifMatch: "etag",
    text: "![](assets/pasted.png)",
    assetOperationIds: [first.operationId],
  };
  assert.throws(
    () => session.write({ ...write, assetOperationIds: [second.operationId] }),
    { code: "forbidden" },
  );
  session.write(write)();
  await session.cancel(second.operationId);
  await assert.rejects(
    session.paste({ ...request, operationId: second.operationId }),
    { code: "forbidden" },
  );
});
test("changed documents, cancelled selections and a disposed view never receive a late path", async () => {
  const { current, session, input, image, calls } = fixture();
  const op = await session.observe(crypto.randomUUID(), image);
  current.revision++;
  const req = { ...input, revision: op.revision, operationId: op.operationId };
  await assert.rejects(session.paste(req), { code: "conflict" });
  assert.equal(calls.length, 0);
  const id = crypto.randomUUID();
  const pending = session.observe(id, image);
  await session.dispose();
  await assert.rejects(pending, { code: "forbidden" });
  await assert.rejects(session.observe(crypto.randomUUID(), image), {
    code: "forbidden",
  });
});

test("a selection cancelled while the sidecar is preparing never receives its path and releases only that operation", async () => {
  const { current, input, image } = fixture();
  const { promise, resolve } = Promise.withResolvers();
  const cancelled = [];
  const session = observedPaste({
    version: () => current,
    prepare: () => promise,
    cancel: async (id, uri) => {
      cancelled.push([id, uri]);
    },
  });
  const observed = await session.observe(crypto.randomUUID(), image);
  const pending = session.paste({
    ...input,
    operationId: observed.operationId,
    revision: current.revision,
  });
  const cleanup = session.cancel(observed.operationId);
  resolve({
    operationId: observed.operationId,
    revision: current.revision,
    paths: ["assets/a.png"],
  });
  await assert.rejects(pending, { code: "forbidden" });
  await cleanup;
  await session.cancel(observed.operationId);
  assert.deepEqual(cancelled, [[observed.operationId, current.uri]]);
});

test("moving only the selection during a host-captured drop cancels the original prepared batch", async () => {
  const version = {
    uri: "ws-file://P/doc.md",
    ifMatch: "original",
    revision: 7,
  };
  const file = new File(["abc"], "first.png", { type: "image/png" });
  const acknowledged = Promise.withResolvers(),
    preparing = Promise.withResolvers(),
    staged = Promise.withResolvers();
  const canceled = [],
    notices = [];
  const assets = observedPaste({
    version: () => version,
    prepare: (input) => {
      preparing.resolve(input);
      return staged.promise;
    },
    cancel: async (operationId, uri) => {
      canceled.push([operationId, uri]);
    },
  });
  assets.selection({ selectionEpoch: 2, revision: 7 });
  const capture = Promise.withResolvers();
  const pending = assets.drop(
    [file],
    { x: 15, y: 29 },
    async (start) => {
      capture.resolve(start);
      return acknowledged.promise;
    },
    async (notice) => {
      notices.push(notice);
    },
  );
  const start = await capture.promise;
  assert.deepEqual(start, {
    operationId: start.operationId,
    selectionEpoch: 2,
    revision: 7,
    x: 15,
    y: 29,
  });
  acknowledged.resolve(true);
  const bytes = await preparing.promise;
  assert.deepEqual(bytes, {
    ...version,
    operationId: start.operationId,
    kind: "drop",
    images: [
      { data: "YWJj", mimeType: "image/png", originalName: "first.png" },
    ],
  });
  assets.selection({ selectionEpoch: 3, revision: 7 });
  assets.selection({ selectionEpoch: 2, revision: 7 });
  staged.resolve({
    operationId: start.operationId,
    revision: 7,
    paths: ["assets/first.png"],
  });
  await pending;
  await assets.cancel(start.operationId);
  assert.deepEqual(canceled, [[start.operationId, version.uri]]);
  assert.equal(notices.length, 1);
  assert.equal("paths" in notices[0], false);
  assert.equal(notices[0].error.code, "conflict");
  assert.throws(
    () =>
      assets.write({
        ...version,
        revision: 8,
        text: "unchanged",
        assetOperationIds: [start.operationId],
      }),
    { code: "forbidden" },
  );
});

test("declined drop start does not stage files; an acknowledged drop keeps file order and one operation ID", async () => {
  const { current, session, calls } = fixture();
  const files = ["a.png", "b.png"].map(
    (name) => new File(["a"], name, { type: "image/png" }),
  );
  session.selection({ selectionEpoch: 1, revision: current.revision });
  const notices = [];
  await session.drop(
    files,
    { x: 0, y: 0 },
    async () => false,
    async (note) => notices.push(note),
  );
  assert.equal(calls.length, 0);
  assert.equal("paths" in notices[0], false);
  await session.drop(
    files,
    { x: 1, y: 2 },
    async () => true,
    async (note) => notices.push(note),
  );
  assert.deepEqual(
    calls[0].images.map((img) => img.originalName),
    ["a.png", "b.png"],
  );
  assert.deepEqual(notices[1].paths, ["assets/a.png", "assets/b.png"]);
  session.write({
    uri: current.uri,
    ifMatch: current.ifMatch,
    revision: current.revision + 1,
    text: "![](assets/a.png)![](assets/b.png)",
    assetOperationIds: [notices[1].operationId],
  })();
});

test("a late start acceptance cannot stage a drop for a superseded selection", async () => {
  const { session, current, calls } = fixture();
  const file = new File(["image"], "drop.png", { type: "image/png" });
  const accept = Promise.withResolvers();
  const notices = [];
  session.selection({ selectionEpoch: 12, revision: current.revision });
  const pending = session.drop(
    [file],
    { x: 1, y: 2 },
    async (start) => {
      assert.equal(start.selectionEpoch, 12);
      return accept.promise;
    },
    async (n) => notices.push(n),
  );
  session.selection({ selectionEpoch: 13, revision: current.revision });
  session.selection({ selectionEpoch: 12, revision: current.revision });
  accept.resolve(true);
  await pending;
  assert.equal(calls.length, 0);
  assert.equal(notices.length, 1);
  assert.equal("paths" in notices[0], false);
});
