import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationSpans } from "../src/conversation-link-spans.ts";

test("dollar amounts and $-labelled links keep the thread links around them (상세 기획 11)", () => {
  const found = new Map();
  const spans = conversationSpans(
    "Costs $5 and [$10 plan](thread://a) then [$b](thread://b)",
    found,
  );
  assert.deepEqual(
    spans.map((span) => span.kind === "link" && span.key),
    ["thread:a", "thread:b"],
  );
});
