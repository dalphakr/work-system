import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { parse } from "yaml";

test("Metric View errors follow YAML into the form and the corrected YAML records on its Issue", async (t) => {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLInputElement",
    "Element",
    "Node",
    "ShadowRoot",
    "getComputedStyle",
    "customElements",
    "localStorage",
    "CustomEvent",
    "Event",
    "MutationObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ])
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  });
  const { act, createElement: h } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    appType: "custom",
    logLevel: "error",
  });
  const main = document.querySelector("main");
  const root = createRoot(main);
  const client = new QueryClient();
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const { MetricEditor } = await vite.ssrLoadModule(
    "/src/features/structured-data/metric-view-editor.tsx",
  );
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  const rdb = "ca0fdf65-80a3-4abc-bfa5-2bab1ab76923";
  const branch = "636af3c4-1a29-49f1-8453-d085a1e352a9";
  const member = "d4b90d0b-f5f1-479b-ae52-f07c46ab8a81";
  const invalid = `base: public.deals
date: ordered_at
default_date_grain: month
metrics:
  revenue:
    sql: sum(amount)
    label: Monthly revenue
    filter: invalid_filter
`;
  const dateError = "Choose a supported grain for this source.";
  const filterError = "The filter column does not exist.";
  const requests = [];
  const saves = [];
  const writes = [];
  let created = 0;
  const hash = "a".repeat(64);
  const scope = {
    rdb,
    branch,
    expectedMemberId: member,
    expectedWorkspaceId: rdb,
  };
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:9999",
      token: "fixture",
    }),
  };
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url.origin, "http://127.0.0.1:9999");
    const input = JSON.parse(request.body);
    if (url.pathname.endsWith("/local.data.getChanges")) {
      assert.deepEqual(input, scope);
      return Response.json({ changes: [], hash });
    }
    assert.equal(url.pathname, "/api/commands/local.data.record");
    writes.push(input);
    return Response.json({ changeCount: 1 });
  });
  const p = {
    session: { workspace: { id: rdb }, member: { id: member } },
    command: async ({ name }, input) => {
      if (name === "schema.list") return { schemas: [] };
      if (name === "metricView.save") {
        saves.push(input);
        return {
          changes: [
            {
              op: "metric_view",
              targetKind: "metric_view",
              rdbId: rdb,
              branch,
              name: input.name,
              before: null,
              after: { yaml: input.yaml },
            },
          ],
        };
      }
      assert.equal(name, "metricView.preview");
      requests.push(input);
      if (input.yaml.includes("invalid_filter"))
        throw new CommandError("invalid_input", "Invalid Metric View.", 400, {
          validationErrors: [
            `default_date_grain: ${dateError}`,
            `metrics.revenue.filter: ${filterError}`,
          ],
        });
      return { columns: [], rows: [] };
    },
  };
  const byText = (role, label) =>
    [...main.querySelectorAll(role)].find(
      (element) => element.textContent.trim() === label,
    );
  const labeledControl = (name) => {
    const label = byText("label", name);
    assert.ok(label?.control, `Missing control for ${name}`);
    return label.control;
  };
  const click = async (role, label) => {
    const element = byText(role, label);
    assert.ok(element, label);
    await act(async () => element.click());
  };
  const change = async (element, value) => {
    assert.ok(element);
    const setter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      "value",
    ).set;
    await act(async () => {
      setter.call(element, value);
      element.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  };
  async function waitFor(condition) {
    for (let i = 0; i < 50; i++) {
      if (condition()) return;
      await act(async () => delay(20));
    }
    assert.fail(main.textContent);
  }
  await act(async () =>
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(MetricEditor, {
          p,
          db: { id: rdb, display_name: "Workspace" },
          branch,
          changes: [],
          initialYaml: "base: ''\nmetrics: {}\n",
          onCreated: () => {
            created++;
          },
        }),
      ),
    ),
  );
  await change(labeledControl("Metric View name"), "sales");
  assert.ok(main.textContent.includes("WorkspaceMetricssales"));
  assert.equal(labeledControl("Date column").getAttribute("role"), "combobox");
  assert.equal(
    labeledControl("Default date grain").getAttribute("role"),
    "combobox",
  );
  await click("button", "Add dimension");
  await change(main.querySelector('[aria-label="Dimension name"]'), "category");
  await change(main.querySelector('[aria-label="Dimension SQL"]'), "category");
  await click("button", "Add metric");
  const metricName = labeledControl("Name");
  await change(metricName, "revenue");
  assert.equal(labeledControl("Name"), metricName);
  await change(labeledControl("Label"), "Monthly revenue");
  await change(labeledControl("SQL"), "sum(amount)");
  for (const label of [
    "Name",
    "Label",
    "SQL",
    "Format",
    "Filter",
    "Description",
  ])
    assert.ok(labeledControl(label) instanceof HTMLInputElement);
  await click('[role="tab"]', "YAML");
  const formYaml = parse(main.querySelector("textarea").value);
  assert.deepEqual(formYaml.dimensions, { category: "category" });
  assert.deepEqual(formYaml.metrics, {
    revenue: { sql: "sum(amount)", label: "Monthly revenue" },
  });
  await change(main.querySelector("textarea"), invalid);
  await waitFor(
    () =>
      main.textContent.includes(dateError) &&
      main.textContent.includes(filterError),
  );
  assert.ok(main.querySelector('[data-slot="sql-error-line"]'));
  assert.ok(byText("button", "Save").disabled);
  await click('[role="tab"]', "Editor");
  assert.equal(
    labeledControl("Default date grain")
      .closest('[data-slot="field"]')
      .querySelector('[data-slot="field-error"]').textContent,
    dateError,
  );
  assert.equal(
    labeledControl("Filter")
      .closest('[data-slot="field"]')
      .querySelector('[data-slot="field-error"]').textContent,
    filterError,
  );
  assert.equal(labeledControl("Label").value, "Monthly revenue");
  await change(labeledControl("Filter"), "amount > 0");
  await waitFor(() => !byText("button", "Save").disabled);
  assert.deepEqual(
    requests.map(({ name, branch, date_grain }) => [name, branch, date_grain]),
    [
      ["sales", branch, "month"],
      ["sales", branch, "month"],
    ],
  );
  assert.ok(!main.textContent.includes(filterError));
  await click("button", "Save");
  await waitFor(() => created === 1);
  assert.deepEqual(saves, [
    {
      rdb,
      branch,
      name: "sales",
      yaml: invalid.replace("invalid_filter", "amount > 0"),
      includeTargetId: true,
      local_changes: [],
    },
  ]);
  assert.equal(writes.length, 1);
  const { requestId, changes, ...recordedScope } = writes[0];
  assert.match(requestId, /^[a-f\d-]{14}7[a-f\d-]{21}$/i);
  assert.deepEqual(recordedScope, { ...scope, baseHash: hash });
  assert.deepEqual(changes[0].after, { yaml: saves[0].yaml });
});
