import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const session = {
  workspace: { id: "ws-1" },
  member: { id: "mem-1" },
};

test("agent_run_in_progress renders the 04 7-5 Alert Dialog and Stop and switch stops runs then retries", async (t) => {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:43210",
        token: "fixture-token",
      }),
      chooseFolder: async () => null,
    },
  };
  t.after(() => {
    if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow);
    else delete globalThis.window;
  });

  const calls = [];
  let activeAgents = 2;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const name = String(url).split("/api/commands/").at(-1);
    const body = options?.body ? JSON.parse(options.body) : {};
    calls.push({ name, body });
    if (name === "local.setCurrentIssue" && activeAgents > 0) {
      return new Response(
        JSON.stringify({
          error: {
            code: "agent_run_in_progress",
            message: `${activeAgents} agents are working in this project.`,
            count: activeAgents,
          },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    }
    if (name === "local.agent.stopProject") {
      activeAgents = 0;
      return Response.json({ ok: true, stopped: 2 });
    }
    if (name === "local.agent.unfinishedRuns") {
      return Response.json({ count: activeAgents });
    }
    if (name === "local.setCurrentIssue") {
      return Response.json({ branch: body.branch });
    }
    return new Response(
      JSON.stringify({ error: { code: "not_found", message: "unknown" } }),
      { status: 404, headers: { "content-type": "application/json" } },
    );
  });

  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true },
    appType: "custom",
  });
  t.after(async () => {
    await vite.close();
  });

  const { AlertDialog } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/alert-dialog",
  );
  const { LocalCommandError, localCommand } = await vite.ssrLoadModule(
    "/src/features/local/client.ts",
  );
  const {
    AgentSwitchAlertBody,
    AgentSwitchAlertDialog,
    agentRunInProgress,
    projectAgentRuns,
    stopAndRetryProjectSwitch,
  } = await vite.ssrLoadModule("/src/features/projects/agent-switch-alert.tsx");
  // Both web entrypoints load cleanly with the new alert dialog integration.
  const switchBranch = await vite.ssrLoadModule(
    "/src/features/projects/switch-branch.tsx",
  );
  const currentIssue = await vite.ssrLoadModule(
    "/src/features/conversations/current-issue.tsx",
  );
  assert.equal(typeof switchBranch.useBranchSwitch, "function");
  assert.equal(typeof currentIssue.useComposerIssue, "function");

  // 03 BR-04: the project's unfinished runs are read before the local-changes Dialog.
  assert.equal(await projectAgentRuns("proj-1"), 2);

  // First attempt fails with agent_run_in_progress carrying the active run count.
  let blocked = null;
  try {
    await localCommand("local.setCurrentIssue", {
      projectId: "proj-1",
      issueKey: "PAY-003",
      branch: "pay-003-add-retry",
    });
  } catch (error) {
    assert.ok(error instanceof LocalCommandError);
    assert.equal(error.code, "agent_run_in_progress");
    assert.equal(error.count, 2);
    blocked = agentRunInProgress(error);
  }
  assert.deepEqual(blocked, { count: 2 });

  // Alert Dialog shows the exact 04 7-5 prompt and Stop and switch action.
  const html = renderToStaticMarkup(
    React.createElement(
      AlertDialog,
      { open: true },
      React.createElement(AgentSwitchAlertBody, {
        count: blocked.count,
        projectName: "Payments",
        stopping: false,
        onCancel: () => {},
        onConfirm: () => {},
      }),
    ),
  );
  assert.match(
    html,
    /2 agents are working in Payments\. Stop them and switch\?/,
  );
  assert.match(html, />Cancel</);
  assert.match(html, />Stop and switch</);
  assert.equal(typeof AgentSwitchAlertDialog, "function");

  // Confirming Stop and switch stops project runs, clears the dialog, and retries.
  let cleared = false;
  let switched = null;
  await stopAndRetryProjectSwitch(
    "proj-1",
    session,
    () => {
      cleared = true;
    },
    async () => {
      switched = await localCommand("local.setCurrentIssue", {
        projectId: "proj-1",
        issueKey: "PAY-003",
        branch: "pay-003-add-retry",
      });
    },
  );
  assert.equal(cleared, true);
  assert.deepEqual(switched, { branch: "pay-003-add-retry" });
  assert.deepEqual(
    calls.map((c) => c.name),
    [
      "local.agent.unfinishedRuns",
      "local.setCurrentIssue",
      "local.agent.stopProject",
      "local.setCurrentIssue",
    ],
  );
  assert.deepEqual(calls[0].body, { projectId: "proj-1" });
  assert.deepEqual(calls[2].body, {
    projectId: "proj-1",
    expectedMemberId: "mem-1",
    expectedWorkspaceId: "ws-1",
  });
});
