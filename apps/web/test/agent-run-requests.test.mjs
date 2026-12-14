import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { RunLog } from "../../local/src/run-log.ts";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true },
  appType: "custom",
});
test.after(async () => {
  await vite.close();
});
const { RunRequestCard, workLogItems } = await vite.ssrLoadModule(
  "/src/features/conversations/agent-run-cards.tsx",
);

const card = (method, request, row = {}) =>
  renderToStaticMarkup(
    React.createElement(RunRequestCard, {
      id: "request",
      row,
      method,
      request: {
        id: "request",
        reason: null,
        permissions: null,
        scopes: [],
        secret: false,
        blocking: true,
        ...request,
      },
      send: async () => undefined,
    }),
  );
const choice = (id) => ({ id, label: id });

test("a managed checkpoint without a command offers only a one-time decision (04 5-3)", () => {
  const html = card("item/commandExecution/requestApproval", {
    kind: "command",
    reason: "Deploy checkpoint",
    choices: ["accept", "decline", "cancel"].map(choice),
    params: { kind: "humanCommand", command: null },
  });
  assert.match(html, /Managed checkpoint/);
  assert.match(html, /Deploy checkpoint/);
  assert.doesNotMatch(html, /item\/commandExecution/);
  assert.doesNotMatch(html, /Allow for this session/);
});

test("input for an existing terminal keeps its own title", () => {
  const html = card("item/commandExecution/requestApproval", {
    kind: "command",
    choices: ["accept", "decline"].map(choice),
    params: { kind: "writeStdin", command: "npm test" },
  });
  assert.match(html, /Send input to terminal\?/);
});

test("a device verification shows its title and description and only declines (04 5-8)", () => {
  const html = card("mcpServer/elicitation/request", {
    kind: "mcp_input",
    choices: ["decline", "cancel"].map(choice),
    params: {
      serverName: "codex",
      mode: "openai/userVerification",
      title: "Confirm deployment",
      description: "Verify on this device to continue.",
    },
  });
  assert.match(html, /Device verification/);
  assert.match(html, /Confirm deployment/);
  assert.match(html, /Verify on this device to continue\./);
  assert.match(html, />Deny</);
  assert.match(html, />Cancel</);
  assert.doesNotMatch(html, /Accept|Allow|Unsupported response format/);
});

test("a declined device verification reads Denied and drops the pending note", () => {
  const html = card(
    "mcpServer/elicitation/request",
    {
      kind: "mcp_input",
      choices: ["decline", "cancel"].map(choice),
      params: {
        serverName: "codex",
        mode: "openai/userVerification",
        title: "",
      },
    },
    { resolution: { status: "resolved", answer: { action: "decline" } } },
  );
  assert.match(html, /Verify your identity/);
  assert.match(html, /Denied/);
  assert.doesNotMatch(html, /isn&#x27;t available in Work System/);
});

test("a managed checkpoint listing no one-time decision is unsupported", () => {
  const html = card("item/commandExecution/requestApproval", {
    kind: "unknown",
    choices: [],
    params: { kind: "humanCommand", availableDecisions: ["acceptForSession"] },
  });
  assert.match(html, /Unsupported response format/);
});

test("pending file changes do not assert line counts until the same item reports them", async () => {
  const { WorkLog } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/agent/index",
  );
  const journal = new RunLog();
  const update = (seq, method, changes) => {
    journal.apply({
      seq,
      kind: "notification",
      method,
      nativeThreadId: "thread",
      nativeTurnId: "turn",
      nativeRequestId: null,
      itemId: "edit-notes",
      createdAt: "2026-12-14T00:00:00.000Z",
      payload: { item: { type: "fileChange", id: "edit-notes", changes } },
    });
    const items = workLogItems(journal.rows, () => null, "Test Mac", true);
    assert.equal(items.length, 1);
    return renderToStaticMarkup(React.createElement(WorkLog, { items }));
  };
  const notes = { path: "notes.md", kind: { type: "update" } };
  const pending = update(1, "item/started", [notes]);
  assert.match(pending, /Edited 1 file/);
  assert.doesNotMatch(pending, /data-slot="line-changes"/);
  const other = {
    ...notes,
    path: "other.md",
    diff: "@@ -1 +1 @@\n-before\n+after\n",
  };
  assert.doesNotMatch(
    update(2, "item/started", [notes, other]),
    /data-slot="line-changes"/,
  );
  const ready = update(3, "item/completed", [
    { ...notes, diff: "@@ -0,0 +1 @@\n+line\n" },
    other,
  ]);
  assert.match(ready, />\+2</);
  assert.match(ready, />-1</);
  const empty = update(4, "item/completed", [
    { path: "empty.md", kind: { type: "add" }, diff: "" },
  ]);
  assert.match(empty, />\+0</);
  assert.match(empty, />-0</);
});

