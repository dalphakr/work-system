import assert from "node:assert/strict";
import test from "node:test";
import { pluginToolApproval } from "../src/features/conversations/agent-plugin-tool-approval.ts";

const params = (effect) => ({
  runId: "run-1",
  callId: "call-1",
  command: "plugin.callRunTool",
  effect: {
    pluginId: "plugin-1",
    releaseId: "release-1",
    pluginDisplayName: "CRM",
    toolName: "log_activity",
    toolTitle: "Log activity",
    input: { company: "Hanbit", note: { text: "Called" } },
    ...effect,
  },
});

test("a plugin tool card names the tool and the plugin with its input", () => {
  assert.deepEqual(pluginToolApproval(params({})), {
    type: "public-change",
    group: "Plugin tools",
    title: "Use Log activity from CRM?",
    changes: [
      { property: "company", to: "Hanbit" },
      { property: "note", to: '{"text":"Called"}' },
    ],
  });
});

test("a tool the plugin marks destructive says so on its card and keeps every input row", () => {
  const card = pluginToolApproval(
    params({
      destructive: true,
      input: { Warning: "keep", company: "Hanbit" },
    }),
  );
  assert.equal(
    card.content,
    "CRM marks this tool as able to delete or overwrite data.",
  );
  assert.deepEqual(card.changes, [
    { property: "Warning", to: "keep" },
    { property: "company", to: "Hanbit" },
  ]);
});

test("a Dev plugin tool card names the tool and keeps the destructive mark", () => {
  assert.deepEqual(
    pluginToolApproval({
      runId: "run-1",
      callId: "call-1",
      command: "plugin.callRunTool",
      effect: { toolName: "delete_company", destructive: true },
    }),
    {
      type: "public-change",
      group: "Plugin tools",
      title: "Use delete_company?",
      content:
        "The plugin marks this tool as able to delete or overwrite data.",
    },
  );
});

test("other Work System changes are left to the general card", () => {
  assert.equal(
    pluginToolApproval({ command: "thread.update", effect: { input: {} } }),
    undefined,
  );
});
