import type { Meta, StoryObj } from "@storybook/react-vite";
import type { SqlResult } from "@work-system/ui/patterns/structured-data/sql-result";
import {
  branchOptions,
  customersColumns,
  customersRows,
  databases,
  pra003,
} from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import type { StructuredDataMenuProps } from "@work-system/ui/patterns/structured-data/structured-data-menu";
import type { DataBranch } from "@work-system/ui/patterns/structured-data/structured-data-types";
import { channelTab } from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { CodeXmlIcon } from "lucide-react";
import { useState } from "react";
import {
  SqlEditorActions,
  type SqlEditorActionsProps,
  SqlEditorScreen,
  SqlEditorTabHeader,
} from "./sql-editor-screen";
import {
  customersTab,
  originalBranchSelector,
  StructuredDataWindow,
  TableStory,
  workspaceTab,
} from "./structured-data.fixtures";

// 08 Structured Data의 SQL 편집기.

const meta = {
  title: "Screens/Structured Data/SQL editor",
  component: SqlEditorScreen,
  parameters: { layout: "fullscreen" },
  args: {
    code: { value: "" },
    result: {
      result: { state: "idle" },
      branch: { kind: "original" },
      databaseName: "Workspace",
    },
  },
} satisfies Meta<typeof SqlEditorScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

const sqlTab: ShellTab = {
  id: "data-workspace-sql",
  title: "SQL · Workspace",
  icon: <CodeXmlIcon />,
};

const activeCustomersSql = `select id, name, segment, owner_id
from public.customers
where status = 'active'
order by created_at desc;`;

const pra003Branch: DataBranch = {
  kind: "issue",
  issueKey: pra003.issueKey,
  title: pra003.title,
};

const activeRows = customersRows.filter(
  (row) => row.values.status === "active",
);

const activeResult: SqlResult = {
  state: "rows",
  columns: customersColumns.filter((column) =>
    ["id", "name", "segment", "owner_id"].includes(column.name),
  ),
  rows: activeRows,
  rowCount: activeRows.length,
  durationMs: 38,
  truncated: false,
};

type SqlPanelProps = {
  code?: string;
  result: SqlResult;
  branch?: DataBranch;
  errorLine?: number;
  edited?: boolean;
  loading?: boolean;
  completion?: Parameters<typeof SqlEditorScreen>[0]["code"]["completion"];
};

function SqlPanel({
  code = activeCustomersSql,
  result,
  branch = { kind: "original" },
  errorLine,
  completion,
  edited,
  loading,
}: SqlPanelProps) {
  const [value, setValue] = useState(code);
  const [columnWidths, setWidths] = useState<Record<string, number>>({});
  const [database, setDatabase] = useState("workspace");
  const actions: SqlEditorActionsProps = {
    databases,
    database,
    onDatabaseChange: setDatabase,
    branch,
    running: result.state === "running",
  };
  return (
    <div className="@container/sql-editor flex size-full min-h-0 flex-col">
      <SqlEditorScreen
        className="min-h-0 flex-1"
        header={
          <SqlEditorTabHeader
            layout="wide"
            databaseName="Workspace"
            actions={actions}
            actionsClassName="@max-lg/sql-editor:hidden"
          />
        }
        toolbar={<SqlEditorActions {...actions} />}
        toolbarClassName="@lg/sql-editor:hidden"
        code={{
          value,
          onChange: setValue,
          errorLine,
          completion,
        }}
        loading={loading}
        result={{
          result,
          branch,
          databaseName: "Workspace",
          edited: edited || value !== code,
          columnWidths,
          onColumnWidthChange: (name, width) =>
            setWidths((widths) => ({ ...widths, [name]: width })),
        }}
      />
    </div>
  );
}

function SqlWindow({
  menu,
  ...panel
}: SqlPanelProps & { menu?: Partial<StructuredDataMenuProps> }) {
  return (
    <StructuredDataWindow
      tabs={[channelTab, workspaceTab, sqlTab]}
      activeTabId={sqlTab.id}
      menu={{
        selected: { kind: "sql-editor", database: "workspace" },
        ...menu,
      }}
    >
      <TabFrame>
        <SqlPanel {...panel} />
      </TabFrame>
    </StructuredDataWindow>
  );
}

const pra003Menu: Partial<StructuredDataMenuProps> = {
  branchSelector: { ...branchOptions, branch: pra003Branch },
};

export const BeforeRun: Story = {
  render: () => <SqlWindow result={{ state: "idle" }} />,
};

export const Running: Story = {
  render: () => <SqlWindow result={{ state: "running" }} />,
};

/** Rows of the last statement with the row count and duration (08 DQ-04). */
export const Results: Story = {
  render: () => <SqlWindow result={activeResult} />,
};

