import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { splitFileLabel } from "../src/composer-file-lines.tsx";
import {
  escapeText,
  linePrefix,
  messageBody,
  messageRouting,
  toggleInline,
  togglePrefix,
  tokens,
  triggerAt,
  visibleText,
} from "../src/composer-text.ts";
import {
  clearDrafts,
  type Delivery,
  draft,
  enqueue,
  loadDraft,
  outbox,
  reconcileFiles,
  saveDraft,
  settle,
} from "../src/drafts.ts";

const origin = "https://workspace.example.test";
const person = `[@Rin](member://${randomUUID()})`;
const agent = `[@Rin](agent://${randomUUID()})`;
const file = "[Agenda.md](/projects/MKT/files/meeting/Agenda.md)";

test("file label layout preserves graphemes and keeps the extension with its stem", () => {
  for (const [name, ending] of [
    ["JuneBudget2026상세검토요청.md", "검토요청.md"],
    ["north-🇰🇷👩‍💻e\u0301x.pdf", "🇰🇷👩‍💻e\u0301x.pdf"],
    ["part.tar.gz", ".tar.gz"],
    ["a.md", "a.md"],
    [".gitignore", ""],
    ["README", ""],
    ["notes.", ""],
  ] as const) {
    const [prefix, tail] = splitFileLabel(name);
    assert.equal(tail, ending);
    assert.equal(prefix + tail, name);
  }
});
const attachment = { id: randomUUID(), name: "Rate [24].txt", image: false };
const note = `[${escapeText(attachment.name)}](attachment://${attachment.id})`;

test("quoted and pasted references keep distinct identities and escaped labels", () => {
  const body = `> ${person} ${agent}\n> ${file}\n\n${note}`;
  const parts = tokens(body, origin);
  assert.deepEqual(
    parts.map((v) => v.kind),
    ["person", "person", "file", "attachment"],
  );
  assert.deepEqual(
    parts.map((v) => body.slice(v.start, v.end)),
    [person, agent, file, note],
  );
  assert.equal(
    visibleText(body, origin),
    "> @Rin @Rin\n> Agenda.md\n\nRate [24].txt",
  );
  assert.equal(messageBody(draft.parse({ body })), body);
  const sample = "회의 전에 @";
  assert.equal(
    triggerAt(sample, { start: sample.length, end: sample.length }),
    "@",
  );
  assert.equal(triggerAt("a@b", { start: 3, end: 3 }), undefined);
});

test("issue mode keeps each project link, uploaded notes and mention IDs", () => {
  const second = "[Agenda.md](/projects/MKT/files/archive/Agenda.md)";
  const body = `${person} ${file} and ${second}`;
  const value = draft.parse({
    body,
    files: [attachment],
    issue: {
      status: "todo",
      priority: "none",
      dueDate: null,
      assigneeId: null,
    },
  });
  assert.equal(messageBody(value), `${body}\n\n${note}`);
  assert.equal(
    visibleText(messageBody(value), origin),
    "@Rin Agenda.md and Agenda.md\n\nRate [24].txt",
  );
  assert.equal(value.body, body);
});

test("confirmed delivery wins over a late network failure without changing the next draft", () => {
  const key = "delivery";
  const request: Delivery = {
    id: randomUUID(),
    parentThreadId: randomUUID(),
    expectedMemberId: randomUUID(),
    expectedWorkspaceId: randomUUID(),
    channelId: randomUUID(),
    body: `${person}\n\n${note}`,
    visibility: "public",
    sendToChannel: true,
  };
  enqueue(key, request);
  const first = outbox(key)[0];
  assert.ok(first);
  const second = draft.parse({
    body: "After the review",
    files: [{ ...attachment, id: randomUUID() }],
  });
  saveDraft(key, second);
  assert.ok(settle(key, first));
  assert.equal(settle(key, first, { request, error: "Disconnected" }), false);
  assert.equal(outbox(key).length, 0);
  assert.deepEqual(loadDraft(key), second);
  enqueue(key, request);
  const attempt = outbox(key)[0];
  assert.ok(attempt);
  const failed = { request, error: "Offline" };
  assert.ok(settle(key, attempt, failed));
  saveDraft(key, second);
  assert.ok(settle(key, failed, { request }));
  assert.equal(settle(key, failed, { request }), false);
  assert.equal(outbox(key)[0]?.request, request);
  assert.deepEqual(loadDraft(key), second);
  clearDrafts();
  assert.equal(settle(key, attempt, failed), false);
  assert.equal(loadDraft(key).body, "");
  assert.equal(outbox(key).length, 0);
});