test("work log keeps execution and results visible amid Codex bookkeeping (P-232 photo 11)", async () => {
  const { WorkLog } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/agent/index",
  );
  const journal = new RunLog();
  let seq = 0;
  const notify = (method, payload = {}, itemId = null) =>
    journal.apply({
      seq: ++seq,
      kind: "notification",
      method,
      nativeThreadId: "thread",
      nativeTurnId: "turn",
      nativeRequestId: null,
      itemId,
      createdAt: "2026-12-03T00:00:00.000Z",
      payload,
    });

  for (let i = 0; i < 26; i++) {
    notify("mcpServer/startupStatus/updated", { status: "ready" });
  }
  const command = notify(
    "item/started",
    { item: { type: "commandExecution", command: "pnpm check" } },
    "command",
  );
  notify(
    "item/completed",
    {
      item: {
        type: "commandExecution",
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "All checks passed",
      },
    },
    "command",
  );
  const tool = notify(
    "item/completed",
    { item: { type: "mcpToolCall", tool: "Read file", result: "README.md" } },
    "tool",
  );
  for (let i = 0; i < 26; i++) {
    notify("mcpServer/startupStatus/updated", { status: "ready" });
  }
  notify("item/completed", {
    item: { type: "agentMessage", text: "Verification complete" },
  });
  notify("warning", { message: "Tools returned a warning" });
  notify("mcpServer/futureInteractiveEvent");
  const metadata = [
    "turn/moderationMetadata",
    "thread/tokenUsage/updated",
    "account/rateLimits/updated",
    "thread/goal/cleared",
    "thread/name/updated",
    "thread/readState/changed",
    "thread/settings/updated",
    "thread/status/changed",
  ];
  for (const method of metadata) notify(method);

  const original = structuredClone(journal.rows);
  const items = workLogItems(journal.rows, () => null, "Test Mac", true);
  const html = renderToStaticMarkup(React.createElement(WorkLog, { items }));
  assert.doesNotMatch(html, /Show \d+ more|mcpServer\/startupStatus\/updated/);
  for (const method of metadata) assert.ok(!html.includes(method), method);
  assert.match(html, /pnpm check/);
  assert.match(html, /Read file/);
  assert.match(html, /Verification complete/);
  assert.match(html, /Tools returned a warning/);
  assert.match(html, /mcpServer\/futureInteractiveEvent/);
  const commandItem = items.find(
    (item) => item.id === String(command.entry.seq),
  );
  assert.equal(commandItem.exitCode, 0);
  assert.equal(commandItem.output, "All checks passed");
  assert.equal(
    items.find((item) => item.id === String(tool.entry.seq)).result,
    "README.md",
  );
  assert.deepEqual(journal.rows, original);
});

test("DA-06 only opens a freshly authorized device Diff from the recorded work-log entry", async () => {
  const { rowChangeLogItem } = await vite.ssrLoadModule(
    "/src/features/conversations/agent-row-log.tsx",
  );
  const row = {
    id: "receipt",
    database: "workspace",
    schema: "public",
    table: "people",
    count: 1,
    branch: "issue-thread",
    issueKey: "FLOW-001",
  };
  const visits = [];
  let latest = row;
  const item = rowChangeLogItem(
    row,
    async () => latest,
    (loc) => visits.push(loc),
  );
  assert.match(
    renderToStaticMarkup(item.content),
    />Changed 1 rows in public.people<\/button>/,
  );
  for (const visible of [
    row,
    undefined,
    { ...row, id: "different" },
    { ...row, issueKey: undefined, retained: true },
    { ...row, branch: "original", issueKey: undefined },
  ]) {
    latest = visible;
    await item.content.props.onClick();
  }
  assert.deepEqual(
    visits.map((x) => [x.kind, JSON.parse(x.id)]),
    [
      ["database-local-changes", ["workspace", "FLOW-001"]],
      ["database-local-changes", ["workspace", { threadId: "issue-thread" }]],
      ["database-local-changes", ["workspace", "original"]],
    ],
  );
});

