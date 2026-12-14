import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const session = {
  workspace: { id: "ws-1", name: "Work" },
  member: { id: "mem-1", name: "Alice", avatar: null, active: true },
};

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

const agentThreadMod = await vite.ssrLoadModule(
  "/src/features/conversations/agent-thread.ts",
);
const agentRunViewMod = await vite.ssrLoadModule(
  "/src/features/conversations/agent-run-view.tsx",
);
const { useComposerIssue } = await vite.ssrLoadModule(
  "/src/features/conversations/current-issue.tsx",
);
const { ComposerContext } = await vite.ssrLoadModule(
  "@work-system/ui/patterns/composer/composer-context",
);
const serverReloginMod = await vite.ssrLoadModule(
  "/src/features/account/server-relogin.tsx",
);
const threadActionsMenuMod = await vite.ssrLoadModule(
  "/src/features/conversations/thread-actions-menu.tsx",
);

function withBrowserGlobals(fn) {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = {
    location: { origin: "http://127.0.0.1:3000" },
    workSystemLocal: { discovery: async () => ({}) },
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    return fn();
  } finally {
    if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow);
    else delete globalThis.window;
  }
}

test("04 3-1: agentBadge passes the local Agent name for the avatar Tooltip", () => {
  assert.equal(typeof agentThreadMod.agentBadge, "function");
  assert.equal(
    agentThreadMod.agentBadge({
      deletedAt: null,
      authorCloudAgent: null,
      agentPostKind: null,
      authorAgent: "Codex Work",
    }),
    "Codex Work",
  );
  assert.equal(
    agentThreadMod.agentBadge(
      {
        deletedAt: null,
        authorCloudAgent: null,
        agentPostKind: "thread",
        authorAgent: null,
      },
      "QA Agent",
    ),
    "QA Agent",
  );
  assert.equal(
    agentThreadMod.agentBadge({
      deletedAt: null,
      authorCloudAgent: { service: "codex", disconnected: false },
      agentPostKind: null,
      authorAgent: "Cloud Bot",
    }),
    false,
  );
});

test("04 3-3: agentReplyAvatarTooltip formats {Agent} · {Owner} · {Ended time}", () => {
  assert.equal(typeof agentRunViewMod.agentReplyAvatarTooltip, "function");
  const ended = "2026-12-07T05:14:00.000Z";
  const completed = agentRunViewMod.agentReplyAvatarTooltip({
    agentName: "QA Agent",
    harness: "codex",
    ownerName: "Alice",
    finishedAt: ended,
  });
  assert.ok(completed.startsWith("QA Agent · Alice · "));
  const running = agentRunViewMod.agentReplyAvatarTooltip({
    agentName: null,
    harness: "claude",
    ownerName: "Alice",
    finishedAt: null,
  });
  assert.equal(running, "Claude · Alice");
  const workSystem = agentRunViewMod.agentReplyAvatarTooltip({
    agentName: null,
    harness: "work-system",
    ownerName: "Alice",
    finishedAt: null,
  });
  assert.equal(workSystem, "Work System · Alice");
});

test("04 7-3: composer currentIssue carries checked-out branch when there is no current issue", () => {
  const result = withBrowserGlobals(() => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const p = {
      session,
      command: async () => ({}),
      navigate() {},
    };
    const account = [session.workspace.id, session.member.id];
    client.setQueryData(["composer-checkout", ...account, "proj-1"], {
      branch: "feature/explore",
      dirty: false,
    });
    client.setQueryData(
      ["composer-current", ...account, "proj-1", "feature/explore"],
      null,
    );
    let captured;
    function Probe() {
      const ctx = useComposerIssue(p, "proj-1", undefined);
      captured = ctx.currentIssue;
      return React.createElement(ComposerContext, {
        context: "channel",
        currentIssue: ctx.currentIssue,
      });
    }
    const html = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(Probe),
      ),
    );
    return { captured, html };
  });
  assert.equal(result.captured?.id, undefined);
  assert.equal(result.captured?.branch, "feature/explore");
  assert.match(result.html, /feature\/explore/);
});

