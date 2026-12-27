import assert from "node:assert/strict";
import test from "node:test";
import { editorLines } from "../src/composer-layout.ts";

test("a reply cedes whole lines to the mention list above an open keyboard", () => {
  assert.equal(editorLines(740, 650, 24, false), 6);
  assert.equal(editorLines(430, 280, 24, false), 5);
  assert.equal(editorLines(226, 148, 24, false), 3);
  assert.equal(editorLines(226, 60, 24, true), 2);
  assert.equal(editorLines(226, 42, 24, true), 1);
});

test("larger text keeps a full caret line when the issue fields wrap", () => {
  assert.equal(editorLines(260, 98, 48, false), 2);
  assert.equal(editorLines(260, 70, 48, false), 1);
  assert.equal(editorLines(260, 34, 48, false), 2);
  assert.equal(editorLines(260, 34, 48, true), 1);
});
