import assert from "node:assert/strict";
import test from "node:test";
import { assetOperations } from "./asset-operations.ts";
import { writeMarkdownFile } from "./file-resource.ts";
import { MarkdownFileSync } from "./file-sync.ts";

const uri = "ws-file://fixture/document.md";
const initial = { text: "Draft", etag: "old", revision: 4 };

function fixture({ prepare, write } = {}) {
  const calls = [];
  const notices = [];
  const host = {
    async request(method, params) {
      calls.push([method, params]);
      if (method === "openai/resources/write")
        return write
          ? write(params)
          : { etag: "saved", revision: params.revision };
      if (method === "work-system/assets.paste")
        return prepare
          ? prepare(params)
          : { operationId: params.operationId, path: "assets/paste.png" };
      return {};
    },
  };
  let state;
  const sync = new MarkdownFileSync(
    {
      async read() {
        return initial;
      },
      write: (file) => writeMarkdownFile(host, uri, file),
      async readDraft() {
        return null;
      },
      editing() {},
      readOnlyNotice() {},
    },
    true,
    (value) => {
      state = value;
    },
  );
  const assets = assetOperations(host, sync, (message) =>
    notices.push(message),
  );
  return {
    assets,
    sync,
    calls,
    notices,
    get state() {
      return state;
    },
    async ready(t) {
      t.after(() => {
        assets.dispose();
        sync.dispose();
      });
      await sync.load();
    },
    stage() {
      const controller = new AbortController();
      let provisional = "";
      let committed = false;
      return {
        signal: controller.signal,
        get committed() {
          return committed;
        },
        insert(media) {
          assert.equal(controller.signal.aborted, false);
          provisional = media.map(({ uri }) => `\n![](${uri})`).join("");
          sync.edit(state.text + provisional);
          return true;
        },
        complete() {
          committed = true;
        },
        cancel() {
          if (controller.signal.aborted || committed) return;
          controller.abort();
          if (provisional) sync.edit(state.text.replace(provisional, ""));
        },
      };
    },
  };
}

const image = new File(["sample"], "pasted.png", { type: "image/png" });
const id = () => crypto.randomUUID();

async function startDrop(f, stage = f.stage()) {
  const input = {
    operationId: id(),
    revision: 4,
    selectionEpoch: 1,
    x: 1,
    y: 2,
  };
  f.assets.selectionChanged(input.selectionEpoch);
  await Promise.resolve();
  assert.deepEqual(f.calls.shift(), [
    "work-system/assets.selection",
    { selectionEpoch: 1, revision: 4 },
  ]);
  assert.deepEqual(
    f.assets.dropStart(input, (x, y) => {
      assert.deepEqual([x, y], [1, 2]);
      return stage;
    }),
    { accepted: true },
  );
  return input;
}

test("matches the original paste input and writes its image with the next revision", async (t) => {
  const f = fixture();
  await f.ready(t);
  for (const revision of [4, 5]) {
    const inputId = id();
    const operationId = id();
    const stage = f.stage();
    f.assets.paste(inputId, [image], stage);
    assert.equal(f.calls.length, (revision - 4) * 2);
    await f.assets.pasteReady({ inputId, operationId, revision });
    assert.equal(stage.committed, true);
    assert.deepEqual(f.calls.slice(-2), [
      [
        "work-system/assets.paste",
        { operationId, revision, data: "c2FtcGxl", mimeType: "image/png" },
      ],
      [
        "openai/resources/write",
        {
          uri,
          ifMatch: revision === 4 ? "old" : "saved",
          text: `Draft${"\n![](assets/paste.png)".repeat(revision - 3)}`,
          revision: revision + 1,
          assetOperationIds: [operationId],
        },
      ],
    ]);
  }
});

test("cancels a paste when the stored selection or original revision changes", async (t) => {
  const f = fixture();
  await f.ready(t);
  const first = { inputId: id(), operationId: id(), revision: 4 };
  const moved = f.stage();
  f.assets.paste(first.inputId, [image], moved);
  moved.cancel();
  await f.assets.pasteReady(first);
  const second = { inputId: id(), operationId: id(), revision: 4 };
  f.assets.paste(second.inputId, [image], f.stage());
  f.sync.edit("Existing edit");
  await f.assets.pasteReady(second);
  const third = { inputId: id(), operationId: id(), revision: 4 };
  f.assets.paste(third.inputId, [image], f.stage());
  await f.assets.pasteReady(third);
  assert.deepEqual(f.calls, [
    ["work-system/assets.cancel", { operationId: first.operationId }],
    ["work-system/assets.cancel", { operationId: second.operationId }],
    ["work-system/assets.cancel", { operationId: third.operationId }],
  ]);
  assert.equal(f.state.text, "Existing edit");
});

test("commits a batch of dropped paths once and rejects a stale batch", async (t) => {
  const f = fixture();
  await f.ready(t);
  const started = await startDrop(f);
  assert.deepEqual(
    f.assets.dropStart(started, () =>
      assert.fail("A duplicate start tried to reserve a second location."),
    ),
    { accepted: true },
  );
  const dropped = {
    operationId: started.operationId,
    revision: 4,
    x: 20,
    y: 50,
    paths: ["assets/one.png", "assets/two.png"],
  };
  await f.assets.dropReady(dropped);
  await f.assets.dropReady(dropped);
  const stale = { ...dropped, operationId: id() };
  assert.deepEqual(
    f.assets.dropStart({ ...started, operationId: stale.operationId }, () =>
      assert.fail("A stale revision tried to reserve a location."),
    ),
    { accepted: false },
  );
  await f.assets.dropReady(stale);
  assert.deepEqual(f.calls, [
    [
      "openai/resources/write",
      {
        uri,
        ifMatch: "old",
        revision: 5,
        text: "Draft\n![](assets/one.png)\n![](assets/two.png)",
        assetOperationIds: [dropped.operationId],
      },
    ],
    ["work-system/assets.cancel", { operationId: stale.operationId }],
  ]);
});

