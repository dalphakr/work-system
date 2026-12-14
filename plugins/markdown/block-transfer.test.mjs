import assert from "node:assert/strict";
import test from "node:test";
import { fileBlockTransfer } from "./block-transfer.ts";

test("File forwards only real host-bound inputs and consumes each insertion once", async () => {
  const calls = [];
  const native = new Set();
  const copy = { type: "copy" };
  const drag = { type: "dragstart" };
  const { transfer, deliver, cancel } = fileBlockTransfer(
    { request: async (...args) => calls.push(args) },
    () => ({
      writeMarkdownBlocks: (event) => native.has(event),
      takeMarkdownBlocks: (event) => native.delete(event),
    }),
  );
  assert.equal(transfer.write(copy, "untouched"), false);
  assert.equal(transfer.read(copy), undefined);
  for (const [event, operation] of [
    [copy, "copy"],
    [drag, "drag"],
  ]) {
    native.add(event);
    assert.equal(transfer.write(event, "![flow](assets/flow.png)"), true);
    assert.deepEqual(calls.at(-1), [
      "work-system/clipboard.write",
      { format: "markdownBlocks", operation, text: "![flow](assets/flow.png)" },
    ]);
  }
  const stale = transfer.read(copy);
  cancel();
  const actual = transfer.read(drag);
  assert.equal(transfer.read(drag), undefined);
  deliver("from closed source");
  deliver("![flow](../docs/assets/flow.png)");
  deliver("duplicate");
  assert.equal(await stale, "");
  assert.equal(await actual, "![flow](../docs/assets/flow.png)");
});
