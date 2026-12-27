import assert from "node:assert/strict";
import test from "node:test";
import {
  canEditSummary,
  changeSummary,
  contextPart,
  summaryDraft,
  summaryMarkdown,
} from "../src/context-summary.ts";

const origin = "https://workspace.example.test";
const first = "[@Alex](member://alpha)";
const second = "[@Alex](member://beta)";

test("a visible name keeps its own destination when its twin is deleted", () => {
  const both = summaryDraft(first + " " + second, origin);
  assert.equal(both.text, "@Alex @Alex");
  assert.equal(
    summaryMarkdown(changeSummary(both, "@Alex", { start: 0, end: 6 })),
    second,
  );
  assert.equal(
    summaryMarkdown(changeSummary(both, "@Alex", { start: 5, end: 11 })),
    first,
  );
  const edited = changeSummary(both, "@Alexa @Alex", { start: 4, end: 5 });
  assert.equal(summaryMarkdown(edited), "@Alexa " + second);
  assert.equal(
    summaryMarkdown(changeSummary(edited, "@Alex @Alex")),
    "@Alex " + second,
  );
});

test("Korean input does not move a mention into a different file link", () => {
  const link = "[Budget.xlsx](/projects/plan/files/drafts/Budget.xlsx#L20)";
  const draft = summaryDraft(
    "📄 " + link + "\r\n" + first + " and " + second,
    origin,
  );
  assert.equal(draft.text, "📄 Budget.xlsx\n@Alex and @Alex");
  assert.equal(
    summaryMarkdown(draft),
    "📄 " + link + "\n" + first + " and " + second,
  );
  const insert = "다음 주 ";
  const local = changeSummary(draft, insert + draft.text, { start: 0, end: 0 });
  assert.equal(summaryMarkdown(local), insert + summaryMarkdown(draft));
  const changed = changeSummary(
    local,
    local.text.replace("Budget.xlsx", "Proposal.xlsx"),
  );
  assert.equal(
    summaryMarkdown(changed),
    insert + "📄 Proposal.xlsx\n" + first + " and " + second,
  );
  const erased = changeSummary(changed, "");
  assert.equal(summaryMarkdown(changeSummary(erased, draft.text)), draft.text);
});

test("an older server's generated context is never displayed or submitted as an edit", () => {
  const saved = {
    editedBy: null,
    summary: "<thread id='internal'>envelope</thread>",
    sources: [],
    changesSinceEdit: 0,
    updatedAt: "2026-12-27T00:00:00Z",
  };
  const legacy = {
    threadId: "one",
    preceding: "raw",
    summaries: { preceding: saved },
  };
  const member = { joined: true, canPost: true, archived: false };
  assert.deepEqual(contextPart(legacy, "preceding"), {
    unavailable: true,
    saved: undefined,
  });
  assert.equal(canEditSummary(member, legacy, "preceding"), false);
  assert.equal(
    canEditSummary(
      member,
      {
        ...legacy,
        summaries: {
          preceding: { ...saved, editedBy: "user", summary: first },
        },
      },
      "preceding",
    ),
    true,
  );
  const modern = {
    threadId: "one",
    summaries: {
      preceding: { ...saved, summary: "" },
      body: { ...saved, summary: "Notes" },
    },
  };
  assert.equal(canEditSummary(member, modern, "preceding"), true);
  assert.equal(canEditSummary(member, modern, "following"), false);
  assert.equal(canEditSummary(member, modern, "body"), true);
  for (const change of [
    { joined: false },
    { canPost: false },
    { archived: true },
  ]) {
    assert.equal(
      canEditSummary({ ...member, ...change }, modern, "body"),
      false,
    );
  }
});
