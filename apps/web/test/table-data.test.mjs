import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { tableLocation } from "../src/features/structured-data/location.ts";
import {
  calculatedRowDiffs,
  rowDiffs,
} from "../src/features/structured-data/row-diffs.ts";
import { rowFilters } from "../src/features/structured-data/table-preferences.ts";
import { displayRows } from "../src/features/structured-data/table-references.ts";
import { browserLocation, locationUrl } from "../src/location-url.ts";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "error",
});
test.after(() => vite.close());
const { TableToolbar } = await vite.ssrLoadModule(
  "@work-system/ui/patterns/structured-data/table-toolbar",
);
const { DataDiff } = await vite.ssrLoadModule(
  "@work-system/ui/patterns/structured-data/data-diff",
);

test("a related Table address preserves the Entity identity, ordered key and Issue", (t) => {
  const origin = "https://work.example.test";
  const previous = globalThis.window;
  globalThis.window = { location: new URL(origin) };
  t.after(() => {
    globalThis.window = previous;
  });
  const branch = "FLOW-001";
  const entityLink = {
    entity: "customer",
    entityId: "019d0010-6800-7000-8000-000000000000",
    key: ["7", "A,B%"],
  };
  for (const issue of [undefined, branch]) {
    const location = tableLocation("workspace", "public", "deals", {
      branch: issue,
      entityLink,
    });
    const url = locationUrl(location);
    assert.deepEqual(browserLocation(url), location);
    for (const extra of ["row=7", "entityLink=broken"]) {
      assert.equal(browserLocation(new URL(`${url.href}&${extra}`)), undefined);
    }
  }
  assert.equal(
    browserLocation(
      new URL(
        "/data/workspace/schemas/public/tables/deals?entityLink={}",
        origin,
      ),
    ),
    undefined,
  );
});

test("a changed composite UNIQUE shows its ordered key and values without a primary key icon", () => {
  const text = (value) => ({ type: "text", text: value });
  const columns = [
    { name: "region", type: "text" },
    { name: "account", type: "text" },
  ];
  const [group] = calculatedRowDiffs(
    [
      {
        op: "update",
        schemaName: "public",
        tableName: "customers",
        relationOid: 42,
        rowKey: {
          kind: "unique",
          columns,
          oldValues: [text("West"), text("Original account")],
          newValues: [text("West"), text("Reverted account")],
        },
        before: {
          account: text("Original account"),
          region: text("West"),
          note: text("Untouched"),
        },
        after: { account: text("Reverted account") },
      },
    ],
    "Workspace",
  );
  assert.deepEqual(group.rows[0].identityColumns, ["region", "account"]);
  assert.deepEqual(group.rows[0].previousValues, {
    account: "Original account",
  });
  const html = renderToStaticMarkup(React.createElement(DataDiff, group));
  assert.match(
    html,
    /<th\b[^>]*>.*?region.*?<\/th><th\b[^>]*>.*?account.*?<\/th>/s,
  );
  for (const value of ["West", "Original account", "Reverted account"])
    assert.ok(html.includes(`>${value}<`));
  assert.doesNotMatch(html, /Primary key|Untouched|line-through[^>]*>West/);
});

