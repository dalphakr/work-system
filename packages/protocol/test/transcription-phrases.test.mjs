import assert from "node:assert/strict";
import test from "node:test";
import {
  hints,
  improve,
  protectedWord,
} from "../src/transcription-organizer-evidence.ts";

function sample(lines) {
  const turns = lines.map(([speaker, text, uncertain = false], i) => ({
    speaker,
    text,
    uncertain,
    startMs: i * 2000,
    endMs: i * 2000 + 1800,
  }));
  const voices = [...new Set(turns.map((t) => t.speaker))];
  const batch = {
    turns: turns.map((t, i) => [
      i,
      voices.indexOf(t.speaker),
      +t.uncertain,
      t.text,
    ]),
  };
  hints(batch);
  const plan = {
    assignments: new Map(turns.map((_, i) => [i, { topic: 0 }])),
    speakers: new Map(),
  };
  return {
    hints: batch.checkWords ?? [],
    plan,
    apply(id, ...edits) {
      const result = improve(
        id,
        turns[id],
        turns,
        {
          ...plan,
          edits: new Map([[id, edits]]),
        },
        [],
      );
      assert.equal(turns[id].text, lines[id][1]);
      return result;
    },
  };
}

test("the two AMI questions need separate model edits and same-topic evidence", () => {
  const lines = [
    ["s2", "Are we still going to go for a dump into a day's place?", true],
    ["unknown", "Hmm?", true],
    ["s2", "Are we still going to dump it into a day's place?"],
    [
      "s2",
      "Because if we are, I reckon we should all read our classic database.",
    ],
    [
      "unknown",
      "Well, if we're going to dump the part of it into a database anyway,",
      true,
    ],
    ["s2", "into the database, calculate everything from there."],
  ];
  const edit = ["day's place", "database"];
  const s = sample(lines);
  assert.deepEqual(s.hints, [
    [0, ...edit],
    [2, ...edit],
  ]);
  for (const i of [0, 2]) {
    assert.equal(s.apply(i), lines[i][1]);
    assert.equal(s.apply(i, edit), lines[i][1].replace(...edit));
    assert.equal(s.apply(i, edit, ["still ", ""]), lines[i][1]);
  }
  s.plan.assignments.get(5).topic = 1;
  assert.equal(s.apply(0, edit), lines[0][1]);
});

test("a noisy join needs an echo, a matching position and shared content", () => {
  const lines = [
    ["s1", "Can we draw on the white bored?", true],
    ["s1", "Should we draw on the white bored?"],
    ["s1", "I can draw on the whiteboard."],
    ["s2", "The whiteboard is clean."],
  ];
  const edit = ["white bored", "whiteboard"];
  assert.equal(sample(lines).apply(0, edit), "Can we draw on the whiteboard?");
  for (const i of [1, 2, 3]) {
    const s = sample(lines.filter((_, j) => j !== i));
    assert.deepEqual(s.hints, []);
    assert.equal(s.apply(0, edit), lines[0][1]);
  }
});

test("a shared noun or matching context grounds spacing and homophones", () => {
  for (const [from, to] of [
    ["key board", "keyboard"],
    ["cache flow", "cash flow"],
    ["cash flow", "cache flow"],
  ]) {
    const s = sample([
      ["s1", `We should check the ${from}.`, true],
      ["s1", `I can check the ${to}.`],
      ["s2", `The ${to} looks fine.`],
    ]);
    assert.deepEqual(s.hints, [[0, from, to]]);
    assert.equal(s.apply(0, [from, to]), `We should check the ${to}.`);
  }
});

test("a proposal cannot override names, corrections, conflicting usage or an unknown speaker", () => {
  for (const [text, from, to, speaker = "s1"] of [
    ["Please check the Key Board.", "Key Board", "keyboard"],
    ["Please check the key board.", "key board", "keyboard", "unknown"],
    ["Please check the key board.", "key board", "keyboards"],
    ["I meant to check the key board.", "key board", "keyboard"],
    ["Don't check the key board.", "key board", "keyboard"],
    ["Please check the key board 2.", "key board", "keyboard"],
    ["Please check every day.", "every day", "everyday"],
    ["Please check the cash flow.", "cash", "cache"],
    ["Please check the key board, key board.", "key board", "keyboard"],
  ]) {
    const s = sample([
      [speaker, text, true],
      ["s1", "Please check the keyboard and the cache."],
      ["s2", "The keyboard and the cache are ready."],
      ["s1", "Please check everyday expenses."],
      ["s1", "Those are everyday expenses."],
    ]);
    assert.equal(s.apply(0, [from, to]), text);
  }
  const conflict = sample([
    ["s1", "Please check the cash flow.", true],
    ["s2", "The cash flow is stable."],
    ["s1", "Please check the cache flow."],
    ["s2", "The cache flow is stable."],
  ]);
  assert.deepEqual(conflict.hints, []);
  assert.equal(
    conflict.apply(0, ["cash", "cache"]),
    "Please check the cash flow.",
  );
});

test("Korean quantities match inside words and allow whitespace before the unit", () => {
  for (const text of [
    "삼분",
    "다섯 명",
    "이십삼만 \t원",
    "일일",
    "십일",
    "총삼건입니다",
  ])
    assert.ok(protectedWord.test(text), text);
  for (const text of ["일", "삼십", "명", "삼십 초", "삼-분", "일지"])
    assert.equal(protectedWord.test(text), false, text);
});

test("context can support a Korean correction but cannot replace a protected time", () => {
  const s = sample([
    ["s1", "회의 위치를 확인했어요."],
    ["s2", "회의 일시를 알려 주세요.", true],
    ["s2", "회의 일지를 알려 주세요.", true],
  ]);
  assert.equal(s.apply(1, ["일시", "위치"]), "회의 일시를 알려 주세요.");
  assert.equal(s.apply(2, ["일지", "위치"]), "회의 위치를 알려 주세요.");
});

test("Korean spelling and prohibitions remain independent of English phrase edits", () => {
  const s = sample([
    ["s1", "결제 화면 배포 일정이에요."],
    ["s2", "배포 전에 검사가 필요해요."],
    ["s1", "승인 전에는 절대 뵙고 하지 마세요.", true],
  ]);
  assert.deepEqual(s.hints, [[2, "뵙고", "배포"]]);
  assert.equal(
    s.apply(2, ["뵙고", "배포"]),
    "승인 전에는 절대 배포하지 마세요.",
  );
  assert.equal(
    s.apply(2, ["절대 뵙고 하지 마세요", "배포해요"]),
    "승인 전에는 절대 뵙고 하지 마세요.",
  );
});