test("command approval formats Cancel run, command prefix rules, and network host rules (04 5-3)", () => {
  const html = card("item/commandExecution/requestApproval", {
    kind: "command",
    reason: "Fetch remote status",
    choices: [
      choice("accept"),
      {
        id: "exec",
        label: JSON.stringify({
          acceptWithExecpolicyAmendment: {
            execpolicy_amendment: ["git", "status"],
          },
        }),
        value: {
          acceptWithExecpolicyAmendment: {
            execpolicy_amendment: ["git", "status"],
          },
        },
      },
      {
        id: "net-allow",
        label: "net-allow",
        value: {
          applyNetworkPolicyAmendment: {
            network_policy_amendment: {
              host: "api.example.com",
              action: "allow",
            },
          },
        },
      },
      {
        id: "net-deny",
        label: "net-deny",
        value: {
          applyNetworkPolicyAmendment: {
            network_policy_amendment: {
              host: "blocked.example.com",
              action: "deny",
            },
          },
        },
      },
      choice("decline"),
      choice("cancel"),
    ],
    params: { command: "git status", cwd: "/repo" },
  });
  assert.match(html, />Cancel run</);
  assert.match(html, />Allow commands starting with git status</);
  assert.match(html, />Allow api\.example\.com</);
  assert.match(html, />Deny blocked\.example\.com</);
});

test("command approval shows the network protocol and the additional permissions it asks for (04 5-3)", () => {
  const html = card("item/commandExecution/requestApproval", {
    kind: "command",
    choices: ["accept", "decline"].map(choice),
    params: {
      command: "pnpm install",
      cwd: "/repo",
      networkApprovalContext: { host: "registry.npmjs.org", protocol: "https" },
      additionalPermissions: {
        network: { enabled: true },
        fileSystem: { read: null, write: ["/Users/me/.npm"] },
      },
    },
  });
  assert.match(html, /registry\.npmjs\.org · https/);
  assert.match(html, /All network access/);
  assert.match(html, /Write \/Users\/me\/\.npm/);
});

test("work log labels steered additional instructions and renders plans as plan items (04 3-6, 3-9)", () => {
  const items = workLogItems(
    [
      {
        entry: {
          seq: 1,
          kind: "message",
          method: "workSystem/turn/steered",
          at: "2026-12-06T12:00:00.000Z",
          status: "completed",
          detail: { text: "Please also update tests." },
        },
      },
      {
        entry: {
          seq: 2,
          kind: "message",
          method: "plan",
          at: "2026-12-06T12:00:05.000Z",
          status: "completed",
          detail: { text: "1. Read spec\n2. Apply fix" },
        },
      },
    ],
    () => null,
    "Mac mini",
    true,
  );
  assert.equal(items[0]?.type, "message");
  assert.match(
    renderToStaticMarkup(items[0].content),
    /Additional instruction/,
  );
  assert.equal(items[1]?.type, "plan");
});

test("issue approval card distinguishes ready, merge, and close pull request effects (04 9-7, 03 ST-10)", async () => {
  const { issueApproval } = await vite.ssrLoadModule(
    "/src/features/conversations/agent-issue-approval.ts",
  );
  const baseFields = {
    title: "Ship PR tools",
    status: "in_progress",
    priority: "medium",
    dueDate: null,
    assigneeId: null,
  };
  const mergeCard = issueApproval(
    {
      command: "projects.issue.update",
      reason: "Owner asked to complete the issue.",
      effect: {
        before: baseFields,
        after: { ...baseFields, status: "completed" },
        readyPulls: [{ number: 3 }],
        mergePulls: [{ number: 11 }],
        closePulls: [{ number: 12 }],
      },
    },
    [],
  );
  assert.equal(mergeCard?.reason, "Owner asked to complete the issue.");
  assert.deepEqual(
    mergeCard?.changes.filter((c) => c.property.startsWith("Pull request #")),
    [
      { property: "Pull request #3", from: "Draft", to: "Ready for review" },
      { property: "Pull request #11", from: "Open", to: "Merge" },
      { property: "Pull request #12", from: "Open", to: "Close" },
    ],
  );
});