test("history retains legacy primary keys and the identity of deleted rows beside a modification", () => {
  const text = (value) => ({ type: "text", text: value });
  const target = {
    targetId: "target",
    schemaName: "public",
    tableName: "customers",
  };
  const [group] = rowDiffs(
    [
      {
        ...target,
        id: "legacy",
        op: "update",
        primaryKey: { id: text("Customer 17") },
        newPrimaryKey: { id: text("Customer 18") },
        before: { label: text("Old label") },
        after: { label: text("New label") },
      },
      {
        ...target,
        id: "unique-delete",
        op: "delete",
        rowKey: {
          kind: "unique",
          columns: [{ name: "handle", type: "text" }],
          oldValues: [text("West handle")],
        },
        before: { handle: text("West handle"), note: text("Deleted note") },
      },
    ],
    "Workspace",
  );
  assert.deepEqual(
    group.rows.map(({ identityColumns }) => identityColumns),
    [["id"], ["handle"]],
  );
  const html = renderToStaticMarkup(React.createElement(DataDiff, group));
  assert.equal((html.match(/aria-label="Primary key"/g) ?? []).length, 1);
  for (const value of [
    "Customer 17",
    "Customer 18",
    "West handle",
    "Old label",
    "New label",
  ])
    assert.ok(html.includes(`>${value}<`));
  assert.doesNotMatch(html, /Deleted note/);
});
test("toolbar reports exact, scoped estimate, proved lower bound and no stale count", () => {
  const base = {
    columns: [],
    hiddenColumns: [],
    filters: [],
    selectedCount: 0,
    controls: "hidden",
  };
  for (const [props, text] of [
    [{ rowCount: 1000000 }, "1,000,000 rows"],
    [{ rowCount: 1250000, rowCountEstimated: true }, "~1,250,000 rows"],
    [{ rowCount: 1000000, rowCountLowerBound: true }, "1,000,000+ rows"],
  ]) {
    const html = renderToStaticMarkup(
      React.createElement(TableToolbar, { ...base, ...props }),
    );
    assert.ok(html.includes(text));
  }
  assert.doesNotMatch(
    renderToStaticMarkup(React.createElement(TableToolbar, base)),
    /1,000,000|\d+ rows/,
  );
});
test("filter null tests omit the value while a string comparison preserves the original text", () => {
  const filters = ["is null", "is not null", "=", "contains"].map(
    (operator, i) => ({
      id: String(i),
      column: "body",
      operator,
      value: i === 3 ? "" : "NULL",
    }),
  );
  assert.deepEqual(rowFilters(filters), [
    { column: "body", operator: "is null" },
    { column: "body", operator: "is not null" },
    { column: "body", operator: "=", value: "NULL" },
    { column: "body", operator: "contains", value: "" },
  ]);
});
test("a blank numeric comparison keeps the table usable until the filter is complete", async () => {
  const { TableScreen } = await vite.ssrLoadModule(
    "@work-system/ui/screens/structured-data/table-screen",
  );
  const columns = [
    { name: "person", type: "text", kind: "text" },
    { name: "amount", type: "integer", kind: "number" },
  ];
  const rows = [
    { key: "1", values: { person: "Avery Reed", amount: "25" } },
    { key: "2", values: { person: "Rory Quinn", amount: "70" } },
  ];
  const render = (filters) => {
    const submitted = rowFilters(filters, (column) => column === "amount");
    const visible = rows.filter((row) =>
      submitted.every(({ column, value, operator }) =>
        operator === ">" ? Number(row.values[column]) > Number(value) : false,
      ),
    );
    return renderToStaticMarkup(
      React.createElement(TableScreen, {
        databaseName: "Workspace",
        kind: "table",
        view: "data",
        columns,
        structure: { columns },
        filters,
        hiddenColumns: [],
        selectedRowKeys: [],
        content: { state: "ready", rows: visible, rowCount: visible.length },
      }),
    );
  };
  const amount = {
    id: "amount-filter",
    column: "amount",
    operator: ">",
    value: " ",
  };
  assert.deepEqual(
    rowFilters([amount], (column) => column === "amount"),
    [],
  );
  const drafting = render([amount]);
  assert.match(drafting, /Avery Reed/);
  assert.match(drafting, /2 rows/);
  const empty = render([{ ...amount, value: "100" }]);
  assert.match(empty, /No rows match these filters/);
  assert.match(empty, /Clear filters/);
  assert.match(render([]), /Rory Quinn/);

  const nullTest = { ...amount, operator: "is null" };
  const textMatch = { ...amount, column: "person", operator: "=", value: "" };
  const textSearch = { ...amount, operator: "contains", value: "" };
  assert.deepEqual(
    rowFilters(
      [textMatch, amount, nullTest, textSearch],
      (c) => c === "amount",
    ),
    [
      { column: "person", operator: "=", value: "" },
      { column: "amount", operator: "is null" },
      { column: "amount", operator: "contains", value: "" },
    ],
  );
  assert.deepEqual(rowFilters([amount]), [
    { column: "amount", operator: ">", value: " " },
  ]);
});
test("restricted and deleted representations contain no target labels or original ids", () => {
  const id = "f771bad5-49a1-46a9-8e13-3b5d421f4424",
    cols = new Map([["person", "member"]]);
  const row = {
    values: { person: id, note: "NULL", flag: null },
    rowKey: null,
    thread_count: 0,
    branch_status: null,
  };
  for (const state of ["restricted", "deleted"]) {
    const result = displayRows(
      [{ ...row, references: { person: { state, label: "Private name" } } }],
      cols,
    );
    assert.deepEqual(result[0].values, {
      person: { reference: { kind: "member", label: "", access: state } },
      note: "NULL",
      flag: null,
    });
    assert.equal(row.values.person, id);
  }
  assert.equal(displayRows([row], cols), undefined);
  const visible = { state: "visible", kind: "member", id, label: "Ada" };
  assert.equal(
    displayRows([{ ...row, references: { person: visible } }], cols)[0].values
      .person.reference.label,
    "Ada",
  );
  assert.equal(
    displayRows(
      [
        {
          ...row,
          references: {
            person: { ...visible, id: "d771bad5-49a1-46a9-8e13-3b5d421f4424" },
          },
        },
      ],
      cols,
    ),
    undefined,
  );
});