test("04 12-22: ServerRelogin does not start server login before responsibility consent", () => {
  let loginCalls = 0;
  withBrowserGlobals(() => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(serverReloginMod.ServerRelogin, {
          session,
          command: async (cmd) => {
            if (cmd?.name === "aiModel.startServerLogin") loginCalls++;
            return {};
          },
          model: {
            id: "11111111-1111-7111-8111-111111111111",
            ownerId: session.member.id,
            provider: "chatgpt",
            method: "subscription",
            scope: "workspace",
            models: [{ modelId: "gpt-5", alias: "GPT 5", enabled: true }],
            baseUrl: null,
            keyLast4: "",
            monthlyLimit: null,
            defaultModelId: "gpt-5",
            workspaceDefault: true,
            status: "needs_attention",
            reason: "signed_out",
          },
          onClose() {},
        }),
      ),
    );
  });
  assert.equal(loginCalls, 0);
});

test("04 1303/1306: thread-actions-menu maps Stop agent and Agent reply Retry/Stop props", () => {
  assert.equal(typeof threadActionsMenuMod.agentMenuProps, "function");
  assert.deepEqual(
    threadActionsMenuMod.agentMenuProps({
      onStopAgent: () => {},
      agentReply: { onRetry: () => {}, onStop: () => {} },
    }),
    {
      canStopAgent: true,
      agentReply: { canRetry: true, canStop: true },
    },
  );
  assert.deepEqual(threadActionsMenuMod.agentMenuProps({}), {
    canStopAgent: false,
    agentReply: undefined,
  });
});

test("04 12-16: unreadable credentials show recovery advice only to permitted editors", async () => {
  const { useModelEntries } = await vite.ssrLoadModule(
    "/src/features/account/model-entries.ts",
  );
  const row = {
    id: "model-id",
    scope: "workspace",
    provider: "compatible",
    method: "api_key",
    models: [{ modelId: "demo", alias: "Demo", enabled: true }],
    status: "needs_attention",
    reason: "unreachable",
    credentialsUnreadable: true,
  };
  function entry(ownerId, admin, unreadable = true) {
    return withBrowserGlobals(() => {
      let result;
      function Probe() {
        result = useModelEntries(
          { session },
          [{ ...row, ownerId, credentialsUnreadable: unreadable }],
          new Map(),
          null,
          admin,
          [],
        ).entries[0];
        return null;
      }
      renderToStaticMarkup(
        React.createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          React.createElement(Probe),
        ),
      );
      return result;
    });
  }
  for (const item of [entry(session.member.id, false), entry("other", true)]) {
    assert.equal(item.permissions.canEdit, true);
    assert.match(item.status.message, /can't read credentials. Edit/);
  }
  const member = entry("other", false);
  assert.equal(member.permissions.canEdit, false);
  assert.doesNotMatch(member.status.message, /Edit/);
  // Advice now belongs to the model card, next to its permission-gated Edit action.
  const { ModelsScreen } = await vite.ssrLoadModule(
    "@work-system/ui/screens/ai-models/models-screen",
  );
  const { TooltipProvider } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const card = renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(ModelsScreen, {
        content: { state: "ready", personal: [], workspace: [member] },
        canManageWorkspace: false,
        onEdit() {},
      }),
    ),
  );
  assert.equal(
    card.split("Ask a workspace admin to reconnect it.").length - 1,
    1,
  );
  assert.doesNotMatch(card, /aria-label="Edit /);
  assert.equal(
    entry("other", true, false).status.message,
    "Can't reach this model from the server.",
  );
});

test("04 3-9: a canceled queue entry shows one status and keeps Retry and the thread link", () => {
  const marker = "Canceled before start";
  function render(source, overrides = {}) {
    return withBrowserGlobals(() => {
      const run = {
        state: "interrupted",
        durationMs: 0,
        harness: "work-system",
        body: marker,
        ...overrides,
      };
      const local = { compactions: [], fileRestores: [], retry() {} };
      return renderToStaticMarkup(
        React.createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          React.createElement(
            agentRunViewMod.AgentRunReply,
            {
              p: { session },
              view: { run, items: [], own: true, local },
              source,
              bodyLink: React.createElement("a", { href: "#answer" }, "Open"),
            },
            React.createElement("p", null, source),
          ),
        ),
      );
    });
  }
  const canceled = render(marker);
  assert.equal(canceled.split(marker).length - 1, 1);
  assert.match(canceled, />Retry</);
  assert.match(canceled, /href="#answer"/);
  assert.match(render("Permission denied"), /<p>Permission denied<\/p>/);
  const original = /<p>Canceled before start/;
  assert.match(render(marker, { durationMs: 1000 }), original);
  assert.match(render(marker, { state: "completed" }), original);
  const failed = render("Partial answer", {
    state: "failed",
    error: "Offline",
  });
  assert.match(failed, /Offline/);
  assert.match(failed, /Partial answer/);
});

