import assert from "node:assert/strict";
import test from "node:test";
import { App } from "@modelcontextprotocol/ext-apps";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { pluginBridge } from "@work-system/protocol/plugins";
import { watchFilePage } from "../src/features/plugins/page-position.ts";
import {
  attachmentFileLocation,
  fileVisitKey,
  pluginWidgetLocation,
  readFrameWidget,
  saveFrameWidget,
  setFrameFilePage,
} from "../src/frame-file-page.ts";
import { finishHistoryCheck, historyTargets } from "../src/history-access.ts";
import {
  close,
  current,
  duplicateFrame,
  fresh,
  jump,
  navigate,
  restore,
  serialize,
} from "../src/layout.ts";

const method = "work-system/notifications/page-changed";
const target = {
  source: "installed",
  pluginId: "pdf",
  entrypoint: "file",
  projectId: "A",
  filePath: "design.v1.pdf",
  fileSource: "remote",
  ref: "a".repeat(40),
  refOrigin: { kind: "pull", pullId: "pr-1" },
  page: 3,
};
const location = {
  kind: "plugin",
  id: JSON.stringify(target),
  title: "Design",
};
const linked = {
  projectId: target.projectId,
  path: target.filePath,
  ref: target.ref,
  refOrigin: target.refOrigin,
};
const view = {
  pluginId: target.pluginId,
  entrypoint: "file",
  hostContext: { file: linked },
};

test("the PDF page notification replaces only its visit and survives back and shell restoration", async (t) => {
  const state = fresh(location),
    id = state.focus,
    frame = state.frames[id];
  const initialVisits = structuredClone(state.visits);
  const key = fileVisitKey(location);
  const widgetLocation = pluginWidgetLocation(location);
  const app = new App(
    { name: "PDF", version: "test" },
    {},
    { autoResize: false },
  );
  const bridge = new AppBridge(
    null,
    { name: "Work System", version: "test" },
    {},
  );
  const [host, guest] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await app.close();
    await bridge.close();
  });
  let active = true;
  watchFilePage(
    bridge,
    target,
    view,
    () => active,
    (page) => setFrameFilePage(state, id, 0, key, page),
  );
  await bridge.connect(host);
  await app.connect(guest);
  const emit = async (page) => {
    await app.notification({ method, params: { page } });
    await new Promise((resolve) => setImmediate(resolve));
  };
  assert.equal(JSON.parse(current(frame).id).page, 3);
  await emit(2);
  assert.deepEqual(JSON.parse(current(frame).id), { ...target, page: 2 });
  assert.deepEqual(state.visits, initialVisits);
  assert.equal(fileVisitKey(current(frame)), key);
  assert.equal(pluginWidgetLocation(current(frame)), widgetLocation);
  assert.notEqual(
    pluginWidgetLocation({
      ...location,
      id: JSON.stringify({ ...target, ref: "b".repeat(40) }),
    }),
    widgetLocation,
  );
  assert.equal(frame.entries.length, 1);
  active = false;
  await emit(7);
  assert.equal(JSON.parse(current(frame).id).page, 2);
  const next = { ...location, id: JSON.stringify({ ...target, page: 8 }) };
  navigate(state, id, next, { target: "current" }, {});
  active = true;
  await emit(4);
  assert.equal(JSON.parse(current(frame).id).page, 8);
  jump(state, id, 0);
  assert.equal(JSON.parse(current(frame).id).page, 2);
  const saved = restore(serialize(state));
  assert.equal(JSON.parse(current(saved.frames[id]).id).page, 2);
  assert.deepEqual(
    saved.frames[id].entries.map((v) => JSON.parse(v.id).page),
    [2, 8],
  );
});

test("project, pull origin, installation and attachment identity isolate late page reports", () => {
  const first = {
    kind: "file",
    id: JSON.stringify({
      projectId: "A",
      path: "a.pdf",
      ref: target.ref,
      refOrigin: target.refOrigin,
    }),
  };
  const file = fresh(first),
    id = file.focus;
  setFrameFilePage(file, id, 0, fileVisitKey(first), 2);
  assert.deepEqual(JSON.parse(current(file.frames[id]).id), {
    ...JSON.parse(first.id),
    page: 2,
  });
  for (const change of [
    { projectId: "B" },
    { path: "b.pdf" },
    { ref: "b".repeat(40) },
    { refOrigin: { kind: "project" } },
  ]) {
    setFrameFilePage(
      file,
      id,
      0,
      fileVisitKey({
        ...first,
        id: JSON.stringify({ ...JSON.parse(first.id), ...change }),
      }),
      9,
    );
    assert.equal(JSON.parse(current(file.frames[id]).id).page, 2);
  }
  const att = {
    kind: "file",
    id: JSON.stringify({
      attachmentId: "12345678-1234-4123-8123-123456789abc",
    }),
  };
  const s = fresh(att);
  setFrameFilePage(s, s.focus, 0, fileVisitKey(att), 2);
  assert.deepEqual(JSON.parse(current(s.frames[s.focus]).id), {
    ...JSON.parse(att.id),
    page: 2,
  });
  for (const page of [0, -1, 1.2, "2", Infinity, 2 ** 53]) {
    assert.equal(pluginBridge[method].safeParse({ page }).success, false);
    setFrameFilePage(s, s.focus, 0, fileVisitKey(att), page);
    assert.equal(JSON.parse(current(s.frames[s.focus]).id).page, 2);
  }
  const preview = { ...target, entrypoint: "preview" };
  for (const [opening, actual] of [
    [preview, view],
    [target, { ...view, entrypoint: "preview" }],
    [target, { ...view, pluginId: "other" }],
    [{ ...target, ref: "b".repeat(40) }, view],
    [{ ...target, filePath: "another.pdf" }, view],
    [{ ...target, refOrigin: { kind: "pull", pullId: "different" } }, view],
  ]) {
    watchFilePage(
      { setNotificationHandler: () => assert.fail("Unexpected page listener") },
      opening,
      actual,
      () => true,
      () => assert.fail(),
    );
  }
});