test("file metadata follows each selected occurrence across surrounding edits", () => {
  const first = {
    path: "meeting/Agenda.md",
    ordinal: 0,
    projectId: randomUUID(),
  };
  const second = { ...first, ordinal: 1 };
  const body = `${file}\n\n${file}`;
  assert.deepEqual(
    reconcileFiles(body, `Updates\n${body}`, [first, second], origin),
    [first, second],
  );
  assert.deepEqual(reconcileFiles(body, file, [first, second], origin), [
    first,
  ]);
});

test("switching to Issue suspends broadcasting without losing the reply choice", () => {
  const reply = draft.parse({
    body: file,
    mirror: true,
    mentions: [
      { projectId: randomUUID(), path: "meeting/Agenda.md", ordinal: 0 },
    ],
  });
  const issue = { status: "todo", priority: "high", dueDate: null } as const;
  const editing = { ...reply, issue };
  assert.deepEqual(messageRouting(editing, true), {
    issue,
    sendToChannel: false,
  });
  const restored = { ...editing, issue: undefined };
  const submitted = messageRouting(restored, true);
  assert.deepEqual(submitted, {
    file_mentions: reply.mentions,
    sendToChannel: true,
  });
  assert.equal(messageRouting(restored, false).sendToChannel, false);
  assert.equal(messageRouting(draft.parse({}), true).sendToChannel, false);
  assert.equal(submitted.sendToChannel, true);
});

test("a formatted mention uses the caret inside the mark and respects a selection", () => {
  const text = "Read **@미** today";
  const at = text.indexOf("미") + 1;
  assert.equal(triggerAt(text, { start: at, end: at }, "**"), "@미");
  assert.equal(triggerAt(text, { start: at - 1, end: at }, "**"), undefined);
  assert.equal(triggerAt(text, { start: at + 2, end: at + 2 }), undefined);
});

test("list and quote tools follow the selected lines without splitting a member reference", () => {
  const text = `8. Review\nAsk ${person}\nSend the report`;
  const start = text.indexOf("Ask") + 1;
  const end = text.indexOf("report");
  const numbered = togglePrefix(text, { start, end }, "1. ");
  assert.equal(
    numbered.body,
    `8. Review\n9. Ask ${person}\n10. Send the report`,
  );
  assert.deepEqual(numbered.caret, { start: start + 3, end: end + 7 });
  assert.equal(linePrefix(numbered.body, numbered.caret.end), "1. ");
  const quoted = togglePrefix(numbered.body, numbered.caret, "> ");
  assert.equal(quoted.body, `8. Review\n> Ask ${person}\n> Send the report`);
  assert.deepEqual(togglePrefix(quoted.body, quoted.caret, "> "), {
    body: text,
    caret: { start, end },
  });
});

test("repeating an inline tool restores both the selection and its line breaks", () => {
  const body = `Check ${person}\nthen reply.`;
  const caret = { start: 6, end: body.length - 1 };
  const bold = toggleInline(body, caret, "**");
  assert.equal(bold.body, `Check **${person}**\n**then reply**.`);
  assert.deepEqual(toggleInline(bold.body, bold.caret, "**"), { body, caret });
});
