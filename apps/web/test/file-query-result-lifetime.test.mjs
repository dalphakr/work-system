import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";
import { createServer } from "vite";

test("a File discards pending query results across loss and restoration of access", async (t) => {
  const dom = new JSDOM("<!doctype html><main></main>", {
    pretendToBeVisual: true,
  });
  const bindings = {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(bindings))
    Object.defineProperty(globalThis, key, { value, configurable: true });
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true },
    appType: "custom",
  });
  const { createRoot } = await import("react-dom/client");
  const main = document.querySelector("main");
  const root = createRoot(main);
  t.after(async () => {
    await React.act(() => root.unmount());
    await vite.close();
    dom.window.close();
    for (const key of Object.keys(bindings)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
  });
  const { FileDocumentQuery, FileQueryResults } = await vite.ssrLoadModule(
    "../../plugins/markdown/document-query.tsx",
  );
  const { HostError } = await vite.ssrLoadModule(
    "../../plugins/markdown/bridge.ts",
  );
  // Resolve promises ourselves, including ones whose callers have unmounted.
  const pending = [];
  const host = {
    request: (_method, cmd, signal) => {
      assert.equal(cmd.name, "docQuery.run");
      const deferred = Promise.withResolvers();
      pending.push({ ...deferred, signal });
      return deferred.promise;
    },
  };
  const source = { revision: { etag: "a".repeat(64), revision: 1 } };
  const sync = { queryInput: () => source, waitForQueryEdit: async () => {} };
  const block = { name: "total", sourceSql: "select 1" };
  const reply = (value) => ({
    sql: block.sourceSql,
    databaseName: value,
    branch: "original",
    columns: [{ name: "name", type: "text", displayType: "text" }],
    rows: [[value]],
    truncated: false,
    resultAt: new Date().toISOString(),
  });
  // Viewer creates a new result store and React key on each access change.
  async function render(epoch, runs, results = new FileQueryResults()) {
    await React.act(async () =>
      root.render(
        React.createElement(FileDocumentQuery, {
          key: epoch,
          host,
          sync,
          source,
          block,
          variables: {},
          results,
          resultKey: "total",
          runs,
        }),
      ),
    );
    return results;
  }
  const first = await render(0, 0);
  await React.act(async () => pending[0].resolve(reply("First result")));
  assert.match(main.textContent, /First result/);
  assert.equal(first.read("total").result.state, "ready");
  await render(0, 1, first);
  assert.equal(pending.length, 2);
  const denied = await render(1, 1);
  assert.ok(pending[1].signal.aborted);
  assert.equal(first.read("total"), undefined);
  await React.act(async () =>
    pending[2].reject(
      new HostError({ code: "forbidden", message: "No access" }),
    ),
  );
  assert.equal(denied.read("total").result.state, "no-access");
  await React.act(async () => pending[1].resolve(reply("Obsolete result")));
  assert.doesNotMatch(main.textContent, /First result|Obsolete result|1 row/);
  assert.match(main.textContent, /don't have access/);
  assert.equal(denied.read("total").result.state, "no-access");
  const reopened = await render(2, 1);
  await React.act(async () => pending[3].resolve(reply("Current result")));
  assert.match(main.textContent, /Current result/);
  assert.deepEqual(
    reopened.read("total").result.rows.map((row) => row.values.name),
    ["Current result"],
  );
  assert.equal(denied.read("total"), undefined);
  assert.equal(pending.length, 4);
});
