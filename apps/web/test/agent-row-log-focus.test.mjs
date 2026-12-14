import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

async function until(predicate) {
  const end = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < end, `Timed out waiting for ${predicate}`);
    await delay(10);
  }
}

test("DA-06 keeps the focused row through polling and verifies Enter against current access", async (t) => {
  const dom = new JSDOM('<!doctype html><main id="app"></main>', {
    url: "http://localhost",
  });
  for (const key of ["window", "document", "HTMLElement", "AbortController"]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  // Import after installing the DOM so React Query uses its client-side poll timer.
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider, useIsFetching } = await import(
    "@tanstack/react-query"
  );
  const { userEvent } = await import("@testing-library/user-event");
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRoot(document.getElementById("app"));
  t.after(async () => {
    root.unmount();
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const { useRunRowLog } = await vite.ssrLoadModule(
    "/src/features/conversations/agent-row-log.tsx",
  );
  const { historyIssueChanged } = await vite.ssrLoadModule(
    "/src/history-access.ts",
  );

  const session = {
    workspace: { id: randomUUID() },
    member: { id: randomUUID() },
  };
  const run = {
    runId: randomUUID(),
    threadId: randomUUID(),
    answerId: randomUUID(),
    state: "running",
    logsVisible: true,
  };
  const row = {
    id: randomUUID(),
    database: "workspace",
    branch: randomUUID(),
    schema: "public",
    table: "people",
    count: 1,
    issueKey: "FLOW-001",
  };
  const visits = [];
  const reads = [];
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:1234",
      token: "fixture",
    }),
  };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(
      new URL(url).pathname,
      "/api/commands/local.data.getRunRowLog",
    );
    const gate = Promise.withResolvers();
    reads.push({
      scope: JSON.parse(init.body),
      ok: () => gate.resolve(Response.json({ entries: [row] })),
      deny: () =>
        gate.resolve(
          Response.json(
            { error: { code: "forbidden", message: "Access revoked" } },
            { status: 403 },
          ),
        ),
    });
    return gate.promise;
  });
  function Screen({ session, local }) {
    const items = useRunRowLog(
      { session, navigate: (location) => visits.push(location) },
      run,
      local,
    );
    const fetching = useIsFetching();
    return React.createElement(
      "section",
      { "data-fetching": fetching },
      items.map((item) =>
        React.createElement("div", { key: item.id }, item.content),
      ),
    );
  }
  function render(current, local = true) {
    root.render(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(Screen, { session: current, local }),
      ),
    );
  }
  const button = () => document.querySelector("button");
  const fetching = () =>
    document.querySelector("section")?.dataset.fetching === "1";
  const keyboard = userEvent.setup({ document });
  render(session);
  await until(() => reads.length === 1);
  reads[0].ok();
  await until(() => button() && !fetching());
  const first = button();
  first.focus();
  await until(() => reads.length === 2 && fetching()); // 1.5 s poll
  assert.ok(button() === first, "Polling replaced the focused button");
  assert.equal(document.activeElement, first);
  reads[1].ok();
  await until(() => !fetching());
  assert.equal(document.activeElement, first);

  await keyboard.keyboard("{Enter}");
  await until(() => reads.length === 3 && fetching());
  assert.equal(document.activeElement, first);
  assert.equal(visits.length, 0);
  reads[2].ok();
  await until(() => visits.length === 1);
  assert.deepEqual(visits[0], {
    kind: "database-local-changes",
    id: JSON.stringify(["workspace", "FLOW-001"]),
  });

  await keyboard.keyboard("{Enter}");
  await until(() => reads.length === 4);
  window.dispatchEvent(
    new window.CustomEvent(historyIssueChanged, { detail: row.branch }),
  );
  await until(() => reads.length === 5 && !button());
  reads[3].ok(); // Previous permission check finishes after the reset.
  reads[4].deny();
  await until(() => !fetching());
  await keyboard.keyboard("{Enter}");
  assert.equal(button(), null);
  assert.equal(visits.length, 1);

  // Recover the same row, then replace the registration while an Enter is pending.
  await until(() => reads.length === 6);
  reads[5].ok();
  await until(() => button() && !fetching());
  button().focus();
  await keyboard.keyboard("{Enter}");
  await until(() => reads.length === 7);
  window.workSystemWorkspaces = { origin: "https://other.example.test" };
  render(session);
  await until(() => reads.length === 8 && !button());
  reads[6].ok();
  reads[7].ok();
  await until(() => button() && !fetching());
  button().focus();
  await keyboard.keyboard("{Enter}");
  await until(() => reads.length === 9 && fetching());
  const other = { ...session, member: { id: randomUUID() } };
  render(other);
  await until(() => reads.length === 10 && !button());
  assert.equal(reads[9].scope.expectedMemberId, other.member.id);
  reads[8].ok();
  reads[9].ok();
  await until(() => button() && !fetching());
  // A failed click-time check also clears a displayed row without a prior event.
  button().focus();
  await keyboard.keyboard("{Enter}");
  await until(() => reads.length === 11 && fetching());
  reads[10].deny();
  await until(() => !button() && !fetching());
  assert.equal(visits.length, 1);
});
