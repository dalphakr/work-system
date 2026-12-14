import type { Meta, StoryObj } from "@storybook/react-vite";
import { RowThreadLabel } from "@work-system/ui/patterns/structured-data/data-channel";
import {
  customersRows,
  warehouseDatabase,
} from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import type {
  DataColumn,
  DataRow,
  StructuredDataClient,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import { anna } from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { channelTab } from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import { BoxIcon, ChartLineIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  EntitiesScreen,
  type EntityDefinition,
  EntityDefinitionScreen,
  type EntityDetailContent,
  EntityDetailScreen,
  type EntitySummary,
} from "./entity-screens";
import {
  MetricPreview,
  MetricsScreen,
  type MetricViewDraft,
  MetricViewEditor,
  MetricViewScreen,
  type MetricViewSummary,
  type MetricViewTab,
} from "./metric-screens";
import { StructuredDataWindow, workspaceTab } from "./structured-data.fixtures";

// 08 Structured Data의 Entity와 Metric 화면.

const meta = {
  title: "Screens/Structured Data/Entities and metrics",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const entitiesTab: ShellTab = {
  id: "data-workspace-entities",
  title: "Entities",
  icon: <BoxIcon />,
};

const customerTab: ShellTab = {
  id: "data-workspace-entity-customer",
  title: "Customer",
  icon: <BoxIcon />,
};

const metricsTab: ShellTab = {
  id: "data-warehouse-metrics",
  title: "Metrics",
  icon: <ChartLineIcon />,
};

const revenueTab: ShellTab = {
  id: "data-warehouse-metrics-revenue",
  title: "revenue",
  icon: <ChartLineIcon />,
};

function Window({
  tab,
  selected,
  client = "desktop",
  children,
  floating,
}: {
  tab: ShellTab;
  selected: "entities" | "metrics";
  client?: StructuredDataClient;
  children: ReactNode;
  floating?: ReactNode;
}) {
  return (
    <StructuredDataWindow
      tabs={[channelTab, workspaceTab, tab]}
      activeTabId={tab.id}
      menu={{
        client,
        selected: {
          kind: selected,
          database: selected === "entities" ? "workspace" : "warehouse",
        },
      }}
      floating={floating}
    >
      <TabFrame>{children}</TabFrame>
    </StructuredDataWindow>
  );
}

const entities: EntitySummary[] = [
  {
    name: "customer",
    displayName: "Customer",
    keyTable: { schema: "public", table: "customers" },
    keyColumns: ["id"],
    linkCount: 2,
  },
  {
    name: "deal",
    displayName: "Deal",
    keyTable: { schema: "public", table: "deals" },
    keyColumns: ["id"],
    linkCount: 0,
  },
  {
    name: "account_owner",
    displayName: "Account owner",
    keyTable: { schema: "work_system", table: "members" },
    keyColumns: ["id"],
    linkCount: 1,
  },
  {
    name: "segment",
    displayName: "Segment",
    keyTable: { schema: "public", table: "customer_segments" },
    keyColumns: ["name", "region"],
    linkCount: 1,
    broken: true,
  },
];

export const Entities: Story = {
  render: () => (
    <Window tab={entitiesTab} selected="entities">
      <EntitiesScreen
        databaseName="Workspace"
        content={{ state: "ready", entities }}
      />
    </Window>
  ),
};

/** On Original with Require review on, New entity is disabled (08 EN-10). */
export const EntitiesEmptyReviewRequired: Story = {
  render: () => (
    <Window tab={entitiesTab} selected="entities">
      <EntitiesScreen
        databaseName="Workspace"
        editBlock="review-required"
        content={{ state: "ready", entities: [] }}
      />
    </Window>
  ),
};

/** An app that only reads definitions: no New entity, even when the list is empty. */
export const EntitiesEmptyReadOnly: Story = {
  render: () => (
    <Window tab={entitiesTab} selected="entities">
      <EntitiesScreen
        databaseName="Workspace"
        readOnly
        content={{ state: "ready", entities: [] }}
      />
    </Window>
  ),
};

/** Without the local runtime, New entity is disabled (08 DV-16). */
export const EntitiesRuntimeDisconnected: Story = {
  render: () => (
    <Window tab={entitiesTab} selected="entities" client="runtime-disconnected">
      <EntitiesScreen
        databaseName="Workspace"
        editBlock="runtime-disconnected"
        content={{ state: "ready", entities }}
      />
    </Window>
  ),
};

export const EntitiesLoading: Story = {
  render: () => (
    <Window tab={entitiesTab} selected="entities">
      <EntitiesScreen databaseName="Workspace" content={{ state: "loading" }} />
    </Window>
  ),
};

const customerEntity: EntityDefinition = {
  ...entities[0],
  name: "customer",
  displayName: "Customer",
  keyTable: { schema: "public", table: "customers" },
  keyColumns: ["id"],
  linkCount: 2,
  labelColumn: "name",
  synonyms: ["account", "client"],
  description: (
    <>
      <p>
        A company we sell to. A customer becomes active when they sign their
        first contract.
      </p>
      <p>Use the label column when you talk about a customer by name.</p>
    </>
  ),
  links: [
    {
      schema: "public",
      table: "deals",
      column: "customer_id",
      source: "foreign-key",
    },
    {
      schema: "public",
      table: "invoices",
      column: "customer_ref",
      source: "manual",
    },
  ],
};

export const EntityDefinitionView: Story = {
  name: "Entity definition",
  render: function Render() {
    const [search, setSearch] = useState("");
    return (
      <Window tab={customerTab} selected="entities">
        <EntityDefinitionScreen
          databaseName="Workspace"
          entity={customerEntity}
          keySearch={search}
          onKeySearchChange={setSearch}
          onOpenByKey={() => {}}
          onEdit={() => {}}
          onLinkColumn={() => {}}
          onRemoveLink={() => {}}
        />
      </Window>
    );
  },
};

/** An app that only reads definitions: no Edit, Link a column…, or Open by key. */
export const EntityDefinitionReadOnly: Story = {
  render: () => (
    <Window tab={customerTab} selected="entities">
      <EntityDefinitionScreen
        databaseName="Workspace"
        entity={customerEntity}
        readOnly
      />
    </Window>
  ),
};

/** The key column was dropped (08 EN-11). */
export const EntityDefinitionBroken: Story = {
  render: () => (
    <Window tab={customerTab} selected="entities">
      <EntityDefinitionScreen
        databaseName="Workspace"
        entity={{ ...customerEntity, broken: true }}
        editBlock="review-required"
        keySearch=""
        onOpenByKey={() => {}}
        onEdit={() => {}}
      />
    </Window>
  ),
};

/** Without the local runtime the definition can't be edited (08 DV-16). */
export const EntityDefinitionRuntimeDisconnected: Story = {
  render: () => (
    <Window tab={customerTab} selected="entities" client="runtime-disconnected">
      <EntityDefinitionScreen
        databaseName="Workspace"
        entity={customerEntity}
        editBlock="runtime-disconnected"
        keySearch=""
        onOpenByKey={() => {}}
        onEdit={() => {}}
      />
    </Window>
  ),
};

/** Not a member of the database: Link a column… is disabled with the DE-13 line. */
export const EntityDefinitionNotMember: Story = {
  render: () => (
    <Window tab={customerTab} selected="entities">
      <EntityDefinitionScreen
        databaseName="Workspace"
        entity={customerEntity}
        editBlock="not-member"
        keySearch=""
        onOpenByKey={() => {}}
      />
    </Window>
  ),
};

const dealColumns: DataColumn[] = [
  { name: "id", type: "bigint", kind: "number", primaryKey: true },
  {
    name: "customer_id",
    type: "bigint",
    kind: "number",
    references: { schema: "public", table: "customers", column: "id" },
  },
  { name: "stage", type: "text", kind: "text" },
  { name: "amount", type: "numeric(12,2)", kind: "number" },
  { name: "close_date", type: "date", kind: "date" },
];

const dealValues: [number, string, string, string][] = [
  [31, "proposal", "18,000.00", "2026-12-04"],
  [36, "negotiation", "42,500.00", "2026-12-18"],
  [44, "won", "9,800.00", "2026-11-02"],
];

const dealRows: DataRow[] = dealValues.map(
  ([id, stage, amount, closeDate]) => ({
    key: String(id),
    values: { id, customer_id: 6, stage, amount, close_date: closeDate },
    threadCount: 0,
  }),
);

const stark = customersRows[5];

const customerDetail: EntityDetailContent = {
  state: "ready",
  fields: Object.entries(stark?.values ?? {}).map(([column, value]) => ({
    column,
    value:
      value === null
        ? "NULL"
        : typeof value === "object"
          ? value.reference.label
          : String(value),
  })),
  linked: [
    {
      schema: "public",
      table: "deals",
      rowCount: 3,
      columns: dealColumns,
      rows: dealRows,
    },
  ],
  threads: (
    <ThreadRow
      size="standard"
      author={anna}
      timestamp="Nov 20"
      actions={<ThreadActions context="channel" />}
    >
      <ThreadBody>
        <RowThreadLabel table="customers" primaryKey="6" />
        <p>
          They asked for a separate invoice per warehouse. Finance is checking.
        </p>
      </ThreadBody>
    </ThreadRow>
  ),
};

/** Customer 6: the key row, linked deals, and threads pinned to the row (08 EN-05, DC-09). */
export const EntityDetail: Story = {
  render: () => (
    <Window
      tab={{ ...customerTab, title: "Stark Logistics" }}
      selected="entities"
    >
      <EntityDetailScreen
        databaseName="Workspace"
        entityName="Customer"
        label="Stark Logistics"
        commentCount={1}
        content={customerDetail}
      />
    </Window>
  ),
};

export const EntityDetailNotFound: Story = {
  render: () => (
    <Window tab={{ ...customerTab, title: "99" }} selected="entities">
      <EntityDetailScreen
        databaseName="Workspace"
        entityName="Customer"
        label="99"
        commentCount={0}
        content={{ state: "not-found" }}
      />
    </Window>
  ),
};

/** The key table customers was deleted (08 EN-11). */
export const EntityDetailBroken: Story = {
  render: () => (
    <Window tab={{ ...customerTab, title: "6" }} selected="entities">
      <EntityDetailScreen
        databaseName="Workspace"
        entityName="Customer"
        label="6"
        commentCount={1}
        content={{ state: "broken" }}
      />
    </Window>
  ),
};

export const EntityDetailBrokenLongName: Story = {
  render: () => (
    <Window
      tab={{ ...customerTab, title: "renewal-2026-enterprise-0001" }}
      selected="entities"
    >
      <EntityDetailScreen
        databaseName="Workspace"
        entityName="Enterprise customer contract renewal for the next period"
        label="renewal-2026-enterprise-0001"
        commentCount={12}
        content={{ state: "broken" }}
      />
    </Window>
  ),
};

/** In a floating tab, 480px wide. */
export const EntityDetailBrokenFloating: Story = {
  render: () => (
    <Window
      tab={entitiesTab}
      selected="entities"
      floating={
        <FloatingTabDialog title="6" header={null}>
          <EntityDetailScreen
            layout="narrow"
            size="floating"
            databaseName="Workspace"
            entityName="Customer"
            label="6"
            commentCount={1}
            content={{ state: "broken" }}
          />
        </FloatingTabDialog>
      }
    >
      <EntitiesScreen
        databaseName="Workspace"
        content={{ state: "ready", entities }}
      />
    </Window>
  ),
};

export const EntityDetailBrokenDark: Story = {
  render: () => (
    <div className="dark">
      <Window tab={{ ...customerTab, title: "6" }} selected="entities">
        <EntityDetailScreen
          databaseName="Workspace"
          entityName="Customer"
          label="6"
          commentCount={1}
          content={{ state: "broken" }}
        />
      </Window>
    </div>
  ),
};

/** The Entity detail in a floating tab, 480px wide. */
export const EntityDetailFloating: Story = {
  render: () => (
    <Window
      tab={entitiesTab}
      selected="entities"
      floating={
        <FloatingTabDialog title="Stark Logistics" header={null}>
          <EntityDetailScreen
            layout="narrow"
            size="floating"
            databaseName="Workspace"
            entityName="Customer"
            label="Stark Logistics"
            commentCount={1}
            content={customerDetail}
          />
        </FloatingTabDialog>
      }
    >
      <EntitiesScreen
        databaseName="Workspace"
        content={{ state: "ready", entities }}
      />
    </Window>
  ),
};

const metricViews: MetricViewSummary[] = [
  {
    name: "revenue",
    metrics: [
      {
        name: "revenue",
        label: "Revenue",
        description: "Total of paid orders",
      },
      { name: "orders", label: "Orders", description: "Paid orders" },
      {
        name: "average_order_value",
        label: "Average order value",
        description: "Revenue per order",
      },
    ],
  },
  {
    name: "refunds",
    broken: true,
    metrics: [
      {
        name: "refund_rate",
        label: "Refund rate",
        description: "Refunds per order",
      },
    ],
  },
];

export const Metrics: Story = {
  render: () => (
    <Window tab={metricsTab} selected="metrics">
      <MetricsScreen
        databaseName={warehouseDatabase.displayName}
        content={{ state: "ready", views: metricViews }}
      />
    </Window>
  ),
};

export const MetricsEmpty: Story = {
  render: () => (
    <Window tab={metricsTab} selected="metrics">
      <MetricsScreen
        databaseName={warehouseDatabase.displayName}
        content={{ state: "ready", views: [] }}
      />
    </Window>
  ),
};

const revenueDraft: MetricViewDraft = {
  base: { kind: "table", table: "sales.orders" },
  date: "ordered_at",
  defaultGrain: "month",
  dimensions: [{ id: "paid", name: "paid", sql: "paid" }],
  metrics: [
    {
      id: "revenue",
      name: "revenue",
      label: "Revenue",
      sql: "sum(amount)",
      fmt: "usd",
      filter: "paid = true",
      description: "Total of paid orders",
    },
    {
      id: "aov",
      name: "average_order_value",
      label: "Average order value",
      sql: "revenue / orders",
      fmt: "usd",
      filter: "",
      description: "Revenue per order",
    },
  ],
};

const revenueYaml = `name: revenue
base: sales.orders
date: ordered_at
default_date_grain: month
dimensions:
  - name: paid
    sql: paid
metrics:
  revenue:
    sql: sum(amount)
    label: Revenue
    fmt: usd
    filter: paid = true
    description: Total of paid orders
  average_order_value:
    sql: revenue / orders
    label: Average order value
    fmt: usd
    description: Revenue per order`;

const previewSeries = [
  { date: "Jun", value: 84200 },
  { date: "Jul", value: 91300 },
  { date: "Aug", value: 88900 },
  { date: "Sep", value: 102400 },
  { date: "Oct", value: 114100 },
  { date: "Nov", value: 128400 },
];

const previewColumns: DataColumn[] = [
  { name: "paid", type: "boolean", kind: "boolean" },
  { name: "revenue", type: "numeric", kind: "number" },
];

const previewRows: DataRow[] = [
  {
    key: "true",
    values: { paid: true, revenue: "128,400.00" },
    threadCount: 0,
  },
  {
    key: "false",
    values: { paid: false, revenue: "6,210.00" },
    threadCount: 0,
  },
];

function MetricViewStory({
  initialTab = "editor",
  dirty = false,
  errors,
  editBlock,
}: {
  initialTab?: MetricViewTab;
  dirty?: boolean;
  errors?: Record<string, string>;
  editBlock?: "review-required" | "runtime-disconnected";
}) {
  const [tab, setTab] = useState<MetricViewTab>(initialTab);
  const [draft, setDraft] = useState(revenueDraft);
  const [yaml, setYaml] = useState(revenueYaml);
  const [metric, setMetric] = useState("revenue");
  return (
    <Window
      tab={revenueTab}
      selected="metrics"
      client={
        editBlock === "runtime-disconnected"
          ? "runtime-disconnected"
          : "desktop"
      }
    >
      <MetricViewScreen
        databaseName={warehouseDatabase.displayName}
        name="revenue"
        commentCount={3}
        tab={tab}
        onTabChange={setTab}
        dirty={dirty}
        hasErrors={errors !== undefined}
        editBlock={editBlock}
        editor={
          <MetricViewEditor
            draft={draft}
            onChange={setDraft}
            tables={["sales.orders", "sales.refunds"]}
            columns={["ordered_at", "amount", "paid", "ship_by"]}
            errors={errors}
            disabled={editBlock !== undefined}
          />
        }
        preview={
          <MetricPreview
            metrics={draft.metrics}
            metric={metric}
            onMetricChange={setMetric}
            series={previewSeries}
            dimensions={["paid"]}
            dimension="paid"
            columns={previewColumns}
            rows={previewRows}
          />
        }
        yaml={{
          value: yaml,
          onChange: setYaml,
          errorLine: errors ? 15 : undefined,
        }}
      />
    </Window>
  );
}

/** The Editor with its preview (08 MT-03). */
export const MetricView: Story = {
  render: () => <MetricViewStory />,
};

/** Edits to save or discard. Save records them in the local changes (08 MT-07). */
export const MetricViewEdited: Story = {
  render: () => <MetricViewStory dirty />,
};

/** A validation error keeps Save off (08 MT-03). */
export const MetricViewError: Story = {
  render: () => (
    <MetricViewStory
      dirty
      errors={{ "metrics.aov.sql": "Unknown metric: orders" }}
    />
  ),
};

export const MetricViewYaml: Story = {
  render: () => (
    <MetricViewStory
      initialTab="yaml"
      dirty
      errors={{ "metrics.aov.sql": "Unknown metric: orders" }}
    />
  ),
};

/** On Original with Require review on, editing and Save are off (08 화면의 Require review). */
export const MetricViewReviewRequired: Story = {
  render: () => <MetricViewStory dirty editBlock="review-required" />,
};

/** Without the local runtime the Metric View can't be edited or saved (08 DV-16). */
export const MetricViewRuntimeDisconnected: Story = {
  render: () => <MetricViewStory editBlock="runtime-disconnected" />,
};
