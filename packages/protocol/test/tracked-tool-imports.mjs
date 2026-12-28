import assert from "node:assert/strict";
import test from "node:test";

// Import plugins first. A barrel or an agent-runs import before this line
// can hide an initialization cycle through the journal projection.
test("plugins and the protocol entry load before agent-runs", async () => {
  const { pluginRun } = await import("@work-system/protocol/plugins");
  assert.ok(pluginRun.shape.tools);
  const api = await import("@work-system/protocol");
  assert.equal(typeof api.defineCommand, "function");
  const { agentToolName } = await import("@work-system/protocol/agent-runs");
  const { isTrackedTool } = await import("@work-system/protocol/tracked-tools");
  for (const [command, name] of [
    ["thread.get", "get_thread"],
    ["context.getThread", "context_get_thread"],
    ["context.getChannel", "context_get_channel"],
    ["thread.search", "search_threads"],
    ["thread.list", "list_threads"],
  ]) {
    assert.equal(agentToolName(command), name);
    assert.ok(isTrackedTool(name));
    assert.ok(isTrackedTool(`mcp__work_system__${name}`));
    assert.ok(!isTrackedTool(name, "another_server"));
  }
  assert.equal(agentToolName("projects.issue.update"), "issue_update");
  assert.ok(!isTrackedTool("issue_update"));
});