test("a direct attachment reopens with its own page and preserves the local route", () => {
  const attachmentId = "12345678-1234-4123-8123-123456789abc";
  const at = (extra = {}) => ({
    kind: "file",
    id: JSON.stringify({ attachmentId, ...extra }),
  });
  assert.deepEqual(attachmentFileLocation(at()), { attachmentId });
  assert.deepEqual(attachmentFileLocation(at({ page: 2 })), {
    attachmentId,
    page: 2,
  });
  assert.deepEqual(
    attachmentFileLocation(at({ attachmentSource: "local", page: 2 })),
    {
      attachmentId,
      attachmentSource: "local",
      page: 2,
    },
  );
  const invalid = attachmentFileLocation(
    at({ attachmentSource: "local", page: -1 }),
  );
  assert.equal(invalid.page, undefined);
  assert.equal(invalid.attachmentSource, "local");
  assert.equal(
    attachmentFileLocation(at({ attachmentId: "invalid" })),
    undefined,
  );
  const open = {
    source: "installed",
    pluginId: "pdf",
    entrypoint: "file",
    attachmentId,
  };
  const granted = { ...view, hostContext: { file: { attachmentId } } };
  let registered = 0;
  const handlers = {
    setNotificationHandler: () => {
      registered++;
    },
  };
  watchFilePage(
    handlers,
    open,
    granted,
    () => true,
    () => {},
  );
  assert.equal(registered, 1);
  watchFilePage(
    handlers,
    { ...open, attachmentId: "other" },
    granted,
    () => true,
    () => {},
  );
  assert.equal(registered, 1);
});

test("closing a PDF leaves its duplicate and its closed visit immune to late reports", () => {
  const state = fresh(location);
  const first = state.focus;
  const key = fileVisitKey(location);
  duplicateFrame(state, first);
  const second = state.focus;
  assert.notEqual(first, second);
  setFrameFilePage(state, first, 0, key, 2);
  assert.equal(JSON.parse(current(state.frames[second]).id).page, 3);
  close(state, first);
  setFrameFilePage(state, first, 0, key, 9);
  assert.equal(JSON.parse(current(state.closed[0]).id).page, 2);
  assert.equal(JSON.parse(current(state.frames[second]).id).page, 3);
});

test("a default File tab owns its position across tab changes and PDF page updates", () => {
  for (const address of [
    { projectId: "A", path: "local/file.pdf", source: "local", page: 3 },
    { attachmentId: "e8f88fee-17c0-45d7-9f0f-f81e434b7cba", page: 3 },
  ]) {
    const state = fresh({
      kind: "file",
      id: JSON.stringify(address),
      title: "PDF",
    });
    const id = state.focus;
    const entry = state.frames[id].entries[0];
    const key = pluginWidgetLocation(entry);
    assert.ok(key);
    assert.equal(key, fileVisitKey(entry));
    const scope = "reader/installed-pdf/r1";
    const position = { page: 8, scale: 2, offset: 0.37 };
    saveFrameWidget(state, id, 0, key, position, scope);
    setFrameFilePage(state, id, 0, key, 8);
    navigate(
      state,
      id,
      { kind: "channel", id: "other", title: "Other" },
      { target: "new-tab" },
      {},
    );
    const saved = restore(serialize(state));
    const back = saved.frames[id].entries[0];
    // Re-check access on relaunch before accepting a new position.
    const targets = historyTargets(saved);
    if (saved.historyAccess)
      finishHistoryCheck(
        saved,
        saved.historyAccess.epoch,
        targets,
        targets.map(() => true),
      );
    assert.deepEqual(readFrameWidget(back, key, scope), position);
    assert.equal(readFrameWidget(back, key, "reader/installed-pdf/r2"), null);
    assert.equal(readFrameWidget(back, key), null);
    assert.equal(readFrameWidget(back, key + "-other", scope), null);
    // An earlier read of the same entry must not attach its state to a different file.
    const otherKey = pluginWidgetLocation({
      kind: "file",
      id: JSON.stringify({ ...address, ref: "b".repeat(40) }),
    });
    saveFrameWidget(saved, id, 0, otherKey, { page: 20 }, scope);
    assert.deepEqual(readFrameWidget(back, key, scope), position);
    saveFrameWidget(saved, id, 0, key, null, scope);
    assert.equal(readFrameWidget(back, key, scope), null);
  }
  assert.equal(
    pluginWidgetLocation({ kind: "file", id: "malformed" }),
    undefined,
  );
});
