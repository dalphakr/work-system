import assert from "node:assert/strict";
import test from "node:test";
import { issueCommands } from "@work-system/protocol/projects";
import { fileIssueOptions } from "../src/features/local/file-issue-options.ts";

const projectId = "project";
function issue(number, status = "todo") {
  return {
    projectId,
    threadId: String(number),
    identifier: `FLOW-${String(number).padStart(3, "0")}`,
    title: `Option ${number}`,
    branch: null,
    priority: "none",
    assigneeId: null,
    dueDate: null,
    status,
  };
}

test("Project Files reads every recent open issue page within the command limits", async () => {
  const { signal } = new AbortController();
  const calls = [];
  const rows = Array.from({ length: 551 }, (_, i) => issue(i + 1));
  const options = await fileIssueOptions(
    async (definition, input, observed) => {
      assert.equal(definition, issueCommands.list);
      assert.equal(observed, signal);
      const request = definition.input.parse(input);
      assert.equal(request.projectId, projectId);
      assert.equal(request.open, true);
      assert.equal(request.order, "recent");
      const { offset, limit } = request;
      calls.push([offset, limit]);
      return definition.output.parse({
        issues: rows.slice(offset, offset + limit),
        hasMore: offset + limit < rows.length,
      });
    },
    projectId,
    signal,
  );
  assert.deepEqual(calls, [
    [0, 50],
    [50, 500],
    [550, 500],
  ]);
  assert.deepEqual(options, rows);
});

test("Project Files deduplicates overlapping pages and excludes other projects and finished issues", async () => {
  const pages = [
    { issues: [issue(1), issue(2)], hasMore: true },
    {
      issues: [
        issue(2),
        issue(3, "completed"),
        issue(4, "closed"),
        { ...issue(5), projectId: "other" },
        issue(6),
      ],
      hasMore: false,
    },
  ];
  const options = await fileIssueOptions(
    async () => pages.shift(),
    projectId,
    new AbortController().signal,
  );
  assert.deepEqual(
    options.map((item) => item.threadId),
    ["1", "2", "6"],
  );
});

test("Project Files stops on cancellation or a refused page without retrying or returning partial results", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    fileIssueOptions(
      async () => {
        calls++;
        controller.abort();
        return { issues: [issue(1)], hasMore: true };
      },
      projectId,
      controller.signal,
    ),
    { name: "AbortError" },
  );
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(
    fileIssueOptions(
      async () => {
        if (++calls === 1) return { issues: [issue(1)], hasMore: true };
        throw new Error("Too many requests");
      },
      projectId,
      new AbortController().signal,
    ),
    /Too many requests/,
  );
  assert.equal(calls, 2);
});