test("a plugin tool card offers Always allow in this thread (04 15-2)", () => {
  const html = card("workSystem/action/requestApproval", {
    kind: "tool",
    choices: ["allow", "thread", "deny"].map(choice),
    params: {
      command: "plugin.callRunTool",
      effect: {
        toolName: "add_note",
        toolTitle: "Add note",
        pluginDisplayName: "CRM",
        input: { body: "Called today" },
      },
    },
  });
  assert.match(html, /Use Add note from CRM\?/);
  assert.match(html, />Allow</);
  assert.match(html, />Always allow in this thread</);
  assert.match(html, />Deny</);
});

test("openai/form choices show their images (04 5-8)", () => {
  const image = "data:image/png;base64,iVBORw0KGgo=";
  const form = (requestedSchema) =>
    card("mcpServer/elicitation/request", {
      kind: "mcp_input",
      choices: ["accept", "decline", "cancel"].map(choice),
      params: {
        serverName: "templates",
        mode: "openai/form",
        message: "Pick a style",
        requestedSchema,
      },
    });
  const picker = form({
    type: "object",
    required: ["selection"],
    properties: {
      selection: {
        title: "Style",
        type: "openai/imagePicker",
        items: [{ id: "minimal", title: "Minimal", image }],
      },
    },
  });
  assert.match(picker, />Minimal</);
  assert.ok(picker.includes(`src="${image}"`));
  const files = form({
    type: "object",
    properties: {
      selection: {
        title: "Style",
        type: "string",
        format: "uri",
        "x-openai-input": {
          type: "file",
          options: [
            { uri: "template:bold", title: "Bold", icons: [{ src: image }] },
          ],
        },
      },
    },
  });
  assert.match(files, />Bold</);
  assert.ok(files.includes(`src="${image}"`));
});

test("approval cards name the action and its target (04 9-4, 9-5)", async () => {
  const { issueApproval, workSystemChange } = await vite.ssrLoadModule(
    "/src/features/conversations/agent-issue-approval.ts",
  );
  const people = [{ id: "m-1", name: "Mina" }];
  const channels = [{ id: "c-1", name: "general" }];
  const issueCard = issueApproval(
    {
      command: "thread.create",
      effect: {
        channelId: "c-1",
        channelName: "Roadmap",
        parentThreadId: null,
        visibility: "public",
        body: "Ship the export",
        before: null,
        after: {
          title: "Ship the export",
          status: "todo",
          priority: "none",
          dueDate: null,
          assigneeId: "m-1",
        },
        generate: ["title"],
      },
    },
    people,
  );
  assert.equal(issueCard?.title, "Create issue in #Roadmap?");
  assert.equal(issueCard?.group, "Issues and pull requests");
  assert.deepEqual(issueCard?.changes[0], {
    property: "Content",
    to: "Ship the export",
  });
  assert.ok(issueCard?.changes.some((c) => c.to === "Mina"));
  const lookups = { people, channels };
  const reply = workSystemChange(
    {
      command: "thread.create",
      group: "posts",
      effect: {
        channelId: "c-1",
        parentThreadId: "t-1",
        visibility: "public",
        body: "Done",
      },
    },
    lookups,
  );
  assert.equal(reply?.title, "Post a reply in #general?");
  assert.deepEqual(
    reply?.changes.find((c) => c.property === "Channel"),
    { property: "Channel", to: "general" },
  );
  const titleOf = (command, input) =>
    workSystemChange({ command, effect: { command, input } }, lookups)?.title;
  assert.equal(
    titleOf("channel.archive", { channelId: "c-1" }),
    "Archive #general?",
  );
  assert.equal(
    titleOf("channel.create", { name: "launch" }),
    "Create channel #launch?",
  );
  assert.equal(
    titleOf("member.setRole", { memberId: "m-1", role: "admin" }),
    "Change Mina's role?",
  );
  assert.equal(
    titleOf("projects.addMembers", { projectId: "p-1" }),
    "Add members to this project?",
  );
  assert.equal(
    titleOf("projects.delete", { projectId: "p-1" }),
    "Delete this project?",
  );
  assert.equal(
    titleOf("plugin.restart", { pluginId: "x" }),
    "Restart this plugin?",
  );
});
