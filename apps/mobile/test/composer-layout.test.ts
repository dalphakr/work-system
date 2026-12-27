import assert from "node:assert/strict";
import test from "node:test";
import {
  caretOffset,
  deliveryClearance,
  editorLines,
  stripPitch,
  suggestionRoom,
  uploadRoom,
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

test("the last failed reply line fits above two complete draft lines", () => {
  const reply = 24 + 6 + 16 + 8 + 40 + 8 + 8;
  assert.equal(editorLines(285, 168, 24, false, reply), 2);
  assert.equal(editorLines(278, 151, 24, false, reply), 2);
  assert.equal(editorLines(434, 317, 24, false, reply), 5);
});

test("caret scrolling restores line boxes without moving a visible insertion point", () => {
  assert.equal(caretOffset(50, 20, 48, 24), 24);
  assert.equal(caretOffset(-22, 20, 48, 24), -24);
  assert.equal(caretOffset(26, 20, 48, 24), 0);
  assert.equal(caretOffset(2, 20, 48, 24), 0);
  assert.equal(caretOffset(52, 40, 48, 48), 48);
});

test("a pinned upload keeps the caret and controls above a short keyboard", () => {
  assert.deepEqual(uploadRoom(269, 96, 24, 90), { pin: true, reserve: 56 });
  assert.deepEqual(uploadRoom(262, 100, 24, 98), { pin: true, reserve: 40 });
  assert.deepEqual(uploadRoom(473, 190, 48, 142), { pin: true, reserve: 93 });
  assert.deepEqual(uploadRoom(221, 100, 24, 98), { pin: false, reserve: 0 });
  assert.deepEqual(uploadRoom(262, 0, 24, 98), { pin: false, reserve: 0 });
});

test("the narrow Android keyboard keeps the failed text above a separate channel or reply draft", () => {
  const space = 370 - 92;
  const pitch = 24;
  const feedback = 6 + 16 + 8 + 40;
  const channel = space - 16 - 11 - 2 - 50;
  const reply = channel - 48;
  for (const [room, expectedLines, expectedTrim] of [
    [channel, 3, 0],
    [reply, 2, 7],
  ] as const) {
    const { keep, trim } = deliveryClearance(
      feedback,
      pitch,
      16,
      room - 2 * pitch,
    );
    const lines = editorLines(space, room, pitch, false, keep);
    assert.equal(trim, expectedTrim);
    assert.equal(lines, expectedLines);
    assert.ok(room - lines * pitch >= feedback + 20 + 20 - trim);
  }
});

test("a longer reason can consume the remaining end space but never the two draft lines", () => {
  const { keep, trim } = deliveryClearance(86, 24, 16, 103);
  assert.equal(trim, 12);
  assert.equal(editorLines(278, 151, 24, false, keep), 2);
  assert.ok(86 + 20 - trim <= 103);
  const expanded = deliveryClearance(70, 24, 16, 317 - 48);
  assert.equal(expanded.trim, 0);
  assert.equal(editorLines(434, 317, 24, false, expanded.keep), 5);
});