function cachedModelErrors() {
  // Observe settled failures without a new fetch on mount.
  const client = new QueryClient({
    defaultOptions: { queries: { retryOnMount: false } },
  });
  const key = ["account", session.workspace.id, session.member.id];
  async function fail(suffix, message) {
    const error = new Error(message);
    await assert.rejects(
      client.fetchQuery({
        queryKey: [...key, ...suffix],
        queryFn: () => Promise.reject(error),
      }),
      error,
    );
    return error;
  }
  return { client, fail };
}

test("04 12: a personal local model ignores an inactive subscription failure only", async () => {
  const { useModelEntries } = await vite.ssrLoadModule(
    "/src/features/account/model-entries.ts",
  );
  const { client, fail } = cachedModelErrors();
  const local = {
    id: "personal",
    ownerId: session.member.id,
    scope: "personal",
    method: "local_llm",
    provider: "ollama",
    models: [{ modelId: "tiny", alias: "Tiny", enabled: true }],
  };
  function errors(row) {
    return withBrowserGlobals(() => {
      let result;
      function Probe() {
        result = useModelEntries(
          { session },
          [row],
          new Map(),
          null,
          false,
          [],
        );
        return null;
      }
      renderToStaticMarkup(
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(Probe),
        ),
      );
      return result.failures.map((query) => query.error);
    });
  }
  const subscription = await fail(
    ["subscription-harnesses"],
    "Local operation failed.",
  );
  assert.deepEqual(errors(local), []);
  const catalog = await fail(["device-catalog", local.id], "Catalog failed");
  assert.deepEqual(errors(local), [catalog]);
  assert.deepEqual(
    errors({ ...local, method: "subscription", provider: "chatgpt" }),
    [subscription],
  );
  client.clear();
});

test("04 12: registration displays subscription errors only for a personal subscription", async () => {
  const { ModelRegistration } = await vite.ssrLoadModule(
    "/src/features/account/model-registration.tsx",
  );
  const { client, fail } = cachedModelErrors();
  await fail(["subscription-harnesses"], "Subscription check failed");
  const render = (method, provider) =>
    withBrowserGlobals(() =>
      renderToStaticMarkup(
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(ModelRegistration, {
            session,
            model: { scope: "personal", method, provider, models: [] },
          }),
        ),
      ),
    );
  const notice = /Subscription check failed/;
  assert.match(render("subscription", "chatgpt"), notice);
  assert.doesNotMatch(render("local_llm", "ollama"), notice);
  assert.doesNotMatch(render("api_key", "compatible"), notice);
  client.clear();
});

test("04 1213: recovery stays scoped to the right registration and does not expose a key", async () => {
  const { ModelsScreen } = await vite.ssrLoadModule(
    "@work-system/ui/screens/ai-models/models-screen",
  );
  const { TooltipProvider } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const entries = [true, false].map((canEdit) => ({
    id: canEdit ? "mine" : "peer",
    provider: "Ollama",
    method: "local_llm",
    status: {
      state: "needs_attention",
      reason: "credentials_rejected",
      message: "Server can't read credentials.",
    },
    models: [
      {
        id: "m",
        alias: canEdit ? "Drafts" : "Docs",
        modelId: canEdit ? "local/first" : "local/second",
        enabled: true,
        efforts: [],
      },
    ],
    permissions: { canEdit, canRemove: canEdit, canChangeScope: canEdit },
    limits: [],
    apiKey: "must-not-leak",
  }));
  const html = renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(ModelsScreen, {
        content: { state: "ready", personal: [], workspace: entries },
        canManageWorkspace: false,
        onEdit() {},
      }),
    ),
  );
  assert.match(html, /aria-label="Edit Drafts"/);
  assert.doesNotMatch(html, /Edit Docs|must-not-leak/);
  assert.equal(
    html.split("Ask a workspace admin to reconnect it.").length - 1,
    1,
  );
  assert.match(html, /local\/second/);
});

