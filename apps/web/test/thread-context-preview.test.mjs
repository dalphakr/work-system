import assert from "node:assert/strict";
import test from "node:test";
import {
  contextPreview,
  presentContext,
  sections,
} from "../src/features/conversations/thread-context-preview.ts";

const now = "2026-11-01T12:00:00Z";
const older = "2026-10-01T10:00:00Z";
const saved = {
  summary: "Keep the current requirement.",
  editedBy: "editor",
  updatedAt: now,
  changesSinceEdit: 1,
  sources: ["root"],
};
const edited = {
  kind: "edited",
  text: saved.summary,
  threadIds: ["root"],
  at: now,
};
const original = {
  kind: "original",
  text: "A reply",
  threadIds: ["reply"],
  author: "Writer",
  at: older,
};
function render(part, rows, summary = saved) {
  const key = sections[part];
  const preview = contextPreview(
    {
      threadId: "chosen",
      [key]: "<thread>Delivery record</thread>",
      summaries: { [key]: summary },
      sections: { [key]: rows },
    },
    part,
  );
  const opened = [];
  const view = presentContext(
    preview,
    part,
    "chosen",
    (id) => (id === "editor" ? "Alex" : undefined),
    (source) => source,
    (id) => opened.push(id),
  );
  return { ...view, opened };
}

test("only the selected saved revision has a named editor, a reset and an Earlier change aggregate", () => {
  const update = { ...original, kind: "change" };
  const removal = { ...update, kind: "removed", afterEdit: true };
  const view = render("earlier", [
    edited,
    { ...edited, at: older },
    { ...edited, shared: true },
    update,
    { ...update, afterEdit: true },
    { ...update, afterEdit: true, shared: true },
    removal,
    { ...removal, afterEdit: undefined },
  ]);
  assert.equal(view.editedBy, "Alex");
  assert.equal(view.hasEdit, true);
  assert.deepEqual(
    view.excerpts.slice(0, 3).map((row) => row.ownEdit),
    [true, false, false],
  );
  assert.deepEqual(
    view.excerpts.map((row) => row.afterEdit),
    [
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      undefined,
      true,
      undefined,
    ],
  );
  for (const removed of view.excerpts.slice(-2)) {
    for (const key of ["content", "author", "at", "onOpen"])
      assert.equal(removed[key], undefined);
  }
  assert.equal(view.changesSinceEdit, 1);
  assert.deepEqual(view.opened, []);
  view.excerpts[3].onOpen();
  assert.deepEqual(view.opened, ["reply"]);
  const descendant = render("earlier", [edited, removal], {
    ...saved,
    editedBy: null,
  });
  assert.equal(descendant.hasEdit, false);
  assert.equal(descendant.changesSinceEdit, undefined);
  assert.equal(descendant.excerpts[1].afterEdit, undefined);
  const unnamed = render("earlier", [edited], {
    ...saved,
    editedBy: "missing",
  });
  assert.equal(unnamed.editedBy, undefined);
  assert.equal(unnamed.hasEdit, true);
});

test("count distinct direct reply IDs, retain the source jump and use post time even before the summary revision", () => {
  const view = render("replies", [
    { ...edited, threadIds: ["a", "b", "b"] },
    { ...original, threadIds: ["a"] },
    { ...original, private: true },
    { ...original, shared: true },
    { ...original, threadIds: [] },
    { ...edited, shared: true, threadIds: ["x", "y"] },
  ]);
  const [summary, covered, outside, shared, missing, ambiguous] = view.excerpts;
  assert.equal(summary.count, 2);
  assert.equal(summary.coversReplies, true);
  assert.equal(summary.coveredThrough, undefined);
  assert.equal(covered.outsideSummary, false);
  assert.equal(outside.outsideSummary, true);
  assert.match(outside.at, /Oct .*2026 · .*(AM|PM)/);
  assert.equal(outside.private, true);
  assert.equal(shared.outsideSummary, false);
  assert.equal(missing.outsideSummary, false);
  assert.equal(ambiguous.count, undefined);
  assert.equal(ambiguous.coversReplies, false);
  assert.deepEqual(view.opened, []);
  summary.onOpen();
  ambiguous.onOpen();
  assert.deepEqual(view.opened, ["a", "x"]);
  const single = render(
    "replies",
    [{ ...edited, kind: "summary" }, original],
    null,
  );
  assert.equal(single.excerpts[0].coversReplies, false);
  assert.equal(single.excerpts[1].outsideSummary, false);
  assert.equal(single.hasEditableText, false);
  assert.equal(render("replies", [edited]).excerpts[0].count, 1);
  assert.equal(render("body", [edited]).excerpts[0].count, undefined);
});

test("legacy automatic Earlier records and delivery strings never reach the preview or editor", () => {
  const legacy = {
    threadId: "chosen",
    preceding: "<edited_preceding>wire</edited_preceding>",
    summaries: {
      preceding: {
        ...saved,
        summary: '<thread id="root">wire</thread>',
        editedBy: null,
      },
    },
  };
  assert.deepEqual(contextPreview(legacy, "earlier"), { rows: [] });
  const manual = contextPreview(
    { ...legacy, summaries: { preceding: saved } },
    "earlier",
  );
  assert.equal(manual.rows[0].text, saved.summary);
  assert.equal(manual.changesSinceEdit, 1);
  assert.equal(manual.rows[0].kind, "edited");
  assert.deepEqual(manual.rows[0].threadIds, []);
  const oldBody = contextPreview(
    { threadId: "chosen", summaries: { body: { ...saved, editedBy: null } } },
    "body",
  );
  assert.equal(oldBody.rows[0].kind, "summary");
  assert.deepEqual(oldBody.rows[0].threadIds, ["chosen"]);
  const literal = "Example: `</thread>` is part of the message.";
  const typed = render("body", [{ ...original, text: literal }], null);
  assert.equal(typed.excerpts[0].content, literal);
  assert.equal(typed.hasEditableText, false);
});

test("private and shared readings are not sources for a writable public summary", () => {
  const rows = [
    { ...original, private: true, text: "My note" },
    { ...original, shared: true, text: "Other team" },
  ];
  const result = {
    threadId: "chosen",
    sections: { preceding: rows },
    summaries: {},
  };
  assert.equal(contextPreview(result, "earlier").saved, undefined);
  assert.equal(render("earlier", rows, null).hasEditableText, false);
  assert.equal(
    contextPreview({ ...result, summaries: { preceding: saved } }, "earlier")
      .saved.summary,
    saved.summary,
  );
});
