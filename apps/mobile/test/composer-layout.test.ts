import assert from "node:assert/strict";
import test from "node:test";
import {
  editorLines,
  stripPitch,
  suggestionRoom,
} from "../src/composer-layout.ts";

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

test("tight mention results yield their heading before losing the first row", () => {
  assert.deepEqual(suggestionRoom(115, 28, 86), { tight: false, reserve: 114 });
  assert.deepEqual(suggestionRoom(91, 28, 86), { tight: true, reserve: 86 });
  assert.deepEqual(suggestionRoom(70, 44, 62), { tight: true, reserve: 62 });
  assert.deepEqual(suggestionRoom(32, 44, 62), { tight: true, reserve: 32 });
});

test("the formatting strip reserves Send and never shrinks the first two targets", () => {
  for (const hit of [44, 48]) {
    for (const width of [320, 402, 412, 430]) {
      const strip = width - 32 - 4 - 3 * hit - 9;
      const pitch = stripPitch(strip, hit, 11);
      assert.ok(pitch >= hit);
      assert.ok(2 * pitch <= strip);
      const partial = (strip / pitch) % 1;
      assert.ok(partial >= 0.3 && partial <= 0.8);
    }
  }
});

test("a following draft gives the newest failure room without losing its last two lines", () => {
  assert.equal(editorLines(280, 159, 24, false), 3);
  assert.equal(editorLines(280, 159, 24, false, 94), 2);
  assert.equal(editorLines(280, 159, 24, false, 44), 3);
  assert.equal(editorLines(436, 319, 24, false, 94), 5);
  assert.equal(editorLines(436, 176, 48, false, 118), 2);
  assert.equal(editorLines(280, 96, 24, true, 94), 1);
});
