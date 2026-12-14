import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("Schema and Table menus copy shareable addresses for a read-only reader", async (t) => {
  const origin = "https://work.example.test";
  const dom = new JSDOM('<!doctype html><main id="app"></main>', {
    url: origin,
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "navigator",
    "location",
    "localStorage",
    "Element",
    "HTMLElement",
    "Node",
    "MutationObserver",
    "PointerEvent",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  const webSocketDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "WebSocket",
  );
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: class {
      close() {}
    },
  });
  t.after(() =>
    Object.defineProperty(globalThis, "WebSocket", webSocketDescriptor),
  );
  const written = [];
  const { createElement: h } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { userEvent } = await import("@testing-library/user-event");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  const host = document.getElementById("app");
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  t.after(async () => {
    root.unmount();
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const { SchemaDetails } = await vite.ssrLoadModule(
    "/src/features/structured-data/schema.tsx",
  );
  const { TableDetails } = await vite.ssrLoadModule(
    "/src/features/structured-data/table.tsx",
  );
  const { schemaLocation, tableLocation } = await vite.ssrLoadModule(
    "/src/features/structured-data/location.ts",
  );
  const { TooltipProvider } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const database = {
    id: "019d0010-6800-7000-8000-000000000000",
    name: "workspace",
    display_name: "Workspace",
    status: "available",
    visibility: "public",
    kind: "builtin",
    my_role: null,
    can_write: true,
    require_review: true,
    sql_setup_required: false,
  };
  const schema = "sales analytics";
  const table = "Quarter #1";
  const commands = {
    "rdb.list": { rdbs: [database] },
    "rdb.get": database,
    "schema.list": { schemas: [{ name: schema, table_count: 1 }] },
    "table.list": {
      tables: [
        { name: table, kind: "table", estimated_rows: null, thread_count: 0 },
      ],
    },
    "table.describe": {
      schema,
      name: table,
      kind: "table",
      columns: [
        {
          name: "id",
          type: "text",
          primary_key: true,
          unique: true,
          nullable: false,
        },
      ],
      indexes: [],
      constraints: [],
      linked_entities: [],
      view_definition: null,
    },
    "dataChannel.get": {
      channelId: null,
      canPost: false,
      threadCount: 0,
      parents: [],
    },
    "table.rows": {
      rows: [],
      row_count: 0,
      count_kind: "exact",
      next_cursor: null,
    },
  };
  const user = userEvent.setup({ writeToClipboard: false });
  const clipboard = navigator.clipboard;
  t.mock.method(clipboard, "writeText", async (text) => written.push(text));

  async function copyFrom(Screen, location) {
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(
          TooltipProvider,
          { key: location.kind },
          h(
            "div",
            { "data-location-kind": location.kind },
            h(Screen, {
              location,
              session: {
                workspace: { id: database.id },
                member: { id: "reader" },
              },
              command: async ({ name }) => {
                assert.ok(Object.hasOwn(commands, name), name);
                return commands[name];
              },
              navigate: () => assert.fail("Copying should not navigate"),
              setTitle: () => {},
            }),
          ),
        ),
      ),
    );
    const more = () =>
      host.querySelector(
        `[data-location-kind="${location.kind}"] button[aria-label="More"]`,
      );
    const deadline = Date.now() + 1500;
    while (!more() && Date.now() < deadline) await delay(10);
    assert.ok(more(), "The current screen exposes the More menu");
    more().focus();
    await user.keyboard("{Enter}");
    const copy = () =>
      [...document.querySelectorAll('[role="menuitem"]')].find(
        (item) => item.textContent.trim() === "Copy link",
      );
    const menuDeadline = Date.now() + 1500;
    while (!copy() && Date.now() < menuDeadline) await delay(10);
    assert.ok(copy(), "The More menu exposes Copy link");
    await user.click(copy());
  }

  await copyFrom(SchemaDetails, schemaLocation(database.name, schema));
  await copyFrom(TableDetails, tableLocation(database.name, schema, table));
  assert.deepEqual(written, [
    `${origin}/data/workspace/schemas/sales%20analytics`,
    `${origin}/data/workspace/schemas/sales%20analytics/tables/Quarter%20%231`,
  ]);
});