/** More than 1,000 rows. */
export const ResultsTruncated: Story = {
  render: () => (
    <SqlWindow
      code="select * from public.customers cross join generate_series(1, 200);"
      result={{
        state: "rows",
        columns: customersColumns,
        rows: customersRows,
        rowCount: 1000,
        durationMs: 412,
        truncated: true,
      }}
    />
  ),
};

/** Table and column names complete at the caret. */
export const Completion: Story = {
  render: () => (
    <SqlWindow
      code={"select id, name\nfrom public.cu"}
      result={{ state: "idle" }}
      completion={{
        line: 2,
        column: 14,
        activeIndex: 0,
        items: [
          { label: "customers", kind: "table", detail: "public" },
          { label: "customer_segments", kind: "table", detail: "public" },
        ],
      }}
    />
  ),
};

/** A write on PRA-003 is recorded in the local changes (08 DE-09). */
export const WriteOnIssueBranch: Story = {
  render: () => (
    <SqlWindow
      code="update public.customers set segment = 'smb' where segment is null;"
      branch={pra003Branch}
      menu={pra003Menu}
      result={{ state: "written", changeCount: 1 }}
    />
  ),
};

/** A write on Original of an RDB whose Require review is off. */
export const WriteOnOriginalReviewOff: Story = {
  render: () => (
    <SqlWindow
      code="update public.customers set status = 'churned' where id in (4, 10, 11);"
      menu={{
        databases: databases.map((database) =>
          database.name === "workspace"
            ? { ...database, reviewRequired: false }
            : database,
        ),
        branchSelector: {
          ...originalBranchSelector,
          originalLocalChangeCount: 3,
        },
      }}
      result={{ state: "written", changeCount: 3 }}
    />
  ),
};

/** A write on Original while Require review is on isn't recorded. */
export const WriteReviewRequired: Story = {
  render: () => (
    <SqlWindow
      code="update public.customers set segment = 'smb' where segment is null;"
      result={{ state: "review-required" }}
    />
  ),
};

/** Writes with the local runtime disconnected (08 DV-16, 완료 조건 1-4). */
export const WriteRuntimeDisconnected: Story = {
  render: () => (
    <SqlWindow
      code="update public.customers set segment = 'smb' where segment is null;"
      menu={{ client: "runtime-disconnected" }}
      result={{ state: "runtime-disconnected" }}
    />
  ),
};

/** Postgres's message and the line, highlighted in the code (08 DQ-05). */
export const QueryError: Story = {
  render: () => (
    <SqlWindow
      code={"selct 1"}
      errorLine={1}
      result={{
        state: "error",
        message: 'syntax error at or near "selct"',
        line: 1,
      }}
    />
  ),
};

export const Canceled: Story = {
  render: () => <SqlWindow result={{ state: "canceled" }} />,
};

export const TimedOut: Story = {
  render: () => <SqlWindow result={{ state: "timed-out" }} />,
};

/** The SQL editor at 710px beside customers. */
export const SplitView: Story = {
  globals: { viewport: { value: "figma", isRotated: false } },
  render: () => (
    <StructuredDataWindow
      tabs={[channelTab, { ...sqlTab, split: customersTab }]}
      activeTabId={sqlTab.id}
      menu={{ selected: { kind: "sql-editor", database: "workspace" } }}
    >
      <TabFrame>
        <SqlPanel result={activeResult} />
      </TabFrame>
      <TabFrame>
        <TableStory
          editBlock="review-required"
          content={{
            state: "ready",
            rows: customersRows,
            rowCount: customersRows.length,
          }}
        />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** The SQL editor in a floating tab, 480px wide. Its actions sit above the code. */
export const FloatingTab: Story = {
  render: function Render() {
    const [value, setValue] = useState(activeCustomersSql);
    return (
      <StructuredDataWindow
        floating={
          <FloatingTabDialog
            title={sqlTab.title}
            header={
              <TabHeader
                layout="narrow"
                path={["Workspace"]}
                current={{ label: "SQL editor", icon: <CodeXmlIcon /> }}
              />
            }
          >
            <SqlEditorScreen
              toolbar={
                <SqlEditorActions
                  databases={databases}
                  database="workspace"
                  branch={{ kind: "original" }}
                />
              }
              code={{ value, onChange: setValue }}
              result={{
                result: activeResult,
                branch: { kind: "original" },
                databaseName: "Workspace",
              }}
            />
          </FloatingTabDialog>
        }
      >
        <TabFrame>
          <TableStory
            editBlock="review-required"
            content={{
              state: "ready",
              rows: customersRows,
              rowCount: customersRows.length,
            }}
          />
        </TabFrame>
      </StructuredDataWindow>
    );
  },
};

export const EditedSinceRun: Story = {
  render: () => <SqlWindow result={activeResult} edited />,
};

export const EmptyResult: Story = {
  render: () => (
    <SqlWindow result={{ ...activeResult, rows: [], rowCount: 0 }} />
  ),
};

export const InitialLoading: Story = {
  render: () => <SqlWindow result={{ state: "idle" }} loading />,
};
