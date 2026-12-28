import assert from "node:assert/strict";
import test from "node:test";
import {
  caretOffset,
  compactReply,
  deliveryClearance,
  editorLines,
  formatSlots,
  issueFieldFit,
  mentionRoom,
  suggestionRoom,
  suggestionShift,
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

test("formatting reserves a whole paging target, and none when every command fits", () => {
  for (const [phone, hit, count] of [
    [320, 44, 5],
    [320, 48, 4],
    [402, 44, 7],
    [412, 48, 6],
  ] as const) {
    const space = phone - 32 - 4;
    assert.equal(formatSlots(space, hit, 11), count);
    assert.ok((count + 1) * hit <= space);
    assert.ok((count + 2) * hit > space);
  }
  assert.equal(formatSlots(11 * 48, 48, 11), 11);
  assert.equal(formatSlots(11 * 48 - 1, 48, 11), 9);
});

test("short enlarged replies keep two tools between Formatting and Send at 320", () => {
  assert.equal(compactReply(329, 24, true), true);
  assert.equal(compactReply(330, 24, true), false);
  assert.equal(compactReply(278, 16, true), false);
  assert.equal(compactReply(278, 32, false), false);
  for (const hit of [44, 48]) {
    const room = 320 - 32 - 3 * hit;
    const shown = formatSlots(room, hit, 11);
    assert.equal(shown, 2);
    assert.ok((shown + 1) * hit <= room);
  }
  assert.equal(caretOffset(46, 40, 44, 44), 44);
});

test("reply fields keep the date and expose both values at 320 with double text", () => {
  for (const hit of [44, 48]) {
    assert.equal(issueFieldFit(370, hit, 16, 68, 47, 35, 58), "full");
    assert.equal(issueFieldFit(288, hit, 16, 68, 47, 35, 58), "tight");
    assert.equal(issueFieldFit(288, hit, 16, 68, 47, 35, 46), "tight");
    assert.equal(issueFieldFit(288, hit, 32, 136, 94, 70, 92), "paired");
    assert.equal(issueFieldFit(288, hit, 32, 136, 94, 175, 116), "paired");
    assert.equal(
      issueFieldFit(370, hit, 32, 136, 94, 70, 116),
      "priority-icon",
    );
    assert.equal(issueFieldFit(370, hit, 32, 136, 94, 175, 116), "icons");
  }
});

test("mention groups keep a sticky heading and the filtered result yields space to the draft", () => {
  assert.deepEqual(mentionRoom(160, 36, 56, 56), {
    tight: false,
    reserve: 156,
  });
  assert.deepEqual(mentionRoom(120, 36, 56, 56), {
    tight: false,
    reserve: 120,
  });
  assert.deepEqual(mentionRoom(110, 0, 56, 0), { tight: false, reserve: 58 });
  assert.deepEqual(mentionRoom(72, 36, 56, 56), { tight: true, reserve: 72 });
});

test("three people clear the caret and the compact list yields a whole row", () => {
  assert.deepEqual(mentionRoom(235, 28, 48, 48, 48, 10), {
    tight: false,
    reserve: 182,
  });
  assert.equal(mentionRoom(182, 28, 48, 48, 48, 10).reserve, 182);
  assert.equal(mentionRoom(181, 28, 48, 48, 48, 10).reserve, 134);
  assert.equal(mentionRoom(196, 28, 48, 48, 70, 10).reserve, 134);
  assert.equal(mentionRoom(156, 36, 56, 56, 56).reserve, 156);
  assert.equal(mentionRoom(212, 36, 56, 56, 56).reserve, 212);
});

test("keyboard navigation clears the active group heading in both directions", () => {
  assert.equal(suggestionShift(14, 44, 180, 20), -6);
  assert.equal(suggestionShift(20, 44, 180, 20), 0);
  assert.equal(suggestionShift(20, 48, 180, 28), -8);
  assert.equal(suggestionShift(144, 44, 180, 20), 8);
  assert.equal(suggestionShift(36, 114, 154, 36), 0);
  assert.equal(suggestionShift(100, 140, 154, 36), 64);
  assert.equal(suggestionShift(0, 56, 56, 0), 0);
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