test("insert fields preserve input text and distinguish SQL NULL from an omitted default", async () => {
  const { insertValues } = await vite.ssrLoadModule(
    "/src/features/structured-data/device-edits.ts",
  );
  assert.deepEqual(
    insertValues(
      [
        { name: "id", defaultValue: "GENERATED BY DEFAULT AS IDENTITY" },
        { name: "note", nullable: true },
        { name: "tag", nullable: true, defaultValue: "'blue'" },
        { name: "label", nullable: true },
      ],
      { id: "", tag: "", label: "NULL" },
    ),
    { note: null, label: "NULL" },
  );
});

test("a browse-only table offers its supplied insertion without enabling edits to existing rows", async () => {
  const { TableScreen } = await vite.ssrLoadModule(
    "@work-system/ui/screens/structured-data/table-screen",
  );
  const props = {
    databaseName: "Workspace",
    view: "data",
    kind: "table",
    browseOnly: true,
    columns: [{ name: "label", type: "text", kind: "text" }],
    structure: { columns: [] },
    filters: [],
    hiddenColumns: [],
    selectedRowKeys: [],
    content: { state: "ready", rowCount: 0, rows: [] },
  };
  const render = (extra) =>
    renderToStaticMarkup(
      React.createElement(TableScreen, { ...props, ...extra }),
    );
  assert.doesNotMatch(render({}), /Insert row/);
  const editable = render({ onInsertRow() {} });
  assert.match(editable, /Insert row/);
  assert.doesNotMatch(editable, /Delete rows|Add column/);
  assert.doesNotMatch(
    render({ onInsertRow() {}, editBlock: "review-required" }),
    /Insert row/,
  );
  const offline = render({ editBlock: "runtime-disconnected" });
  assert.match(
    offline,
    /Editing is unavailable\. Restart Work System to edit\./,
  );
  assert.match(offline, /Read only/);
});

test("Issue row decorations retain the original value including SQL NULL", () => {
  const base = { rowKey: null, values: { label: "Edited" }, thread_count: 0 };
  const rows = displayRows(
    [
      { ...base, branch_status: "modified", original_values: { label: null } },
      { ...base, branch_status: "deleted" },
      { ...base, branch_status: "added" },
      { ...base, branch_status: null },
    ],
    new Map(),
  );
  assert.deepEqual(
    rows.map((row) => row.branchStatus),
    [undefined, "deleted", "added", undefined],
  );
  assert.deepEqual(rows[0].originalValues, { label: null });
  assert.equal(rows[0].values.label, "Edited");
  assert.equal(rows[3].originalValues, undefined);
});

test("SQL results show static headings, inspectable text, and opt-in column resizing", async () => {
  const { SqlResultArea } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/structured-data/sql-result",
  );
  const amount = { name: "Amount", kind: "number", type: "numeric" };
  const render = (rows, options) =>
    renderToStaticMarkup(
      React.createElement(SqlResultArea, {
        branch: { kind: "original" },
        databaseName: "Workspace",
        result: {
          state: "rows",
          columns: [amount],
          rows,
          rowCount: rows.length,
          durationMs: 5,
          truncated: false,
        },
        ...options,
      }),
    );
  const html = render(
    [{ key: "total", values: { Amount: "189.00" }, threadCount: 0 }],
    { edited: true, columnWidths: { Amount: 128 }, onColumnWidthChange() {} },
  );
  assert.match(
    html,
    /<th[^>]*style="width:128px;min-width:128px;max-width:128px"[^>]*><span/,
  );
  assert.match(html, /aria-label="Resize Amount"/);
  assert.match(html, /title="189\.00"/);
  assert.match(html, /Edited since this run/);
  assert.doesNotMatch(html, /Sort by Amount|Copy link to row/);
  const empty = render([]);
  assert.match(empty, /No results/);
  assert.match(empty, /0 rows/);
  assert.doesNotMatch(empty, /Resize Amount/);
});

test("an edited SQL draft labels the previous error without a current line or alert", async () => {
  const { SqlResultArea } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/structured-data/sql-result",
  );
  const render = (edited) =>
    renderToStaticMarkup(
      React.createElement(SqlResultArea, {
        branch: { kind: "original" },
        databaseName: "Workspace",
        result: { state: "error", message: "Unknown column", line: 7 },
        edited,
      }),
    );
  assert.match(render(false), /role="alert".*Unknown column.*Line 7/s);
  const edited = render(true);
  assert.match(edited, /role="status".*Edited since this run.*Unknown column/s);
  assert.doesNotMatch(edited, /Line 7|role="alert"/);
});

test("data diffs keep a visible destructive outline for a deleted value", async () => {
  const { DiffValue } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/structured-data/data-diff",
  );
  const deleted = renderToStaticMarkup(React.createElement(DiffValue));
  assert.match(deleted, /border-destructive\/30/);
  assert.match(deleted, /data-variant="outline"[^>]*>Deleted</);
  const sqlNull = renderToStaticMarkup(
    React.createElement(DiffValue, { value: null }),
  );
  assert.match(sqlNull, /italic[^>]*>NULL</);
});