test("cancels the original drop when only the selection moves during preparation", async (t) => {
  const f = fixture();
  await f.ready(t);
  const stage = f.stage();
  const started = await startDrop(f, stage);
  f.assets.selectionChanged(2);
  assert.equal(stage.signal.aborted, true);
  await f.assets.dropReady({
    operationId: started.operationId,
    revision: 4,
    x: started.x,
    y: started.y,
    paths: ["assets/late.png"],
  });
  const stale = { ...started, operationId: id() };
  assert.deepEqual(
    f.assets.dropStart(stale, () =>
      assert.fail("An old selection tried to reserve the new location."),
    ),
    { accepted: false },
  );
  assert.deepEqual(f.calls, [
    ["work-system/assets.cancel", { operationId: started.operationId }],
    ["work-system/assets.selection", { selectionEpoch: 2, revision: 4 }],
  ]);
  assert.equal(f.state.text, initial.text);
});

test("reports the newest epoch with its edited revision and rejects an old report", async (t) => {
  const f = fixture();
  await f.ready(t);
  f.assets.selectionChanged(1);
  f.sync.edit("Keep editing");
  f.assets.selectionRevisionChanged(2);
  f.assets.selectionChanged(1);
  await Promise.resolve();
  assert.deepEqual(f.calls, [
    ["work-system/assets.selection", { selectionEpoch: 2, revision: 5 }],
  ]);
});

test("cancels a success notice that arrives before the start handshake", async (t) => {
  const f = fixture();
  await f.ready(t);
  f.assets.selectionChanged(1);
  await Promise.resolve();
  const start = {
    operationId: id(),
    revision: 4,
    selectionEpoch: 1,
    x: 1,
    y: 2,
  };
  await f.assets.dropReady({
    operationId: start.operationId,
    revision: 4,
    x: 1,
    y: 2,
    paths: ["assets/out-of-order.png"],
  });
  assert.deepEqual(
    f.assets.dropStart(start, () =>
      assert.fail("An already canceled operation tried to reserve a location."),
    ),
    { accepted: false },
  );
  assert.deepEqual(f.calls.at(-1), [
    "work-system/assets.cancel",
    { operationId: start.operationId },
  ]);
  assert.equal(f.state.text, initial.text);
});

test("cancels a failed image write and preserves the edit made during it", async (t) => {
  let refuse;
  const inFlight = new Promise((_, reject) => {
    refuse = reject;
  });
  const f = fixture({ write: () => inFlight });
  await f.ready(t);
  const { operationId } = await startDrop(f);
  const writing = f.assets.dropReady({
    operationId,
    revision: 4,
    x: 1,
    y: 2,
    paths: ["assets/staged.png"],
  });
  assert.match(f.state.text, /staged\.png/);
  f.sync.edit(`${f.state.text}\nKeep this edit`);
  refuse(Object.assign(new Error("Changed file"), { code: "conflict" }));
  await writing;
  assert.equal(f.state.text, "Draft\nKeep this edit");
  assert.equal(f.state.problem, "conflict");
  assert.deepEqual(f.calls.at(-1), [
    "work-system/assets.cancel",
    { operationId },
  ]);
});

test("retires an in-flight preparation after the view source changes", async (t) => {
  let prepared;
  let preparing;
  const response = new Promise((resolve) => {
    prepared = resolve;
  });
  const observed = new Promise((resolve) => {
    preparing = resolve;
  });
  const f = fixture({
    prepare(params) {
      preparing(params);
      return response;
    },
  });
  await f.ready(t);
  const input = { inputId: id(), operationId: id(), revision: 4 };
  const stage = f.stage();
  f.assets.paste(input.inputId, [image], stage);
  const pending = f.assets.pasteReady(input);
  await observed;
  f.assets.cancelPending();
  await f.sync.changed("sourceChanged");
  prepared({ operationId: input.operationId, path: "assets/old-source.png" });
  await pending;
  assert.equal(stage.signal.aborted, true);
  assert.equal(f.state.text, initial.text);
  assert.equal(f.state.problem, "source-changed");
  assert.deepEqual(
    f.calls.map(([method]) => method),
    ["work-system/assets.paste", "work-system/assets.cancel"],
  );
});

test("resends the identical image commit when its acknowledgment is lost", async (t) => {
  let tries = 0;
  const f = fixture({
    write(input) {
      if (++tries === 1) throw new Error("Timed out");
      return { etag: "saved", revision: input.revision };
    },
  });
  await f.ready(t);
  const stage = f.stage();
  const { operationId } = await startDrop(f, stage);
  await f.assets.dropReady({
    operationId,
    revision: 4,
    x: 1,
    y: 2,
    paths: ["assets/retry.png"],
  });
  assert.equal(stage.committed, true);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[0], f.calls[1]);
});
