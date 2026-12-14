import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as tick } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("a posted query sends only its referenced frame inputs and ignores unrelated changes", async (t) => {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "http://localhost",
  });
  for (const key of [
    "window",
    "document",
    "HTMLElement",
    "Element",
    "Node",
    "ShadowRoot",
    "getComputedStyle",
    "customElements",
    "localStorage",
    "AbortController",
    "CustomEvent",
    "MutationObserver",
  ])
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: "custom",
    logLevel: "error",
  });
  const root = createRoot(document.querySelector("main"));
  t.after(async () => {
    await act(() => root.unmount());
    await vite.close();
    dom.window.close();
  });
  const { ConversationMarkdown } = await vite.ssrLoadModule(
    "/src/features/conversations/file-mentions.tsx",
  );
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  const conflict = new CommandError(
    "conflict",
    "The branch row has changed.",
    409,
  );
  let optionFailure;
  let externalRead;
  const rdbId = "4d2c76b3-019e-4259-8ad6-d29588bccf77";
  let rdbs = [{ id: rdbId, name: "warehouse" }];
  const client = new QueryClient();
  const requests = [];
  const post = {
    session: { workspace: { id: "workspace" }, member: { id: "reader" } },
    documentQueryPostId: "post",
    source: [
      '{% dropdown id="label" data="labels" value_column="name" /%}',
      "",
      "```sql selected",
      "select {{ label }} as name",
      "```",
      "",
      "```sql dependent",
      "select name from {{ selected }} as items",
      "```",
    ].join("\n"),
    command: async (definition, input) => {
      if (definition.name === "rdb.list") {
        assert.equal(input.includeExternal, true);
        return { rdbs };
      }
      if (definition.name === "thread.get")
        return {
          thread: { id: input.threadId, body: post.source, deletedAt: null },
        };
      if (definition.name === "docQuery.listDropdownOptions") {
        if (optionFailure) throw optionFailure;
        return { options: [], truncated: false };
      }
      assert.equal(definition.name, "docQuery.run");
      requests.push(input);
      if (input.rdb === "warehouse" && externalRead) return externalRead();
      if (
        input.variables?.label === "conflicting" &&
        input.block === "selected"
      )
        throw conflict;
      return {
        branch: "original",
        columns: [],
        rows: [],
        truncated: false,
        resultAt: new Date().toISOString(),
      };
    },
  };
  const render = (variables, context = {}) =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(ConversationMarkdown, {
            ...post,
            ...context,
            documentQueryVariables: variables,
          }),
        ),
      ),
    );
  await render({ label: "A's", unrelated: "first" });
  assert.equal(requests.length, 2);
  const dependent = requests.find((request) => request.block === "dependent");
  assert.equal(
    dependent.sql,
    "select name from (select 'A''s' as name\n) as items",
  );
  assert.deepEqual(dependent.variables, { label: "A's" });
  assert.deepEqual(dependent.source, { kind: "thread", threadId: "post" });
  await render({ label: "A's", unrelated: "second" });
  assert.equal(requests.length, 2);
  await render({ label: null });
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[3].variables, { label: null });

  const main = document.querySelector("main");
  await render({ label: "conflicting" });
  assert.match(main.textContent, /The branch row has changed/);
  await render({ label: "current" });
  assert.doesNotMatch(main.textContent, /The branch row has changed/);

  optionFailure = conflict;
  await render({}, { documentQueryPostId: "another-post" });
  assert.match(
    main.querySelector('[role="alert"]').textContent,
    /The branch row has changed/,
  );
  assert.equal(main.querySelectorAll('[role="combobox"]').length, 0);
  optionFailure = new CommandError("not_found", "Protected option", 404);
  await render(
    {},
    {
      documentQueryPostId: "another-post",
      session: {
        workspace: post.session.workspace,
        member: { id: "other-reader" },
      },
    },
  );
  assert.doesNotMatch(
    main.textContent,
    /The branch row has changed|Protected option/,
  );
  assert.equal(main.querySelectorAll('[role="combobox"]').length, 0);
  optionFailure = undefined;
  await render({}, { documentQueryPostId: "third-post" });
  assert.equal(main.querySelectorAll('[role="combobox"]').length, 1);

  const { workspaceEventStream } = await vite.ssrLoadModule(
    "/src/workspace-events.ts",
  );
  const stream = (memberId) =>
    workspaceEventStream(
      { workspaceId: "workspace", memberId },
      window,
      new AbortController().signal,
    );
  const owner = stream("reader");
  const other = stream("different-member");
  await render(
    {},
    {
      documentQueryPostId: "warehouse-post",
      source: [
        "```sql orders connection=warehouse",
        "select 1",
        "```",
        "",
        "```sql internal",
        "select 2",
        "```",
      ].join("\n"),
    },
  );
  await act(async () => tick(0));
  requests.length = 0;
  const emit = (target, sequence, id, status) =>
    target.receive(
      JSON.stringify({
        sequence,
        type: "rdb.updated",
        payload: { rdbId: id, status },
      }),
    );
  await act(async () => {
    emit(other, 1, rdbId, "unavailable");
    emit(owner, 1, "0cd6e1b9-84da-4ab8-a867-62be8a3c2096", "available");
  });
  assert.equal(requests.length, 0);
  await act(async () => emit(owner, 2, rdbId, "available"));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].rdb, "warehouse");
  assert.equal(requests[0].fresh, true);
  assert.deepEqual(requests[0].source, {
    kind: "thread",
    threadId: "warehouse-post",
  });

  const late = Promise.withResolvers();
  externalRead = () => late.promise;
  await act(async () => emit(owner, 3, rdbId, "available"));
  externalRead = () => {
    throw new CommandError(
      "rdb_disconnected",
      "This database is disconnected.",
      404,
    );
  };
  await act(async () => {
    requests.length = 0;
    emit(owner, 4, rdbId, "archived");
    window.dispatchEvent(
      new window.Event("work-system:history-access-changed"),
    );
  });
  const archivedRequest = requests.find((r) => r.rdb === "warehouse");
  assert.ok(archivedRequest);
  assert.equal(archivedRequest.fresh, true);
  assert.match(
    main.querySelector('[role="alert"]').textContent,
    /This database is disconnected/,
  );
  await act(async () => {
    late.resolve({
      branch: "original",
      columns: [],
      rows: [],
      truncated: false,
    });
  });
  assert.match(
    main.querySelector('[role="alert"]').textContent,
    /This database is disconnected/,
  );
  rdbs = [];
  await act(async () =>
    client.resetQueries({
      queryKey: ["rdb", "workspace", "reader", "posted-query-databases"],
    }),
  );
  await act(async () => tick(0));
  rdbs = [{ id: rdbId, name: "warehouse" }];
  externalRead = undefined;
  await act(async () => emit(owner, 5, rdbId, "available"));
  await act(async () => tick(0));
  assert.doesNotMatch(main.textContent, /This database is disconnected/);
});
