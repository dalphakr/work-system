import assert from "node:assert/strict";
import test from "node:test";
import { runSummaryFiles } from "../src/features/conversations/agent-run-files.ts";

const snapshot = "turn/diff/updated";
const fileChange = "item/completed";
const change = (cursor, method, ...files) => ({
  cursor,
  entry: { kind: "file_change", method, detail: { files } },
});

test("the latest turn diff replaces item diffs, even when no files remain", () => {
  const file = { path: "docs/first file.md", added: 2, removed: 1 };
  const items = [
    change(4, snapshot, file, { path: "docs/둘째.md", added: 1 }),
    change(2, snapshot, { path: "outdated.md" }),
    change(3, fileChange, { path: "intermediate.md" }),
  ];

  assert.deepEqual(runSummaryFiles(items), [
    file,
    { path: "docs/둘째.md", added: 1 },
  ]);
  assert.deepEqual(runSummaryFiles([...items, change(5, snapshot)]), []);
});

test("legacy turn patches fall back to the latest record for each named file", () => {
  const final = { path: "document.md", added: 3, removed: 1 };
  const second = { path: "second.md", kind: "add" };
  const items = [
    change(5, snapshot, { path: "", patch: "legacy aggregate" }),
    change(4, fileChange, final),
    change(3, fileChange, second),
    change(1, fileChange, { path: final.path, added: 1 }),
    { cursor: 6, entry: { kind: "notice" } },
  ];

  assert.deepEqual(runSummaryFiles(items), [final, second]);
  assert.deepEqual(runSummaryFiles(items.slice(0, 1)), []);
});

test("declined and failed file changes stay out of the files a run changed", () => {
  const applied = { path: "applied.md", kind: "update" };
  const withStatus = (cursor, status, file) => ({
    cursor,
    entry: { ...change(cursor, fileChange, file).entry, status },
  });
  const items = [
    withStatus(1, "completed", applied),
    withStatus(2, "declined", { path: "declined.md", kind: "add" }),
    withStatus(3, "failed", { path: "failed.md", kind: "update" }),
    change(4, fileChange, { path: "older-log.md" }),
  ];

  assert.deepEqual(runSummaryFiles(items), [applied, { path: "older-log.md" }]);
});
