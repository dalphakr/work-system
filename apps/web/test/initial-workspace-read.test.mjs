import assert from "node:assert/strict";
import test from "node:test";
import { tableLocation } from "../src/features/structured-data/location.ts";
import {
  observeInitialReads,
  serverReadLocation,
  unchangedInitialRead,
} from "../src/initial-workspace-read.ts";

test("an unchanged first subscription only covers server-backed thread and original table reads", () => {
  const table = (database, target) =>
    tableLocation(database, "public", "notes", target);
  assert.equal(serverReadLocation({ kind: "thread", id: "root" }), true);
  assert.equal(serverReadLocation(table("workspace")), true);
  for (const target of [
    table("external"),
    table("workspace", { row: ["1"] }),
    table("workspace", { branch: "issue" }),
    { kind: "file", id: "draft" },
    { kind: "plugin", id: "plugin" },
    {
      kind: "thread",
      id: "root",
      selectedFileMention: { threadId: "t", ordinal: 0 },
    },
  ])
    assert.equal(serverReadLocation(target), false);
});

test("only a completed read since observation proves the current screen; manual and invalidated data do not", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  const client = new QueryClient();
  const opts = { queryKey: ["thread", "current"], queryFn: async () => "post" };
  await client.fetchQuery(opts);
  const query = client.getQueryCache().find({ queryKey: opts.queryKey });
  const { reads, stopObserving } = observeInitialReads(client);
  try {
    assert.equal(reads.has(query), false);
    await client.fetchQuery(opts);
    assert.equal(reads.has(query), true);
    client.setQueryData(opts.queryKey, "edited");
    assert.equal(reads.has(query), false);
    await client.fetchQuery(opts);
    await client.invalidateQueries({ queryKey: opts.queryKey });
    assert.equal(reads.has(query), false);
  } finally {
    stopObserving();
    client.clear();
  }
});

test("a changed workspace, a missing sample, and every subsequent connection keep full revalidation", () => {
  assert.equal(
    unchangedInitialRead(true, "first", { initialReadStamp: "first" }),
    true,
  );
  assert.equal(
    unchangedInitialRead(true, "first", { initialReadStamp: "changed" }),
    false,
  );
  assert.equal(unchangedInitialRead(true, "first", {}), false);
  assert.equal(unchangedInitialRead(true, undefined, {}), false);
  assert.equal(
    unchangedInitialRead(false, "first", { initialReadStamp: "first" }),
    false,
  );
});

test("a mounted thread keeps its original access check across a confirmed unchanged opening, and masks the body on revocation", async (t) => {
  const [{ JSDOM }, { createServer }, { fileURLToPath }, { setTimeout: wait }] =
    await Promise.all([
      import("jsdom"),
      import("vite"),
      import("node:url"),
      import("node:timers/promises"),
    ]);
  const dom = new JSDOM('<main id="app"></main>', { url: "http://localhost" });
  for (const key of [
    "window",
    "document",
    "location",
    "Element",
    "HTMLElement",
    "Node",
    "Event",
    "CustomEvent",
    "localStorage",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    plugins: [
      {
        name: "empty-browser-drafts",
        enforce: "pre",
        transform(code, id) {
          if (id.endsWith("/conversations/local-posts.ts"))
            return code.replace(
              "export async function localPosts(session: Session) {",
              "export async function localPosts(session: Session) { return [];",
            );
        },
      },
    ],
    logLevel: "error",
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  const { useHistoryPermissions } = await vite.ssrLoadModule(
    "/src/use-history-permissions.ts",
  );
  const { UnchangedInitialReadEvent } = await vite.ssrLoadModule(
    "/src/initial-workspace-read.ts",
  );
  const { beginHistoryCheck, historyAccessChanged, historyAccessOf } =
    await vite.ssrLoadModule("/src/history-access.ts");
  const { fresh } = await vite.ssrLoadModule("/src/layout.ts");
  const target = { kind: "thread", id: "28147280-aee4-479d-bd00-d31baee97fe0" };
  const session = { member: { id: "member" }, workspace: { id: "workspace" } };
  const first = Promise.withResolvers(),
    revoked = Promise.withResolvers();
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "/api/commands/navigation.checkLocations");
    const allowed = await (++reads === 1 ? first : revoked).promise;
    return Response.json({ readable: [allowed] });
  });
  function Frame() {
    const [state, setState] = React.useState(() => {
      const state = fresh(target);
      beginHistoryCheck(state);
      return state;
    });
    const edit = React.useCallback(
      (change) =>
        setState((prev) => {
          const next = structuredClone(prev);
          change(next);
          return next;
        }),
      [],
    );
    useHistoryPermissions(state, edit, session);
    return React.createElement(
      "div",
      null,
      historyAccessOf(state.historyAccess, target) ?? "body",
    );
  }
  const client = new QueryClient(),
    root = createRoot(document.querySelector("main"));
  t.after(async () => {
    root.unmount();
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const until = async (check) => {
    for (let n = 0; n < 100 && !check(); n++) await wait(10);
    assert.ok(check());
  };
  root.render(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(Frame),
    ),
  );
  await until(() => reads === 1);
  window.dispatchEvent(new UnchangedInitialReadEvent(historyAccessChanged));
  assert.equal(document.querySelector("main").textContent, "checking");
  first.resolve(true);
  await until(() => document.querySelector("main").textContent === "body");
  window.dispatchEvent(
    new UnchangedInitialReadEvent("work-system:reconnected"),
  );
  await wait(20);
  assert.equal(reads, 1);
  window.dispatchEvent(new Event(historyAccessChanged));
  await until(
    () =>
      reads === 2 && document.querySelector("main").textContent === "checking",
  );
  revoked.resolve(false);
  await until(() => document.querySelector("main").textContent === "denied");
});
