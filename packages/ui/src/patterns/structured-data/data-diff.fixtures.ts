import {
  customersColumns,
  customersRows,
  ordersColumns,
} from "./structured-data.fixtures";
import type {
  DataChangeTarget,
  DataColumn,
  DataDiffRow,
  DataStructureDiff,
  DataValue,
} from "./structured-data-types";

function customerValues(key: string): Record<string, DataValue> {
  return customersRows.find((row) => row.key === key)?.values ?? {};
}

/** public.customers in Workspace: three modified rows, one deleted, one added, one conflict. */
export const customersTarget: DataChangeTarget = {
  id: "workspace.public.customers",
  kind: "table",
  name: "customers",
  databaseName: "Workspace",
  schemaName: "public",
  counts: { added: 1, modified: 3, deleted: 1 },
  conflict: true,
};

/** sales.orders in Warehouse: a new column and two added rows. */
export const ordersTarget: DataChangeTarget = {
  id: "warehouse.sales.orders",
  kind: "table",
  name: "orders",
  databaseName: "Warehouse",
  schemaName: "sales",
  counts: { added: 2, modified: 0, deleted: 0 },
  schemaChanged: true,
};

export const customerEntityTarget: DataChangeTarget = {
  id: "workspace.entity.customer",
  kind: "entity",
  name: "Customer",
  databaseName: "Workspace",
  counts: { added: 0, modified: 0, deleted: 0 },
};

export const revenueMetricTarget: DataChangeTarget = {
  id: "warehouse.metric.revenue",
  kind: "metric-view",
  name: "revenue",
  databaseName: "Warehouse",
  counts: { added: 0, modified: 0, deleted: 0 },
};

export const customersDiffColumns: DataColumn[] = customersColumns;

export const customersDiffRows: DataDiffRow[] = [
  {
    key: "2",
    change: "modified",
    values: { ...customerValues("2"), status: "active" },
    previousValues: { status: "lead" },
  },
  {
    key: "3",
    change: "modified",
    values: { ...customerValues("3"), notes: "Wants quarterly billing" },
    previousValues: { notes: null },
    conflict: {
      kind: "modified",
      originalValues: { notes: "Asked for annual billing" },
    },
  },
  {
    key: "4",
    change: "deleted",
    values: customerValues("4"),
  },
  {
    key: "6",
    change: "modified",
    values: { ...customerValues("6"), segment: "enterprise" },
    previousValues: { segment: "mid-market" },
    recordedBy: "Claude Code",
  },
  {
    key: "13",
    change: "added",
    values: {
      id: 13,
      name: "Oscorp",
      status: "lead",
      segment: "enterprise",
      owner_id: null,
      thread_id: null,
      notes: null,
      created_at: "2026-11-19 10:02:00+09",
    },
    recordedBy: "Claude Code",
  },
];

/** sales.orders after the change: ship_by removed, amount widened, channel added. */
export const ordersDiffColumns: DataColumn[] = [
  ...ordersColumns
    .filter((column) => column.name !== "ship_by")
    .map((column) =>
      column.name === "amount" ? { ...column, type: "numeric(14,2)" } : column,
    ),
  { name: "channel", type: "text", kind: "text", defaultValue: "'web'" },
];

export const ordersStructureDiff: DataStructureDiff = {
  columns: [
    { name: "id", change: "unchanged", before: "bigint", after: "bigint" },
    {
      name: "amount",
      change: "modified",
      before: "numeric(12,2) NOT NULL",
      after: "numeric(14,2) NOT NULL",
    },
    {
      name: "ordered_at",
      change: "unchanged",
      before: "timestamptz",
      after: "timestamptz",
    },
    { name: "paid", change: "unchanged", before: "boolean", after: "boolean" },
    { name: "ship_by", change: "removed", before: "date" },
    { name: "details", change: "unchanged", before: "jsonb", after: "jsonb" },
    {
      name: "channel",
      change: "added",
      after: "text NOT NULL DEFAULT 'web'",
    },
  ],
  sql: [
    "ALTER TABLE sales.orders DROP COLUMN ship_by;",
    "ALTER TABLE sales.orders ALTER COLUMN amount TYPE numeric(14,2);",
    "ALTER TABLE sales.orders ADD COLUMN channel text NOT NULL DEFAULT 'web';",
  ].join("\n"),
};

export const ordersDiffRows: DataDiffRow[] = [
  {
    key: "18406",
    change: "added",
    values: {
      id: 18406,
      amount: "218.40",
      ordered_at: "2026-11-19 09:20:05+09",
      paid: true,
      details: '{"items": 3}',
      channel: "web",
    },
  },
  {
    key: "18407",
    change: "added",
    values: {
      id: 18407,
      amount: "75.00",
      ordered_at: "2026-11-19 10:41:33+09",
      paid: false,
      details: null,
      channel: "partner",
    },
  },
];

/** The Customer Entity's YAML before and after (08 EN-10). */
export const customerEntityDefinition = {
  oldFile: {
    name: "customer.yaml",
    contents: [
      "name: Customer",
      "table: public.customers",
      "key: id",
      "label: name",
      "fields:",
      "  - status",
      "  - owner_id",
      "",
    ].join("\n"),
  },
  newFile: {
    name: "customer.yaml",
    contents: [
      "name: Customer",
      "table: public.customers",
      "key: id",
      "label: name",
      "fields:",
      "  - status",
      "  - segment",
      "  - owner_id",
      "",
    ].join("\n"),
  },
};
