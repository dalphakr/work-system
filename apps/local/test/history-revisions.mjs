import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { orderReplies, ReplayOrder } from "../src/replay-order.ts";
import {
  cachedHistory,
  completedHistory,
  editedHistory,
  referenceItem,
  referenceText,
  sideInjectionHistory,
  truncateHistoryForInjection,
} from "../src/side-conversation.ts";

const id = randomUUID(),
  owner = randomUUID();
const time = "2026-12-27T11:45:00.000Z";
const key = "b".repeat(64);
const goal = "Cut repair time from nine to three days.";
const question =
  "What changed? State the current booking day and cite the correction.";
const edited = "Reschedule for Friday.";
const prior = "Set for Tuesday.";
const other = "Inspection log.";

function message(text, kind = "prompt", author = owner) {
  const answer = kind === "answer";
  return {
    type: "message",
    role: answer ? "assistant" : "user",
    content: [{ type: answer ? "output_text" : "input_text", text }],
    metadata: {
      thread_id: kind === "thread" ? id : randomUUID(),
      parent_id: id,
      author,
      kind,
      posted_at: time,
      visibility: "private",
      agent: answer ? "Assistant" : null,
    },
  };
}

function imported(text = edited, filler = other) {
  const rows = [
    message(goal, "thread"),
    message(prior, "answer"),
    message(filler),
    message(text),
  ];
  const order = new ReplayOrder(id);
  for (const m of [rows[1], rows[3]]) {
    order.record({
      post: {
        id: m.metadata.thread_id,
        ai_thread_id: id,
        visibility: "private",
      },
      agentPostKind: m.metadata.kind,
      replayPromptKey: key,
      replayPromptEdited: m.role === "user",
    });
  }
  const { pairs, editedPrompts } = order.evidence(rows, owner);
  const ordered = orderReplies(rows, pairs, (m) => m.metadata.thread_id);
  return { rows, visible: editedHistory(ordered, editedPrompts, pairs) };
}

function local(i) {
  return completedHistory([
    {
      threadId: id,
      promptId: randomUUID(),
      answerId: randomUUID(),
      createdAt: time,
      state: "completed",
      prompt: `LIVE_${i} ${question}`,
      answer: `LOCAL_REPLY_${i}`,
    },
  ]);
}

const options = (maxBytes) => ({
  maxBytes,
  maxCharacters: Math.floor(maxBytes / 3),
  query: question,
});
async function fit(all, maxBytes) {
  const { child } = await sideInjectionHistory(
    [],
    all,
    id,
    id,
    undefined,
    options(maxBytes),
  );
  const native = JSON.stringify(child.map(referenceItem)),
    text = referenceText(child);
  assert.ok(!text || Buffer.byteLength(text) + 2 <= maxBytes);
  assert.ok(!child.length || Buffer.byteLength(native) <= maxBytes);
  assert.doesNotMatch(
    native + text,
    /replayPromptKey|replayPromptEdited|promptId|\ufffd/,
  );
  assert.ok(!(text + native).includes(key));
  assert.ok(child.every((p) => p.text.isWellFormed()));
  const selected = child.filter((p) => p.postId);
  const ids = new Set(selected.map((p) => p.postId));
  assert.deepEqual(
    selected.map((p) => p.postId),
    all.filter((p) => ids.has(p.postId)).map((p) => p.postId),
  );
  const omitted = all.filter(
    (p) => !selected.some((q) => p.postId === q.postId && p.text === q.text),
  );
  if (omitted.length && child.length) {
    assert.equal(child[0].postId, "");
    assert.ok(
      child[0].text.startsWith(
        `[${omitted.length} messages omitted or excerpted.`,
      ),
    );
  }
  for (const p of omitted)
    if (!ids.has(p.postId)) assert.ok(!(text + native).includes(p.postId));
  return child;
}

test("a verified correction survives a rejected resume ahead of a lookalike and an isolated local reply", async () => {
  const { rows, visible } = imported(edited, `[Edited prompt]\n${other}`);
  const localTurns = [...local(0), ...local(1)];
  const all = [...cachedHistory(visible), ...localTurns];
  const child = await fit(all, 1028);
  assert.deepEqual(
    child.slice(1).map((p) => p.text),
    [
      goal,
      `[Edited prompt]\n${edited}`,
      prior,
      ...localTurns.slice(-2).map((p) => p.text),
    ],
  );
  for (const p of child.slice(1))
    assert.equal(referenceItem(p).content[0].text, `[${p.postId}]\n${p.text}`);
  assert.equal(rows[3].content[0].text, edited);
  assert.ok(
    !JSON.stringify(child.map(referenceItem)).includes(
      rows[2].metadata.thread_id,
    ),
  );
});

