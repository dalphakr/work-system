import assert from "node:assert/strict";
import test from "node:test";
import { attachmentExcerpt } from "@work-system/markdown/syntax";
import { filePosition } from "./file-position.ts";

test("an attachment keeps the first visible paragraph intact and retains link definitions", () => {
  assert.equal(
    attachmentExcerpt(
      "# Notes\n\n<!-- hidden -->\n\n[Design][spec]\nsecond line\n\nLater\n\n[spec]: docs/spec.md",
    ),
    "[Design][spec]\nsecond line\n\n[spec]: docs/spec.md",
  );
  assert.equal(attachmentExcerpt("    a\n\n    b"), "    a\n\n    b");
  assert.equal(attachmentExcerpt("<!-- hidden -->"), "");
});
function fixture(widgetState, restore = true) {
  const saved = [];
  const position = filePosition(
    {
      widgetState,
      async setWidgetState(s) {
        saved.push(s);
      },
    },
    restore,
  );
  return { saved, position };
}
test("each frame restores just its own selection and never stores document data", () => {
  const first = fixture({
    markdown: 1,
    top: 230,
    selection: { anchor: 14, head: 9 },
  });
  const next = fixture(null);
  assert.deepEqual(first.position.selection.read(), { anchor: 14, head: 9 });
  assert.equal(next.position.selection.read(), undefined);
  first.position.selection.save({ anchor: 1, head: 5, text: "private" });
  first.position.flush();
  assert.deepEqual(first.saved, [
    { markdown: 1, top: 230, selection: { anchor: 1, head: 5 } },
  ]);
  assert.deepEqual(next.saved, []);
});

test("do not restore unrelated state, invalid offsets, or the location of a replaced file", () => {
  for (const [value, restore] of [
    [{ markdown: 1, top: 50, selection: { anchor: 1, head: 1 } }, false],
    [{ markdown: 1, top: -1 }, true],
    [{ markdown: 1, top: 4, file: "a" }, true],
    [{ other: 1 }, true],
  ]) {
    const { position, saved } = fixture(value, restore);
    assert.equal(position.selection.read(), undefined);
    position.selection.save({ anchor: 4, head: 4 });
    position.flush();
    assert.equal(saved[0].top, 0);
  }
  assert.equal(filePosition(undefined, true), undefined);
});
test("an old frame cannot publish delayed selection changes into a new document", async () => {
  const { position, saved } = fixture(null);
  position.selection.save({ anchor: 10, head: 14 });
  position.dispose();
  position.selection.save({ anchor: 16, head: 18 });
  position.flush();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(saved, []);
});
