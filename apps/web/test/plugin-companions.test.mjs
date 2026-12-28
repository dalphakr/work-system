import assert from "node:assert/strict";
import test from "node:test";
import { requestCompanion } from "../src/features/plugins/companion-request.ts";
import { viewAccess } from "../src/features/plugins/view-access.ts";

const uri = "ws-file://P/shots/Trip%20one.CR2";
const primary = { uri, etag: "1".repeat(64) };
const sidecar = {
  uri: "ws-file://P/shots/Trip%20one.XMP",
  etag: "2".repeat(64),
};
const token = "3".repeat(64);
const snapshot = { primary, sidecar, writable: true, guarded: false, token };
const update = { uri, ifMatch: sidecar.etag, token, blob: "QQ==" };
const target = {
  pluginId: "p",
  source: "installed",
  entrypoint: "file",
  projectId: "project",
  filePath: "shots/Trip one.CR2",
  fileSource: "local",
};
const view = (changes = {}) => ({
  pluginId: "p",
  entrypoint: "file",
  viewId: "guest",
  hostViewId: "ticket",
  hostContext: {
    member: { id: "m" },
    workspace: { id: "w" },
    file: {
      kind: "file",
      projectId: "project",
      path: target.filePath,
      resourceUri: uri,
      writable: true,
      ...changes,
    },
  },
});

test("sidecar requests pin the active document and only send host-owned identity to the runtime", async () => {
  const sent = [];
  const send = async (name, input) => {
    sent.push({ name, input });
    return name === "local.plugin.companions" ? snapshot : sidecar;
  };
  assert.deepEqual(
    await requestCompanion(view(), target, false, { uri }, send),
    snapshot,
  );
  assert.deepEqual(
    await requestCompanion(view(), target, true, update, send),
    sidecar,
  );
  const binding = {
    viewId: "ticket",
    expectedMemberId: "m",
    expectedWorkspaceId: "w",
  };
  assert.deepEqual(sent, [
    { name: "local.plugin.companions", input: { uri, ...binding } },
    { name: "local.plugin.writeCompanion", input: { ...update, ...binding } },
  ]);
  const linked = view({ resourceUri: sidecar.uri, path: "shots/Trip one.XMP" });
  assert.deepEqual(
    await requestCompanion(
      linked,
      { ...target, filePath: "shots/Trip one.XMP" },
      false,
      { uri: sidecar.uri },
      send,
    ),
    snapshot,
  );
  assert.equal(
    (
      await requestCompanion(
        view({ writable: false }),
        target,
        false,
        { uri },
        send,
      )
    ).writable,
    false,
  );
});

test("no path arguments, historical roots, switched views, Dev or remote fallbacks", async () => {
  let count = 0;
  const send = async () => {
    count++;
    return sidecar;
  };
  for (const extra of [
    { source: "dev" },
    { entrypoint: "preview" },
    { projectId: "another" },
    { fileSource: "remote" },
    { filePath: "other" },
    { pluginId: "other" },
    { ref: "a".repeat(40) },
  ])
    await assert.rejects(
      requestCompanion(view(), { ...target, ...extra }, true, update, send),
    );
  for (const extra of [
    { kind: "folder" },
    { writable: false },
    { attachment: true },
    { ref: "b".repeat(40) },
    { resourceUri: sidecar.uri },
  ])
    await assert.rejects(
      requestCompanion(view(extra), target, true, update, send),
    );
  for (const extra of [
    { uri: sidecar.uri },
    { path: "Trip one.js" },
    { token: "bad" },
    { viewId: "other" },
    { blob: "" },
    { ifMatch: undefined },
  ])
    await assert.rejects(
      requestCompanion(view(), target, true, { ...update, ...extra }, send),
    );
  assert.equal(count, 0);
});

test("reject substituted runtime locations and wrong response kinds", async () => {
  for (const other of [
    "ws-file://P/other/Trip%20one.xmp",
    "ws-file://P/shots/Trip%20one.js",
    uri,
    "ws-file://Q/shots/Trip%20one.xmp",
  ]) {
    const item = { ...sidecar, uri: other };
    await assert.rejects(
      requestCompanion(view(), target, false, { uri }, async () => ({
        ...snapshot,
        sidecar: item,
      })),
    );
    await assert.rejects(
      requestCompanion(view(), target, true, update, async () => item),
    );
  }
  await assert.rejects(
    requestCompanion(view(), target, false, { uri }, async () => ({
      ...snapshot,
      primary: null,
    })),
  );
  await assert.rejects(
    requestCompanion(view(), target, true, update, async () => snapshot),
  );
});

test("read-only, save-only and revoked views cannot submit a sidecar write", async (t) => {
  const state = {
    state: "active",
    writable: false,
    canComment: false,
    attachment: false,
  };
  t.mock.method(globalThis, "fetch", async () => Response.json(state));
  const access = viewAccess("ticket", uri, true);
  const write = () =>
    access.assertAllowed("work-system/files/writeCompanion", update);
  await access.refresh();
  assert.throws(write);
  state.writable = true;
  await access.refresh();
  write();
  state.state = "save_only";
  await access.refresh();
  assert.throws(write);
  assert.throws(() =>
    access.assertAllowed("work-system/files/companions", { uri }),
  );
  access.revoke();
  assert.throws(write);
});
