import assert from "node:assert/strict";
import test from "node:test";
import {
  beginEdit,
  editableTarget,
  editDecision,
  editScrollOffset,
  endEdit,
} from "../src/message-edit-state.ts";

const reply = {
  id: "reply",
  channelId: "team",
  parentThreadId: "topic",
  authorId: "me",
  type: "thread" as const,
  authorAgent: null,
  isPrivate: false,
  deletedAt: null,
  body: "Original",
  editedAt: null,
};

test("switching targets retains the original revision and isolates a delayed save", () => {
  const other = { ...reply, id: "sibling" };
  const first = beginEdit({ drafts: [] }, reply);
  const both = beginEdit(first, other);
  const remote = { ...reply, body: "Changed remotely" };
  const again = beginEdit(both, remote);
  assert.equal(again.drafts.length, 2);
  assert.equal(again.drafts[0], reply);
  const settled = endEdit(again, other, true);
  assert.equal(settled.saved, undefined);
  assert.equal(settled.active, reply.id);
  assert.deepEqual(settled.drafts, [reply]);
  const cancelled = endEdit(settled, reply, false);
  assert.equal(cancelled.active, undefined);
  assert.equal(cancelled.drafts.length, 0);
  const next = beginEdit(cancelled, remote);
  assert.equal(endEdit(next, reply, true), next);
  assert.equal(endEdit(next, remote, true).saved, remote.id);
});

test("live authorization binds an edit to the same visible post, author and parent", () => {
  assert.ok(editableTarget(reply, reply, "me"));
  for (const change of [
    { channelId: "another" },
    { id: "sibling" },
    { parentThreadId: "another" },
    { isPrivate: true },
    { deletedAt: "2026-12-27" },
    { authorId: "someone" },
    { authorAgent: "agent" },
  ])
    assert.ok(!editableTarget(reply, { ...reply, ...change }, "me"));
});

test("retry acknowledges the same write but preserves a concurrent change", () => {
  const proposed = { body: "Revised", file_mentions: [] };
  const latest = { ...reply, ...proposed, editedAt: "2026-12-27" };
  assert.equal(editDecision(reply, reply, proposed), "update");
  assert.equal(editDecision(reply, latest, proposed), "saved");
  assert.equal(
    editDecision(reply, latest, { body: "Changed again" }),
    "conflict",
  );
  assert.equal(
    editDecision(reply, { ...latest, body: reply.body }, proposed),
    "conflict",
  );
});

test("file bindings are compared by occurrence, including changes with identical visible text", () => {
  const first = {
    projectId: "project",
    path: "report.md",
    ordinal: 0,
    line: 1,
  };
  const second = { ...first, ordinal: 1, line: 2 };
  const base = { ...reply, file_mentions: [first, second] };
  const moved = { ...base, file_mentions: [first, { ...second, line: 3 }] };
  assert.equal(editDecision(base, base, moved), "update");
  assert.equal(editDecision(base, moved, base), "conflict");
  assert.equal(
    editDecision(base, base, { ...base, file_mentions: [second, first] }),
    "saved",
  );
});

test("only the clipped portion moves on resize, with the byline first on a short viewport", () => {
  const row = { top: 150, bottom: 248 };
  assert.equal(editScrollOffset(row, 110, 400), 0);
  assert.equal(editScrollOffset(row, 110, 220), 28);
  assert.equal(editScrollOffset(row, 175, 340), -25);
  assert.equal(editScrollOffset(row, 110, 150), 40);
  assert.equal(editScrollOffset(row, 110, 110), 0);
});
