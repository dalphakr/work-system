import assert from "node:assert/strict";
import test from "node:test";
import {
  approvalBasisMethod,
  issueApprovalMethod,
  twoStepConfirmation,
} from "../src/features/conversations/agent-two-step-log.ts";

const effect = { threadId: "thread-1", before: "Old plan" };
const call = (cursor, name, args, result) => ({
  cursor,
  entry: {
    kind: "tool_call",
    detail: {
      name,
      status: "completed",
      argumentsSummary: JSON.stringify(args),
      resultSummary: result,
    },
  },
});
const errorText = (error) => JSON.stringify({ error });
// Codex records the MCP result object, Claude Code the result's text.
const codexResult = (text) =>
  JSON.stringify({ content: [{ type: "text", text }] });
const confirmationRequired = (token) =>
  errorText({ code: "confirmation_required", confirm_token: token, effect });
const card = (cursor, outcome, scope, group = "posts", confirmToken) => ({
  cursor,
  entry: {
    kind: "request",
    method: issueApprovalMethod,
    request: {
      params: {
        command: "thread.delete",
        group,
        effect,
        ...(confirmToken && { confirmToken }),
      },
    },
  },
  resolution: { status: "resolved", outcome, scope },
});
const second = { threadId: "thread-1", confirm_token: "T1", reason: "Asked" };
// The device records the server's ruling when a second call runs without a card.
const ruling = (
  cursor,
  approval,
  command = "thread.delete",
  confirmToken = "T1",
) => ({
  cursor,
  entry: {
    kind: "unknown",
    method: approvalBasisMethod,
    detail: {
      callId: "call-2",
      command,
      confirmToken,
      group: "posts",
      approval,
    },
  },
  resolution: null,
});

test("the recorded ruling shows Always allowed or Allowed for this run on a second call without a card", () => {
  const codex = [
    call(
      1,
      "thread_delete",
      { threadId: "thread-1" },
      codexResult(confirmationRequired("T1")),
    ),
    call(2, "thread_delete", second, codexResult('{"ok":true}')),
    ruling(3, "always-allowed"),
  ];
  assert.deepEqual(twoStepConfirmation(codex, 1), {
    effect,
    reason: "Asked",
    approval: "always-allowed",
  });
  // Claude Code records the call after its result, so the ruling comes first.
  const name = "mcp__work-system__thread_delete";
  const claude = [
    call(1, name, { threadId: "thread-1" }, confirmationRequired("T1")),
    ruling(2, "allowed-for-run"),
    call(3, name, second, '{"ok":true}'),
  ];
  assert.equal(twoStepConfirmation(claude, 2)?.approval, "allowed-for-run");
  // A ruling for another command or an unknown value doesn't explain this call.
  claude[1] = ruling(2, "always-allowed", "thread.publish");
  assert.equal(twoStepConfirmation(claude, 2)?.approval, "not-needed");
  claude[1] = ruling(2, "granted");
  assert.equal(twoStepConfirmation(claude, 2)?.approval, "not-needed");
});

test("parallel second calls keep their own ruling and card by confirm_token", () => {
  const name = "mcp__work-system__thread_delete";
  const other = { threadId: "thread-2", confirm_token: "T2", reason: "Asked" };
  // Claude Code: both rulings come before both calls.
  const claude = [
    call(1, name, { threadId: "thread-1" }, confirmationRequired("T1")),
    call(2, name, { threadId: "thread-2" }, confirmationRequired("T2")),
    ruling(3, "not-needed"),
    ruling(4, "always-allowed", "thread.delete", "T2"),
    call(5, name, second, '{"ok":true}'),
    call(6, name, other, '{"ok":true}'),
  ];
  assert.equal(twoStepConfirmation(claude, 4)?.approval, "not-needed");
  assert.equal(twoStepConfirmation(claude, 5)?.approval, "always-allowed");
  // Codex: another tool call sits between a call and its ruling.
  const codex = [
    call(
      1,
      "thread_delete",
      { threadId: "thread-1" },
      codexResult(confirmationRequired("T1")),
    ),
    call(2, "thread_delete", second, codexResult('{"ok":true}')),
    call(3, "list_threads", {}, codexResult("[]")),
    ruling(4, "always-allowed"),
  ];
  assert.equal(twoStepConfirmation(codex, 1)?.approval, "always-allowed");
  // A card another call raised next to this one doesn't explain it.
  const mixed = [
    call(1, name, { threadId: "thread-1" }, confirmationRequired("T1")),
    ruling(2, "always-allowed"),
    call(3, name, second, '{"ok":true}'),
    card(4, "denied", undefined, "posts", "T2"),
    call(5, name, other, "{}"),
  ];
  assert.equal(twoStepConfirmation(mixed, 2)?.approval, "always-allowed");
  mixed[3] = card(4, "allowed", "run", "posts", "T1");
  assert.equal(twoStepConfirmation(mixed, 2)?.approval, "allowed-for-run");
});

test("a Codex second call without a card takes the effect from the first call's MCP result", () => {
  const rows = [
    call(
      1,
      "thread_delete",
      { threadId: "thread-1" },
      codexResult(confirmationRequired("T1")),
    ),
    call(2, "thread_delete", second, codexResult('{"ok":true}')),
  ];
  assert.deepEqual(twoStepConfirmation(rows, 1), {
    effect,
    reason: "Asked",
    approval: "not-needed",
  });
  assert.equal(twoStepConfirmation(rows, 0), undefined);
});

test("a Claude Code card recorded before its call gives the approval, and Allow for this run carries to the next call of the group", () => {
  const name = "mcp__work-system__thread_delete";
  const rows = [
    call(1, name, { threadId: "thread-1" }, confirmationRequired("T1")),
    card(2, "allowed", "run"),
    call(3, name, second, '{"ok":true}'),
    call(4, name, { threadId: "thread-2" }, confirmationRequired("T2")),
    call(
      5,
      name,
      { ...second, threadId: "thread-2", confirm_token: "T2" },
      '{"ok":true}',
    ),
  ];
  assert.equal(twoStepConfirmation(rows, 2)?.approval, "allowed-for-run");
  assert.deepEqual(twoStepConfirmation(rows, 4), {
    effect,
    reason: "Asked",
    approval: "allowed-for-run",
  });
  // A run-wide allow for another group doesn't explain this call.
  rows[1] = card(2, "allowed", "run", "issues_prs");
  assert.equal(twoStepConfirmation(rows, 4)?.approval, "not-needed");
});

test("a denied, failed, or reasonless second call shows no confirmation", () => {
  const first = call(
    1,
    "thread_delete",
    { threadId: "thread-1" },
    codexResult(confirmationRequired("T1")),
  );
  assert.equal(
    twoStepConfirmation(
      [
        first,
        call(2, "thread_delete", second, "{}"),
        card(3, "denied", undefined),
      ],
      1,
    ),
    undefined,
  );
  const failed = codexResult(errorText({ code: "approval_required" }));
  assert.equal(
    twoStepConfirmation([first, call(2, "thread_delete", second, failed)], 1),
    undefined,
  );
  assert.equal(
    twoStepConfirmation(
      [first, call(2, "thread_delete", { ...second, reason: "  " }, "{}")],
      1,
    ),
    undefined,
  );
});
