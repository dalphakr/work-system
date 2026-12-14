import assert from "node:assert/strict";
import test from "node:test";
import { rowInput } from "../src/features/plugins/file-row.ts";
import { referenceDestination } from "../src/features/plugins/reference-target.ts";

const raw = "[[brief.md]]";
const chip = { target: raw, element: "chip" };
const file = {
  name: "Plan.md",
  path: "docs/Plan.md",
  resourceUri: "ws-file://DEMO/docs/Plan.md",
  projectId: "demo",
};
const signal = new AbortController().signal;

test("a chip gesture is consumed once by its focused frame and exact target", () => {
  let now = 0;
  const inputs = rowInput(() => now);
  const longPress = { ...chip, gesture: "longPress" };
  inputs.observe("hold", null, chip);
  now = 500;
  assert.equal(
    inputs.consumeReference("work-system/open", longPress, true).target,
    raw,
  );
  assert.throws(
    () => inputs.consumeReference("work-system/open", longPress, true),
    { code: "forbidden" },
  );
  for (const [request, focused] of [
    [{ ...chip, gesture: "keyboard" }, false],
    [{ ...chip, gesture: "click" }, true],
    [{ ...chip, gesture: "keyboard", target: "[[other.md]]" }, true],
  ]) {
    inputs.observe("keyboard", null, chip);
    assert.throws(
      () => inputs.consumeReference("work-system/open", request, focused),
      { code: "forbidden" },
    );
  }
});
test("context menus require the observed coordinates and share the open budget", () => {
  const inputs = rowInput(() => 50);
  const menu = { ...chip, x: 20, y: 30 };
  inputs.observe("contextMenu", null, chip, 20, 30);
  assert.throws(
    () =>
      inputs.consumeReference(
        "work-system/contextMenu",
        { ...menu, y: 31 },
        true,
      ),
    { code: "forbidden" },
  );
  for (let i = 0; i < 5; i++) {
    inputs.observe("contextMenu", null, chip, 20, 30);
    assert.deepEqual(
      inputs.consumeReference("work-system/contextMenu", menu, true).point,
      { x: 20, y: 30 },
    );
  }
  inputs.observe("click", null, chip);
  assert.throws(
    () =>
      inputs.consumeReference(
        "work-system/open",
        { ...chip, gesture: "click" },
        true,
      ),
    { code: "forbidden" },
  );
});
test("a relayed context menu survives mouse release but loses authorization on blur, another target, or expiry", () => {
  let now = 0;
  const inputs = rowInput(() => now);
  const method = "work-system/contextMenu";
  const menu = { ...chip, x: 33, y: 17 };
  const contextMenu = () => inputs.observe("contextMenu", null, chip, 33, 17);
  const release = () => inputs.observe("release", null);
  for (const rightClick of [
    () => {
      contextMenu();
      release();
    },
    () => {
      release();
      contextMenu();
    },
  ]) {
    rightClick();
    assert.deepEqual(inputs.consumeReference(method, menu, true).point, {
      x: 33,
      y: 17,
    });
    assert.throws(() => inputs.consumeReference(method, menu, true), {
      code: "forbidden",
    });
  }
  for (const [after, params, focused] of [
    [() => inputs.observe("cancel", null), menu, true],
    [release, menu, false],
    [release, { ...menu, target: "[[other.md]]" }, true],
    [release, { ...menu, y: 18 }, true],
    [
      () => {
        now += 1501;
      },
      menu,
      true,
    ],
  ]) {
    contextMenu();
    after();
    assert.throws(() => inputs.consumeReference(method, params, focused), {
      code: "forbidden",
    });
  }
  inputs.observe("hold", null, chip);
  release();
  now += 500;
  assert.throws(
    () =>
      inputs.consumeReference(
        "work-system/open",
        { ...chip, gesture: "longPress" },
        true,
      ),
    { code: "forbidden" },
  );
});
test("wiki chip navigation resolves against the bound file and rechecks the current view", async () => {
  let readable = true;
  const lookup = async (command, input) => {
    assert.equal(command.name, "plugin.resolveLinks");
    assert.deepEqual(input, {
      viewId: "parent",
      targets: [{ kind: "file", id: "ws-file://DEMO/docs/brief.md" }],
    });
    return {
      items: [
        readable
          ? { found: true, kind: "file", name: "brief.md", icon: "file-text" }
          : { found: false },
      ],
    };
  };
  const resolve = () =>
    referenceDestination(
      raw,
      file,
      false,
      "parent",
      "https://workspace.test",
      signal,
      lookup,
    );
  assert.equal((await resolve()).resource.filePath, "docs/brief.md");
  readable = false;
  await assert.rejects(resolve(), { code: "not_found" });
});

test("a comment gesture belongs to the focused highlight, its IDs and its coordinates", () => {
  let now = 100;
  const input = rowInput(() => now);
  const ids = ["owner-comment", "status-comment"];
  const observe = (gesture) =>
    input.observe(gesture, null, null, 10, 12, JSON.stringify(ids));
  const request = { threadIds: ids, gesture: "click", x: 10, y: 12 };
  for (const [altered, focus] of [
    [{ ...request, threadIds: ["other"] }, true],
    [{ ...request, x: 25 }, true],
    [request, false],
  ]) {
    observe("click");
    assert.throws(() => input.consumeComments(altered, focus), {
      code: "forbidden",
    });
  }
  observe("keyboard");
  assert.deepEqual(
    input.consumeComments({ ...request, gesture: "keyboard" }, true).threadIds,
    ids,
  );
  assert.throws(() => input.consumeComments(request, true), {
    code: "forbidden",
  });
  observe("hold");
  now += 500;
  assert.equal(
    input.consumeComments({ ...request, gesture: "longPress" }, true).gesture,
    "longPress",
  );
  observe("click");
  now += 1600;
  assert.throws(() => input.consumeComments(request, true), {
    code: "forbidden",
  });
});