test("04 1213: pending activity titles use prompt previews and only stop local runs", async () => {
  const { AgentActivityScreen } = await vite.ssrLoadModule(
    "@work-system/ui/screens/ai-models/agent-activity-screen",
  );
  const { TooltipProvider } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const unfinished = ["Read notes", "Read files"].map((promptPreview, id) => ({
    id: String(id),
    title: "",
    promptPreview,
    state: "running",
    agentName: "Writer",
    location: "# draft",
    duration: "1s",
    startedAt: "2026-12-13T04:20:00Z",
    otherDeviceName: id ? "Elsewhere" : undefined,
  }));
  const html = renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(AgentActivityScreen, {
        content: { state: "ready", unfinished, recent: [] },
      }),
    ),
  );
  assert.match(html, /aria-label="Stop Read notes .+"/);
  assert.match(html, /Read files/);
  assert.doesNotMatch(html, /Stop Read files|Untitled thread/);
});

test("04 1213: deletion targets distinguish a matching first paragraph without a new link", async () => {
  const { CloudPostTarget } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/agent/cloud-agent-approval-card",
  );
  const data = { excerpt: "Matching first paragraph…", moreLines: 2 };
  const html = renderToStaticMarkup(
    React.createElement(CloudPostTarget, {
      author: "Alice",
      channel: "# notes",
      postedAt: "2026-12-13T04:20:00Z",
      ...data,
    }),
  );
  assert.match(html, /<time .*? at .*?<\/time>/);
  assert.match(html, /2 more lines/);
  assert.doesNotMatch(html, /rest|last|href=/);
});

test("04 1213: cached conversation stays scoped to the active member and workspace", async () => {
  const { CachedThread } = await vite.ssrLoadModule(
    "/src/features/local/agent-screens.tsx",
  );
  const { TooltipProvider } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const client = new QueryClient();
  const id = "c6d3c92c-81a7-4488-a5d1-483b39104dd2";
  const key = ["cached-agent", session.workspace.id, session.member.id, id];
  const data = {
    thread: { id, channelId: "a", projectId: null },
    messages: [
      {
        role: "user",
        metadata: {
          thread_id: "p",
          author: "Taylor",
          posted_at: "2026-12-13T04:20:00Z",
        },
        content: [{ text: "Local draft" }],
      },
      {
        role: "assistant",
        metadata: { thread_id: "a", agent: "Helper" },
        content: [{ text: "Private result" }],
      },
    ],
  };
  client.setQueryData(key, data);
  const render = (identity) =>
    withBrowserGlobals(() =>
      renderToStaticMarkup(
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(CachedThread, {
              session: identity,
              location: { id },
            }),
          ),
        ),
      ),
    );
  const html = render(session);
  assert.match(html, /Taylor/);
  assert.match(html, /Helper/);
  assert.match(html, /Private result/);
  for (const identity of [
    { ...session, member: { ...session.member, id: "another" } },
    { ...session, member: { ...session.member, active: false } },
    { ...session, workspace: { ...session.workspace, id: "elsewhere" } },
  ])
    assert.doesNotMatch(render(identity), /Private result|Local draft|Taylor/);
  client.setQueryData(key, {
    ...data,
    thread: { ...data.thread, id: "wrong" },
  });
  assert.match(
    render(session),
    /Couldn't load this conversation|Couldn&#x27;t load this conversation/,
  );
  assert.doesNotMatch(render(session), /Private result/);
  client.clear();
});

test("04 1213: only the owner resumes a pending connection and the first match shows its ID", async () => {
  const { FirstModel } = await vite.ssrLoadModule(
    "/src/features/account/models.tsx",
  );
  const client = new QueryClient();
  const models = ["model-a", "model-b"].map((modelId) => ({
    id: modelId,
    scope: "workspace",
    provider: "chatgpt",
    method: "subscription",
    defaultModelId: modelId,
    status: "pending",
    models: [{ modelId, alias: "Writing" }],
  }));
  client.setQueryData(
    ["account", session.workspace.id, session.member.id, "models"],
    { models },
  );
  const render = (role) =>
    withBrowserGlobals(() =>
      renderToStaticMarkup(
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(FirstModel, {
            session: { ...session, member: { ...session.member, role } },
          }),
        ),
      ),
    );
  const owner = render("owner");
  assert.match(owner, /Reconnect/);
  assert.match(owner, /Writing/);
  assert.match(owner, /model-a/);
  assert.doesNotMatch(owner, /model-b/);
  const member = render("member");
  assert.match(member, /Ask the workspace owner/);
  assert.doesNotMatch(member, /Reconnect|model-a|model-b/);
  client.clear();
});
