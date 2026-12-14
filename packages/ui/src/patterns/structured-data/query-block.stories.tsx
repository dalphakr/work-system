import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  EvidenceBigValue,
  EvidenceChart,
  EvidenceDataTable,
  EvidenceDropdown,
  EvidenceValue,
} from "@work-system/ui/patterns/structured-data/evidence-components";
import {
  QueryBlock,
  QueryBlockAlert,
  QueryBlockEditor,
  type QueryBlockResult,
} from "@work-system/ui/patterns/structured-data/query-block";
import {
  customersColumns,
  customersRows,
} from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import type {
  DataColumn,
  DataRow,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import { jinsu } from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { FileTextIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

// 08 Structured Data의 쿼리 블록과 컴포넌트(EV). Shown in docs/report.md of
// Project A, the document of 완료 조건 3-2 and 7.

const meta = {
  title: "Patterns/Structured Data/Query blocks",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const reportTab: ShellTab = {
  id: "file-docs-report",
  title: "report.md",
  icon: <FileTextIcon />,
};

function DocumentWindow({
  children,
  floating,
}: {
  children: ReactNode;
  floating?: ReactNode;
}) {
  // Mirror the app shell: a narrow window starts with the sidebar closed.
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    const narrow = window.matchMedia("(width < 1024px)");
    const sync = () => setCollapsed(narrow.matches);
    sync();
    narrow.addEventListener("change", sync);
    return () => narrow.removeEventListener("change", sync);
  }, []);
  return (
    <StoryWindow>
      <AppShell
        sidebarCollapsed={collapsed}
        sidebar={
          <Sidebar
            collapsed={collapsed}
            selectedAppId="project-files"
            pinnedApps={pinnedApps}
            account={account}
            workspace={workspace}
          />
        }
        tabs={[channelTab, reportTab]}
        activeTabId={reportTab.id}
        floatingTabs={exampleFloatingTabs}
        openFloatingTabId={floating ? exampleFloatingTabs[0]?.id : undefined}
        floatingTab={floating}
      >
        <TabFrame>
          <TabHeader
            layout="wide"
            path={["Project A", "docs"]}
            current={{ label: "report.md", icon: <FileTextIcon /> }}
          />
          <div className="min-h-0 flex-1 overflow-y-auto">
            <article className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-8 text-sm">
              {children}
            </article>
          </div>
        </TabFrame>
      </AppShell>
    </StoryWindow>
  );
}

const monthlyRevenue = [
  { month: "Jun", revenue: 84200, orders: 612 },
  { month: "Jul", revenue: 91300, orders: 655 },
  { month: "Aug", revenue: 88900, orders: 640 },
  { month: "Sep", revenue: 102400, orders: 731 },
  { month: "Oct", revenue: 114100, orders: 802 },
  { month: "Nov", revenue: 128400, orders: 866 },
];

const segmentColumns: DataColumn[] = [
  { name: "segment", type: "text", kind: "text" },
  { name: "customers", type: "bigint", kind: "number" },
  { name: "revenue", type: "numeric", kind: "number" },
];

const segmentValues: [segment: string, customers: number, revenue: string][] = [
  ["enterprise", 6, "71,200.00"],
  ["mid-market", 2, "32,900.00"],
  ["smb", 4, "24,300.00"],
];

const segmentRows: DataRow[] = segmentValues.map(
  ([segment, customers, revenue]) => ({
    key: segment,
    values: { segment, customers, revenue },
    threadCount: 0,
  }),
);

const segmentSql = `select segment, count(*) as customers, sum(amount) as revenue
from customers
join orders using (customer_id)
where ordered_at >= date_trunc('month', now())
group by segment
order by revenue desc`;

const readySegments: QueryBlockResult = {
  state: "ready",
  columns: segmentColumns,
  rows: segmentRows,
  rowCount: segmentRows.length,
  truncated: false,
};

/** A report with collapsed and expanded query blocks, values, charts, a table, and a dropdown. */
export const Report: Story = {
  render: function Render() {
    const [expanded, setExpanded] = useState(true);
    const [segment, setSegment] = useState("all");
    return (
      <DocumentWindow>
        <h1 className="text-3xl font-semibold tracking-tight">
          November sales report
        </h1>
        <p>
          Revenue this month is <EvidenceValue value="$128,400" />, from{" "}
          <EvidenceValue value="866" /> orders.
        </p>
        <QueryBlock
          name="monthly_revenue"
          databaseName="Warehouse"
          sql={
            "select date_trunc('month', ordered_at) as month, sum(amount) as revenue\nfrom sales.orders\ngroup by 1\norder by 1"
          }
          result={{ ...readySegments, rowCount: 6 }}
          updatedAt="Updated 3 min ago"
          expanded={false}
        />
        <div className="flex flex-wrap gap-3">
          <EvidenceBigValue
            status={{ state: "ready" }}
            title="Revenue"
            value="$128,400"
            comparison={{
              value: "12.5%",
              label: "vs October",
              direction: "up",
            }}
          />
          <EvidenceBigValue
            status={{ state: "ready" }}
            title="Orders"
            value="866"
            comparison={{ value: "8.0%", label: "vs October", direction: "up" }}
          />
          <EvidenceBigValue
            status={{ state: "ready" }}
            title="Refund rate"
            value="1.9%"
            comparison={{
              value: "0.4%",
              label: "vs October",
              direction: "down",
            }}
          />
        </div>
        <EvidenceChart
          status={{ state: "ready" }}
          type="line"
          title="Revenue by month"
          data={monthlyRevenue}
          x="month"
          series={[{ key: "revenue", label: "Revenue" }]}
        />
        <EvidenceDropdown
          title="Segment"
          value={segment}
          onValueChange={setSegment}
          options={[
            { value: "all", label: "All segments" },
            { value: "enterprise", label: "enterprise" },
            { value: "mid-market", label: "mid-market" },
            { value: "smb", label: "smb" },
          ]}
        />
        <QueryBlock
          name="revenue_by_segment"
          branch="PRA-003"
          sql={segmentSql}
          result={readySegments}
          updatedAt="Updated just now"
          expanded={expanded}
          onExpandedChange={setExpanded}
        />
        <EvidenceChart
          status={{ state: "ready" }}
          type="bar"
          title="Orders by month"
          data={monthlyRevenue}
          x="month"
          series={[{ key: "orders", label: "Orders" }]}
        />
      </DocumentWindow>
    );
  },
};

/** An input changed. Queries that use it run again and their last results dim (08 EV-13). */
export const EditableSqlPreview: Story = {
  render: () => (
    <DocumentWindow>
      <div className="max-w-102.5 space-y-2">
        <pre className="overflow-auto rounded-md bg-muted p-2 font-mono text-sm/5">
          select * from public.customers;
        </pre>
        <QueryBlock
          name="quarterly_customer_summary_for_review"
          databaseName="Warehouse operations"
          branch="FLOW-002"
          sql="select * from public.customers;"
          result={{
            state: "ready",
            columns: customersColumns,
            rows: customersRows,
            rowCount: 10000,
            truncated: true,
          }}
          updatedAt="Updated 2 minutes ago"
          expanded
          showSql={false}
        />
      </div>
    </DocumentWindow>
  ),
};

export const Rerunning: Story = {
  render: () => (
    <DocumentWindow>
      <EvidenceDropdown
        title="Segment"
        value="enterprise"
        options={[{ value: "enterprise", label: "enterprise" }]}
      />
      <QueryBlock
        name="revenue_by_segment"
        sql={segmentSql}
        result={{ ...readySegments, rerunning: true }}
        updatedAt="Updated 3 min ago"
        expanded
      />
      <EvidenceChart
        status={{ state: "ready", rerunning: true }}
        type="area"
        title="Revenue by month"
        data={monthlyRevenue}
        x="month"
        series={[{ key: "revenue", label: "Revenue" }]}
      />
    </DocumentWindow>
  ),
};

/** Loading, errors, and empty results in the blocks' places (08 EV-02, EV-03, EV-10). */
export const States: Story = {
  render: () => (
    <DocumentWindow>
      <QueryBlock
        name="loading_query"
        sql="select 1"
        result={{ state: "loading" }}
        expanded={false}
      />
      <EvidenceChart
        status={{ state: "loading" }}
        type="line"
        data={[]}
        x="month"
        series={[]}
      />
      <QueryBlock
        name="broken_query"
        sql="selct 1"
        result={{
          state: "error",
          message: 'syntax error at or near "selct"',
        }}
        expanded={false}
      />
      <QueryBlock
        name="private_sales"
        sql="select * from sales.orders"
        result={{ state: "no-access" }}
        expanded={false}
      />
      <QueryBlock
        name="cleanup"
        sql="delete from customers"
        result={{ state: "read-only" }}
        expanded={false}
      />
      <QueryBlock
        name="old_warehouse"
        sql="select * from sales.orders"
        result={{ state: "disconnected" }}
        expanded={false}
      />
      <QueryBlock
        name="archived_customers"
        databaseName="Warehouse"
        sql="select * from customers where status = 'archived'"
        result={{ ...readySegments, rows: [], rowCount: 0 }}
        updatedAt="Updated just now"
        expanded
      />
      <QueryBlockAlert
        title="Shared query not found: /queries/sales"
        description="revenue_by_segment"
      />
      <EvidenceDataTable
        status={{ state: "empty" }}
        columns={segmentColumns}
        rows={[]}
      />
      <EvidenceChart
        status={{ state: "empty" }}
        type="bar"
        title="Orders by month"
        data={[]}
        x="month"
        series={[{ key: "orders", label: "Orders" }]}
      />
    </DocumentWindow>
  ),
};

/** A data table component and a result past 10,000 rows (08 EV-06). */
export const DataTable: Story = {
  render: () => (
    <DocumentWindow>
      <EvidenceDataTable
        status={{ state: "ready" }}
        columns={customersColumns}
        rows={customersRows}
      />
      <QueryBlock
        name="all_page_views"
        databaseName="Analytics replica"
        sql="select * from events.page_views"
        result={{
          state: "ready",
          columns: customersColumns,
          rows: customersRows,
          rowCount: 10000,
          truncated: true,
        }}
        updatedAt="Updated 5 min ago"
        expanded
      />
    </DocumentWindow>
  ),
};

/** The block editor shows the SQL and a result preview. ⌘Enter runs it (08 EV-09). */
export const Editing: Story = {
  render: function Render() {
    const [sql, setSql] = useState(segmentSql);
    return (
      <DocumentWindow>
        <h2 className="text-xl font-semibold">Revenue by segment</h2>
        <QueryBlockEditor
          name="revenue_by_segment"
          code={{ value: sql, onChange: setSql }}
          result={readySegments}
        />
      </DocumentWindow>
    );
  },
};

/** A query block in a thread, collapsed (08 EV-01). */
export const InThread: Story = {
  render: function Render() {
    const [expanded, setExpanded] = useState(false);
    return (
      <DocumentWindow
        floating={
          <FloatingTabDialog
            title="Thread"
            header={
              <TabHeader
                layout="narrow"
                path={["Project A"]}
                current={{ label: "논의", icon: <FileTextIcon /> }}
              />
            }
          >
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ThreadRow
                size="floating"
                author={jinsu}
                timestamp="10 min ago"
                attachments={
                  <QueryBlock
                    name="revenue_by_segment"
                    sql={segmentSql}
                    result={readySegments}
                    updatedAt="Updated just now"
                    expanded={expanded}
                    onExpandedChange={setExpanded}
                  />
                }
                actions={<ThreadActions context="channel" />}
              >
                <p>Enterprise is still most of the revenue this month.</p>
              </ThreadRow>
            </div>
          </FloatingTabDialog>
        }
      >
        <p className="text-muted-foreground">docs/report.md</p>
      </DocumentWindow>
    );
  },
};
