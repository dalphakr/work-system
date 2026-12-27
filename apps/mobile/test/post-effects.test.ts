import assert from "node:assert/strict";
import test from "node:test";
import { consequences } from "../src/post-effects.ts";

const open = { threadId: "files", state: "open", number: 3 } as const;
const data = { threadId: "warehouse", state: "open", dataVersion: 1 } as const;

test("issue-only transitions do not require a desktop just because a pull exists", () => {
  assert.deepEqual(
    consequences("need_review", { pulls: [open], dataPull: data }),
    [],
  );
  assert.deepEqual(
    consequences("completed", { pulls: [{ ...open, state: "merged" }] }),
    [],
  );
  assert.deepEqual(
    consequences("closed", {
      pulls: [{ ...open, state: "files_merged", dataVersion: 2 }],
    }),
    [],
  );
  assert.deepEqual(
    consequences(undefined, { pulls: [{ ...open, state: "draft" }] }),
    [],
  );
  assert.deepEqual(consequences("completed", { pulls: [] }), []);
});

test("a partial merge requires only the pending data step, never a second merge", () => {
  const mixed = { ...open, threadId: data.threadId, dataVersion: 2 };
  assert.deepEqual(
    consequences("completed", { pulls: [mixed], dataPull: data }),
    ["merge PR #3 and apply its data changes"],
  );
  assert.deepEqual(
    consequences("completed", { pulls: [{ ...mixed, state: "files_merged" }] }),
    ["apply data changes from PR #3"],
  );
  assert.deepEqual(
    consequences("need_review", { pulls: [{ ...open, state: "draft" }] }),
    ["mark PR #3 ready for review"],
  );
  assert.deepEqual(consequences("closed", { pulls: [], dataPull: data }), [
    "close the linked data pull request",
  ]);
  assert.deepEqual(consequences("completed", { pulls: [], dataPull: data }), [
    "apply data changes from the linked data pull request",
  ]);
});