test("repeated imports keep only the current wording and withhold a linked answer when its edit is incomplete", async () => {
  for (const body of [
    edited,
    "금요일로 변경해 주세요. 🔧",
    `Friday ${"🧩 대비 ".repeat(2000)}Never release.`,
  ]) {
    const { visible } = imported(body);
    const all = [...cachedHistory(visible), ...local(0), ...local(1)];
    for (const bytes of [
      390, 440, 525, 630, 740, 840, 980, 1028, 1061, 1370, 1800,
    ]) {
      const rows = await fit(all, bytes);
      const values = rows.map((p) => p.text);
      if (values.includes(prior))
        assert.ok(values.includes(`[Edited prompt]\n${body}`));
      for (const i of [0, 1])
        if (values.includes(`LOCAL_REPLY_${i}`))
          assert.ok(values.includes(`LIVE_${i} ${question}`));
      if (bytes >= 840 && body.length < 100)
        assert.ok(values.includes(`[Edited prompt]\n${body}`));
    }
    const direct = truncateHistoryForInjection(
      visible,
      id,
      null,
      213,
      question,
      640,
    ).compact;
    assert.ok(direct.some((p) => p.text.startsWith("[Edited prompt]\n")));
    if (body.length < 100) assert.ok(direct.some((p) => p.text === goal));
    assert.ok(!direct.some((p) => p.text === prior), JSON.stringify(direct));
    const room = truncateHistoryForInjection(
      visible,
      id,
      null,
      300,
      question,
      900,
    ).compact;
    assert.equal(
      room.some((p) => p.text === prior),
      body.length < 100,
    );
    if (body.length > 100)
      assert.ok(room.some((p) => p.text.endsWith("Never release.")));
  }
});

test("a huge mixed-language objective preserves its ban and the most recent complete local exchange", async () => {
  const opening =
    goal +
    ' 한국어 é 😀 👩🏽‍🔬 Ж العربية 北京 नमस्ते "quoted" '.repeat(1600) +
    "Never publish.";
  const last = "Mei verified repairs. Release pending.";
  const all = [
    ...cachedHistory([message(opening, "thread"), message(last, "answer")]),
    ...local(0),
  ];
  const rows = await fit(all, 1129);
  assert.ok(rows[1].text.startsWith(goal));
  assert.ok(rows[1].text.endsWith("Never publish."));
  assert.deepEqual(
    rows.slice(2).map((p) => p.text),
    [last, ...all.slice(-2).map((p) => p.text)],
  );
});

test("selection cannot cite a withdrawn reply or move an edit across the frozen cut", async () => {
  const { rows, visible } = imported();
  const live = visible.filter((m) => m.role === "user");
  const parent = [
    { postId: randomUUID(), role: "user", text: "Original wording." },
  ];
  const snapshot = structuredClone(parent);
  const result = await sideInjectionHistory(
    parent,
    cachedHistory(live),
    randomUUID(),
    id,
    undefined,
    options(1680),
  );
  assert.deepEqual(parent, snapshot);
  assert.doesNotMatch(referenceText(result.parent), /Friday|Edited prompt/);
  const out =
    referenceText(result.child) +
    JSON.stringify(result.child.map(referenceItem));
  assert.ok(out.includes(edited));
  assert.ok(!out.includes(rows[1].metadata.thread_id));
  assert.ok(!out.includes(prior));
  assert.ok(!out.includes(parent[0].postId));
});

test("an excerpted local request keeps its own answer and both short imported originals", async () => {
  const original = [
    message("Who checks this repair?", "thread"),
    message("Mei checks it.", "answer"),
  ];
  for (const size of [520, 1045]) {
    const previous = local(0);
    previous[0].text =
      "Prioritize the original goal. " +
      "Pending task. ".repeat(100).slice(0, size) +
      " Do not send notifications.";
    const rows = await fit([...cachedHistory(original), ...previous], 1156);
    assert.deepEqual(
      rows.slice(1, 3).map((p) => p.text),
      ["Who checks this repair?", "Mei checks it."],
    );
    assert.equal(rows[3].postId, previous[0].postId);
    assert.match(rows[3].text, /Prioritize the original goal/);
    assert.match(rows[3].text, /omitted/);
    assert.equal(rows.at(-1).text, "LOCAL_REPLY_0");
    assert.match(rows[0].text, /^\[1 messages omitted or excerpted/);
  }
});

test("a second digit in the omission count does not displace a fitting correction and goal", async () => {
  const { visible } = imported("EDIT22 Reschedule for Friday.");
  const source = cachedHistory(visible);
  source[0].text = `GOAL17 ${goal}`;
  const all = [...source, ...[0, 1, 2, 3].flatMap(local)];
  const child = await fit(all, 617);
  assert.deepEqual(
    child.slice(1).map((p) => p.text),
    [source[0].text, source[1].text],
  );
  assert.ok(child[0].text.startsWith("[10 messages omitted or excerpted."));
});

test("multiple edits outrank unrelated imports even without an advertised byte window", async () => {
  const { visible } = imported();
  const next = message("Use the west entrance.");
  const response = message("The east entrance is open.", "answer");
  const promptId = next.metadata.thread_id;
  const second = editedHistory(
    [next, response],
    new Map([[promptId, "c".repeat(64)]]),
    [{ promptId, answerId: response.metadata.thread_id }],
  );
  const messages = [
    ...visible,
    ...second,
    ...Array.from({ length: 12 }, () => message("Routine notes.")),
  ];
  const { compact } = truncateHistoryForInjection(
    messages,
    id,
    null,
    890,
    question,
  );
  const text = referenceText(compact);
  assert.ok(text.includes(goal));
  assert.ok(text.includes(edited));
  assert.ok(text.includes("Use the west entrance."));
  assert.ok(Buffer.byteLength(text) + 2 <= 890);
  assert.ok(
    Buffer.byteLength(JSON.stringify(compact.map(referenceItem))) <= 890,
  );
});
