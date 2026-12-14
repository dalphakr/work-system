import assert from "node:assert/strict";
import test from "node:test";
import { sendAgentPrompt } from "../src/features/local/composer.ts";
import {
  chooseWorkspaceFolder,
  getWorkspaceFolder,
} from "../src/features/local/workspace-folder.ts";

test("sendAgentPrompt passes workspaceName to local.agent.start", async (t) => {
  const calls = [];
  const saved = ["window", "location", "localStorage"].map((k) =>
    Object.getOwnPropertyDescriptor(globalThis, k),
  );
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:43210",
        token: "fixture-token",
      }),
      chooseFolder: async () => null,
    },
  };
  globalThis.location = new URL("https://workspace.example.test");
  globalThis.localStorage = { getItem: () => null };
  t.after(() => {
    ["window", "location", "localStorage"].forEach((k, i) => {
      if (saved[i]) Object.defineProperty(globalThis, k, saved[i]);
      else delete globalThis[k];
    });
  });
  const agent = {
    connectionId: "conn-1",
    harness: "codex",
    model: "gpt-5",
    alias: "GPT-5",
    prefix: "Codex",
    efforts: ["medium"],
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const u = String(url);
    const name = u.split("/api/commands/").at(-1);
    const body = options?.body ? JSON.parse(options.body) : {};
    calls.push({ name, body });
    if (name === "local.agent.registrations.get")
      return Response.json({ agents: [agent], selected: null });
    if (name === "local.agent.registrations.select")
      return Response.json({ agents: [agent], selected: null });
    if (name === "local.agent.start")
      return Response.json({
        threadId: "11111111-1111-4111-8111-111111111111",
        runId: "22222222-2222-4222-8222-222222222222",
      });
    return new Response(
      JSON.stringify({ error: { code: "unavailable", message: "offline" } }),
      { status: 503, headers: { "content-type": "application/json" } },
    );
  });

  const session = {
    workspace: { id: "ws-1", name: "TeamName" },
    member: { id: "mem-1" },
  };
  await sendAgentPrompt(session, {
    connectionId: "conn-1",
    model: "gpt-5",
    effort: "medium",
    channelId: "ch-1",
    projectId: null,
    parentThreadId: null,
    prompt: "Hello workspace",
  });
  const startCall = calls.find((c) => c.name === "local.agent.start");
  assert.ok(startCall);
  assert.equal(startCall.body.workspaceName, "TeamName");
});

test("getWorkspaceFolder and chooseWorkspaceFolder bridge Agents screen to local runtime", async (t) => {
  const calls = [];
  let pickerResult = null;
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:43210",
        token: "fixture-token",
      }),
      chooseFolder: async () => pickerResult,
    },
  };
  t.after(() => {
    if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow);
    else delete globalThis.window;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const name = String(url).split("/api/commands/").at(-1);
    const body = options?.body ? JSON.parse(options.body) : {};
    calls.push({ name, body });
    if (name === "local.agent.workspaceFolder.get") {
      return Response.json({
        path: "/Users/alice/Work System/TeamName",
        displayPath: "~/Work System/TeamName",
        custom: false,
      });
    }
    if (name === "local.agent.workspaceFolder.set") {
      return Response.json({
        path: "/Users/alice/Projects/scratch",
        displayPath: "~/Projects/scratch",
        custom: true,
      });
    }
    return new Response(
      JSON.stringify({ error: { code: "not_found", message: "Unknown" } }),
      { status: 404, headers: { "content-type": "application/json" } },
    );
  });

  const session = {
    workspace: { id: "ws-1", name: "TeamName" },
    member: { id: "mem-1" },
  };
  const current = await getWorkspaceFolder(session);
  assert.deepEqual(current, {
    path: "/Users/alice/Work System/TeamName",
    displayPath: "~/Work System/TeamName",
    custom: false,
  });

  // Cancelling the folder picker leaves the current folder untouched.
  pickerResult = null;
  assert.equal(await chooseWorkspaceFolder(session), null);
  assert.equal(
    calls.filter((c) => c.name === "local.agent.workspaceFolder.set").length,
    0,
  );

  // Confirming a folder sends the one-time grantId to local.agent.workspaceFolder.set.
  const grantId = "5051a1dc-4483-4e94-b8f1-bb23fb080130";
  pickerResult = { grantId };
  const updated = await chooseWorkspaceFolder(session);
  assert.deepEqual(updated, {
    path: "/Users/alice/Projects/scratch",
    displayPath: "~/Projects/scratch",
    custom: true,
  });
  assert.deepEqual(calls, [
    {
      name: "local.agent.workspaceFolder.get",
      body: {
        expectedMemberId: "mem-1",
        expectedWorkspaceId: "ws-1",
        workspaceName: "TeamName",
      },
    },
    {
      name: "local.agent.workspaceFolder.set",
      body: {
        expectedMemberId: "mem-1",
        expectedWorkspaceId: "ws-1",
        grantId,
      },
    },
  ]);
});
