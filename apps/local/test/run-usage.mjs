import assert from "node:assert/strict";
import test from "node:test";
import { accountWindows, contextSnapshot } from "../src/run-usage.ts";

test("occupancy uses the last measurement and does not estimate a missing window", () => {
  const last = { inputTokens: 15, outputTokens: 5, totalTokens: 20 };
  const total = { inputTokens: 250, outputTokens: 50, totalTokens: 300 };
  const read = (modelContextWindow) =>
    contextSnapshot({ last, total, modelContextWindow }, "now");
  assert.equal(read(null).remainingPercent, null);
  assert.equal(read(null).last.totalTokens, 20);
  assert.equal(read(100).remainingPercent, 80);
  assert.equal(read(10).remainingPercent, 0);
  assert.equal(contextSnapshot({ total }, "now"), undefined);
});

test("late baselines fill other windows without overwriting a newer notification", () => {
  const partial = accountWindows(
    [],
    {
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 99, resetsAt: 12345 },
      },
    },
    "new",
    false,
  );
  const merged = accountWindows(
    partial,
    {
      rateLimitsByLimitId: {
        codex: { primary: { usedPercent: 15 }, secondary: { usedPercent: 81 } },
        other: { primary: { usedPercent: 23 } },
      },
      rateLimits: { limitId: "codex", primary: { usedPercent: 15 } },
    },
    "initial",
    true,
  );
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((w) => w.usedPercent),
    [99, 81, 23],
  );
  assert.equal(merged[0].observedAt, "new");
  const final = accountWindows(
    merged,
    { rateLimits: { limitId: "codex", primary: { usedPercent: 100 } } },
    "later",
    false,
  );
  assert.equal(final[0].resetsAt, 12345);
  assert.equal(final[1].usedPercent, 81);
  const cleared = accountWindows(
    final,
    {
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 0, resetsAt: null },
      },
    },
    "reset",
    false,
  );
  assert.equal(cleared[0].resetsAt, null);
});

test("usage counts only this native turn and preserves unknown directions and measured zero", async () => {
  const { CodexTurnUsage, claudeResultUsage } = await import("../src/run-usage.ts");
  const turn = new CodexTurnUsage();
  const first = { last: { inputTokens: 0 }, total: { inputTokens: 350 } };
  assert.deepEqual(turn.read(first, "selected"), { modelId: "selected", inputTokens: 0 });
  const second = { last: { inputTokens: 12, outputTokens: 5 }, total: { inputTokens: 362, outputTokens: 100 } };
  for (let i=0;i<2;i++) assert.deepEqual(turn.read(second,"selected"), {modelId:"selected",inputTokens:12,outputTokens:5});
  assert.deepEqual(claudeResultUsage({actual:{inputTokens:0,outputTokens:7}},"requested"),{modelId:"actual",inputTokens:0,outputTokens:7});
  assert.deepEqual(claudeResultUsage(undefined,"actual"),{modelId:"actual"});
  assert.equal(claudeResultUsage(undefined),undefined);
});
