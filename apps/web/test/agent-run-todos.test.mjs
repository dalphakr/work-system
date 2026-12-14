import assert from "node:assert/strict";
import test from "node:test";
import { runTodos } from "../src/features/conversations/agent-run-todos.ts";

const plan = (cursor, ...steps) => ({
  cursor,
  entry: {
    kind: "unknown",
    method: "turn/plan/updated",
    detail: { plan: steps },
  },
});

test("the latest todo list replaces earlier ones and keeps its step order (04 3-18)", () => {
  const items = [
    plan(5, { step: "Send it", status: "inProgress" }),
    plan(2, { step: "Say hi", status: "pending" }),
    { cursor: 6, entry: { kind: "notice", method: "error", detail: {} } },
    plan(
      4,
      { step: "Write the summary", status: "completed" },
      { step: "Send it", status: "pending" },
    ),
  ];

  assert.deepEqual(runTodos(items), [
    { step: "Send it", status: "in-progress" },
  ]);
  assert.deepEqual(runTodos(items.slice(2)), [
    { step: "Write the summary", status: "completed" },
    { step: "Send it", status: "pending" },
  ]);
});

test("a run without a todo list shows none", () => {
  assert.equal(runTodos([]), undefined);
  assert.equal(
    runTodos([
      {
        cursor: 1,
        entry: {
          kind: "unknown",
          method: "turn/plan/updated",
          detail: { plan: "x" },
        },
      },
    ]),
    undefined,
  );
});
