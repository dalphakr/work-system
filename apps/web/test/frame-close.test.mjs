import assert from "node:assert/strict";
import test from "node:test";
import { DocumentSave } from "../src/features/local/document-save.ts";
import { requestFrameClose } from "../src/frame-close.ts";
import { fresh, navigate, reopen } from "../src/layout.ts";

const beforeClose = "work-system:before-close-frame";
const file = { kind: "project-files", id: "notes.md" };

function setup(placement) {
  const state = fresh({ kind: "channel", id: "general" });
  const parent = state.focus;
  navigate(state, parent, file, { target: placement });
  const id = state.focus;
  const target = new EventTarget();
  return {
    state,
    target,
    parent,
    id,
    request(frameId = id) {
      requestFrameClose(target, state, frameId, (update) => update(state));
    },
  };
}

for (const placement of ["new-tab", "split", "floating", "drawer"]) {
  test(`closing a ${placement} waits for the matching file save`, async () => {
    const { id, state, target, parent, request } = setup(placement);
    const write = Promise.withResolvers();
    const save = new DocumentSave(
      { content: "", revision: "a" },
      () => write.promise,
    );
    save.current = "draft";
    let saved;
    target.addEventListener(beforeClose, (event) => {
      assert.equal(event.detail.frameId, id);
      event.preventDefault();
      saved = save.flush().then(event.detail.close);
    });
    request();
    assert.ok(state.frames[id]);
    write.resolve("b");
    await saved;
    assert.equal(save.saved.content, "draft");
    assert.equal(state.frames[id], undefined);
    assert.ok(state.frames[parent]);
  });
}

test("failed save keeps the draft until discard, and approval cannot close a reopened tab", async () => {
  const { id, state, target, request } = setup("new-tab");
  const save = new DocumentSave({ content: "", revision: "a" }, async () => {
    throw Error("disk full");
  });
  save.current = "draft";
  let discard;
  let attempt;
  target.addEventListener(beforeClose, (event) => {
    event.preventDefault();
    attempt = save.flush().catch(() => {
      discard = event.detail.close;
    });
  });
  request();
  await attempt;
  assert.equal(save.current, "draft");
  assert.ok(state.frames[id]);
  discard();
  assert.equal(state.frames[id], undefined);
  reopen(state);
  discard();
  assert.ok(state.frames[id]);
});

test("closing the owner asks its drawer before removing either frame", () => {
  const { id, parent, target, state, request } = setup("drawer");
  let approve;
  const asked = [];
  target.addEventListener(beforeClose, (event) => {
    asked.push(event.detail.frameId);
    if (event.detail.frameId === id) {
      event.preventDefault();
      approve = event.detail.close;
    }
  });
  request(parent);
  assert.deepEqual(asked, [parent, id]);
  assert.ok(state.frames[parent] && state.frames[id]);
  approve();
  assert.ok(!state.frames[parent] && !state.frames[id]);
});

test("a late approval cannot close a different document at the same frame", () => {
  const { id, target, state, request } = setup("floating");
  let approve;
  target.addEventListener(beforeClose, (event) => {
    event.preventDefault();
    approve = event.detail.close;
  });
  request();
  navigate(state, id, { ...file, id: "other.md" }, { target: "current" });
  approve();
  assert.equal(state.dialog, id);
});

test("Close other tabs asks every editor including drawers, cancels atomically, and reopens the last frame with its history", async () => {
  const { requestFrameCloses } = await import("../src/frame-close.ts");
  const { otherMainFrames, current } = await import("../src/layout.ts");
  const { state, target, id, parent } = setup("new-tab");
  const keep = state.tabs.find((t) => t.panes.includes(parent));
  navigate(state, id, { kind: "thread", id: "before" }, { target: "current" });
  navigate(state, id, { kind: "thread", id: "after" }, { target: "current" });
  navigate(state, id, { kind: "project-files" }, { target: "split" });
  const right = state.focus;
  navigate(state, right, { kind: "fileComments" }, { target: "drawer" });
  const drawer = state.focus;
  navigate(state, id, { kind: "threads" }, { target: "floating" });
  const floating = state.focus;
  const ask = [];
  target.addEventListener(beforeClose, (e) => {
    ask.push(e.detail);
    e.preventDefault();
  });
  const closeOthers = () =>
    requestFrameCloses(
      target,
      state,
      otherMainFrames(state, keep.id, "others"),
      (fn) => fn(state),
    );
  closeOthers();
  assert.deepEqual(
    ask.map((r) => r.frameId),
    [id],
  );
  ask[0].close();
  ask[1].close();
  ask[2].cancel();
  ask[2].close();
  assert.deepEqual(
    ask.map((r) => r.frameId),
    [id, right, drawer],
  );
  assert.equal(state.tabs.length, 2);
  assert.ok(state.frames[drawer]);
  assert.equal(state.closed.length, 0);
  closeOthers();
  ask[3].close();
  ask[4].close();
  ask[5].close();
  ask[5].close();
  assert.deepEqual(
    state.tabs.map((t) => t.id),
    [keep.id],
  );
  assert.deepEqual(state.floating, [floating]);
  assert.equal(state.frames[drawer], undefined);
  reopen(state);
  reopen(state);
  assert.equal(current(state.frames[id]).id, "after");
  assert.equal(state.frames[id].entries.at(-2).id, "before");
});
