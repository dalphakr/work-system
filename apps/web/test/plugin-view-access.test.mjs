import assert from "node:assert/strict";
import test from "node:test";
import {
  filePermissions,
  pluginAccessChanged,
  viewAccess,
} from "../src/features/plugins/view-access.ts";

const uri = "ws-file://project/note.md";
const active = {
  state: "active",
  writable: true,
  canComment: true,
  attachment: false,
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("membership and reconnect conceal synchronously; a late success cannot reveal a revoked view", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, "/api/commands/plugin.viewStatus");
    assert.deepEqual(JSON.parse(options.body), { viewId: "server-grant" });
    const response = Promise.withResolvers();
    requests.push(response);
    return response.promise;
  });
  const scope = viewAccess("server-grant", uri),
    events = new EventTarget();
  const stop = scope.watch(events);
  await settle();
  requests[0].resolve(Response.json(active));
  await settle();
  assert.equal(scope.get().state, "active");
  events.dispatchEvent(new Event(pluginAccessChanged));
  assert.equal(scope.get().state, "checking");
  assert.throws(() => scope.assertAllowed("resources/read"));
  await settle();
  events.dispatchEvent(new Event("work-system:reconnected"));
  await settle();
  requests[2].resolve(
    Response.json(
      { error: { code: "not_found", message: "Unavailable" } },
      { status: 404 },
    ),
  );
  await settle();
  assert.equal(scope.get().state, "revoked");
  requests[1].resolve(Response.json(active));
  await settle();
  assert.equal(scope.get().state, "revoked");
  events.dispatchEvent(new Event(pluginAccessChanged));
  await settle();
  assert.equal(requests.length, 3);
  stop();
});

test("the grace period permits only the bound document save and its clean acknowledgement", async (t) => {
  const send = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ...active, state: "save_only", canComment: false }),
  );
  const scope = viewAccess("grant", uri);
  await scope.refresh();
  scope.assertAllowed("openai/resources/write", { uri });
  scope.assertAllowed("work-system/editing", { dirty: false });
  for (const [method, params] of [
    ["resources/read", { uri }],
    ["openai/resources/write", { uri: uri + "x" }],
    ["work-system/resources/mediaUrl", { uri }],
    ["work-system/resources/writeBatch", {}],
    ["work-system/resources/saveImage", { uri }],
    ["work-system/editing", { dirty: true }],
    ["work-system/comments.create", {}],
  ])
    assert.throws(() => scope.assertAllowed(method, params), {
      code: "forbidden",
    });
  send.mock.mockImplementation(async () => {
    throw Error("offline");
  });
  await scope.refresh();
  assert.equal(scope.get().state, "offline");
  assert.throws(() => scope.assertAllowed("openai/resources/write", { uri }));
  send.mock.mockImplementation(async () =>
    Response.json({ ...active, writable: false, canComment: false }),
  );
  await scope.refresh();
  scope.assertAllowed("resources/read", { uri });
  assert.throws(() => scope.assertAllowed("openai/resources/write", { uri }));
  assert.throws(() => scope.assertAllowed("work-system/comments.create", {}));
});

test("a readable project File reports read_only for its verified resource and read folder children", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ...active, writable: false }),
  );
  const ref = "a".repeat(40);
  const root = "ws-file://PRA/customers/hanbit.company?ref=" + ref;
  const child = root.replace(".company?", ".company/profile.json?");
  const other = child.replace("hanbit.company", "another.company");
  const wrongRef = child.replace(ref, "b".repeat(40));
  const params = { uri: child, text: "{}", ifMatch: "read-etag" };
  const file = viewAccess("original-view", root, true);
  const otherView = viewAccess("second-view", root, true);
  const preview = viewAccess("preview-view", root);
  await file.refresh();
  await otherView.refresh();
  await preview.refresh();
  const check = (view, input, code) =>
    assert.throws(() => view.assertAllowed("openai/resources/write", input), {
      code,
    });
  check(file, params, "forbidden");
  file.recordRead(child);
  file.recordRead(other);
  file.recordRead(wrongRef);
  preview.recordRead(child);
  check(file, params, "read_only");
  check(file, { ...params, uri: root }, "read_only");
  check(otherView, params, "forbidden");
  check(preview, params, "forbidden");
  check(file, { ...params, uri: other }, "forbidden");
  check(file, { ...params, uri: wrongRef }, "forbidden");
  check(file, { ...params, text: undefined }, "forbidden");
  file.revoke();
  check(file, params, "forbidden");
});

test("a completed folder write can acknowledge its own RPC after Disable while reads and new writes stay restricted", async (t) => {
  const reply = Promise.withResolvers();
  const send = t.mock.method(globalThis, "fetch", async () =>
    Response.json(active),
  );
  const file = viewAccess("folder-grant", uri, true);
  const method = "openai/resources/write";
  const params = { uri: uri + "/profile.json", ifMatch: "base", text: "saved" };
  await file.refresh();
  file.assertAllowed(method, params);
  send.mock.mockImplementation(() => reply.promise);
  const checking = file.refresh();
  const ack = file.confirmWriteReply(method, params);
  assert.throws(() => file.assertAllowed(method, params));
  reply.resolve(
    Response.json({ ...active, state: "save_only", canComment: false }),
  );
  await checking;
  await ack;
  assert.throws(() => file.assertAllowed(method, params));
  assert.throws(() => file.assertAllowed("resources/read", params));
  file.assertAllowed("work-system/editing", { dirty: false });
  file.revoke();
  await assert.rejects(file.confirmWriteReply(method, params), {
    code: "forbidden",
  });
});

test("only a too_large HTTP 413 exposes the server's verified byte count", async (t) => {
  const { requestCommand } = await import("../src/api.ts");
  for (const [status, code, details, byteSize] of [
    [413, "too_large", { byteSize: 52428801 }, 52428801],
    [413, "too_large", undefined, undefined],
    [403, "forbidden", { byteSize: 52428801 }, undefined],
    [404, "not_found", undefined, undefined],
  ]) {
    const request = t.mock.method(globalThis, "fetch", async () =>
      Response.json(
        { error: { code, message: "Unavailable", details } },
        { status },
      ),
    );
    await assert.rejects(requestCommand("plugin.readResource", {}), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.byteSize, byteSize);
      return true;
    });
    request.mock.restore();
  }
});

test("a permission downgrade also blocks draft recovery and stale draft replies", async (t) => {
  let writable = true;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ...active, writable }),
  );
  const file = viewAccess("folder-view", uri, true);
  const methods = [
    "keepDraft",
    "readDraft",
    "discardDraft",
    "readWithDraft",
  ].map((name) => `work-system/resources/${name}`);
  await file.refresh();
  for (const method of methods) file.assertAllowed(method);
  writable = false;
  await file.refresh();
  file.assertAllowed("resources/read");
  assert.deepEqual(filePermissions(active, file.get()), {
    writable: false,
    canComment: true,
  });
  const readonly = { writable: false, canComment: false };
  assert.deepEqual(filePermissions(readonly, active), readonly);
  assert.equal(filePermissions(active, { state: "revoked" }), undefined);
  assert.throws(
    () => file.assertAllowed("work-system/editing", { dirty: true }),
    { code: "forbidden" },
  );
  for (const method of methods)
    assert.throws(() => file.assertAllowed(method), { code: "forbidden" });
});
