import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("a late posted Metric never returns after its post changes or the reader loses access", async (t) => {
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
    "Event",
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
  const main = document.querySelector("main");
  const root = createRoot(main);
  const client = new QueryClient();
  const oldRead = Promise.withResolvers();
  const revokedRead = Promise.withResolvers();
  t.after(async () => {
    await act(async () => {
      root.unmount();
      oldRead.resolve();
      revokedRead.resolve();
    });
    client.clear();
    await vite.close();
    dom.window.close();
  });

  const { ConversationMarkdown } = await vite.ssrLoadModule(
    "/src/features/conversations/file-mentions.tsx",
  );
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  const { historyAccessChanged } = await vite.ssrLoadModule(
    "/src/history-access.ts",
  );
  const { workspaceEventStream } = await vite.ssrLoadModule(
    "/src/workspace-events.ts",
  );
  const { applyStructureEvent } = await vite.ssrLoadModule(
    "/src/features/structured-data/structure-events.ts",
  );
  const workspace = { id: "workspace" };
  const author = { id: "author" };
  const reader = { id: "reader" };
  const threadId = "post";
  const rdbId = "a7b1feca-706b-40e1-91a1-5b796b217271";
  const original = '{% big_value metric="revenue" /%}';
  const edited = '{% big_value metric="revenue" title="Revised total" /%}';
  let body = original;
  let readerAllowed = true;
  let holdNext;
  const requests = [];
  const result = (value) => ({
    label: "Authorized revenue",
    value,
    branch: "original",
    rdbId,
    resultAt: "2026-12-04T00:00:00.000Z",
  });
  const command =
    (member) =>
    async ({ name }, input, signal) => {
      if (name === "thread.get") {
        assert.deepEqual(input, { threadId });
        return { thread: { id: threadId, body, deletedAt: null } };
      }
      assert.equal(name, "docQuery.runMetric");
      const { query_id, ...request } = input;
      assert.match(
        query_id,
        /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
      );
      assert.deepEqual(request, {
        source: { kind: "thread", threadId },
        metric: "revenue",
      });
      requests.push({ member, signal });
      if (member === reader && holdNext) {
        const pending = holdNext;
        holdNext = undefined;
        return pending.promise;
      }
      if (member === reader && !readerAllowed)
        throw new CommandError("not_found", "Hidden database", 404);
      return result(body === original ? "9" : "12");
    };
  const render = (member, source) =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(ConversationMarkdown, {
            session: { workspace, member },
            documentQueryPostId: threadId,
            source,
            command: command(member),
          }),
        ),
      ),
    );
  const stream = (member) =>
    workspaceEventStream(
      { workspaceId: workspace.id, memberId: member.id },
      window,
      new AbortController().signal,
    );
  const readerEvents = stream(reader);
  const authorEvents = stream(author);
  const update = (target, sequence, id = threadId) =>
    target.receive(
      JSON.stringify({
        sequence,
        type: "thread.updated",
        payload: { threadId: id },
      }),
    );
  const checkAccess = () =>
    window.dispatchEvent(new Event(historyAccessChanged));
  const revoke = () =>
    applyStructureEvent(
      { type: "rdb.accessRevoked", payload: { rdbId } },
      client,
      workspace.id,
      reader.id,
      window,
    );
  const count = () => requests.length;

  await render(reader, original);
  assert.match(main.textContent, /Authorized revenue9/);
  holdNext = oldRead;
  await act(async () => checkAccess());
  assert.equal(count(), 2);
  const oldSignal = requests.at(-1).signal;
  body = edited;
  await act(async () => {
    update(authorEvents, 1);
    update(readerEvents, 1, "different-post");
  });
  assert.equal(oldSignal.aborted, false);
  await act(async () => update(readerEvents, 2));
  assert.equal(oldSignal.aborted, true);
  assert.equal(count(), 2);
  await act(async () => checkAccess());
  assert.equal(
    count(),
    2,
    "an access event must not revive the old post while reloading",
  );
  await act(async () => oldRead.resolve(result("91")));
  assert.doesNotMatch(main.textContent, /Authorized revenue|91|12/);

  await render(reader, edited);
  assert.match(main.textContent, /Revised total12/);
  holdNext = revokedRead;
  await act(async () => checkAccess());
  const revokedSignal = requests.at(-1).signal;
  readerAllowed = false;
  await act(async () => revoke());
  assert.equal(revokedSignal.aborted, true);
  const accessError = "Database not found or you don't have access.";
  assert.equal(main.querySelector('[role="alert"]').textContent, accessError);
  await act(async () => revokedRead.resolve(result("92")));
  assert.equal(main.querySelector('[role="alert"]').textContent, accessError);
  assert.doesNotMatch(main.textContent, /Hidden database|Revised total|92|12/);

  await render(author, edited);
  assert.match(main.textContent, /Revised total12/);
  assert.equal(main.querySelector('[role="alert"]'), null);
});
