// Window, tabs, and tab content of the Structured Data stories, built from the
// shell components. There is no Figma reference frame for these screens.

import { valueText } from "@work-system/ui/patterns/structured-data/data-grid";
import {
  branchOptions,
  customersColumns,
  customersConstraints,
  customersIndexes,
  databases,
} from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import {
  StructuredDataMenu,
  type StructuredDataMenuProps,
} from "@work-system/ui/patterns/structured-data/structured-data-menu";
import type {
  DataCellPosition,
  DataFilter,
  DataRow,
  DataSort,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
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
import { DatabaseIcon, LayersIcon, Table2Icon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { TableTabHeader } from "./structured-data-tab-headers";
import {
  TableScreen,
  type TableScreenProps,
  type TableView,
} from "./table-screen";

export const workspaceTab: ShellTab = {
  id: "data-workspace",
  title: "Workspace",
  icon: <DatabaseIcon />,
};

export const publicSchemaTab: ShellTab = {
  id: "data-workspace-public",
  title: "public",
  icon: <LayersIcon />,
};

export const customersTab: ShellTab = {
  id: "data-workspace-public-customers",
  title: "customers",
  icon: <Table2Icon />,
};

export const membersTab: ShellTab = {
  id: "data-workspace-work-system-members",
  title: "members",
  icon: <Table2Icon />,
};

export const ordersTab: ShellTab = {
  id: "data-warehouse-sales-orders",
  title: "orders",
  icon: <Table2Icon />,
};

export const originalBranchSelector: StructuredDataMenuProps["branchSelector"] =
  { branch: { kind: "original" }, ...branchOptions };

/** The app window with the Structured Data menu in the sidebar. */
export function StructuredDataWindow({
  children,
  menu,
  tabs = [channelTab, workspaceTab, customersTab],
  activeTabId = customersTab.id,
  floating,
  sidebarCollapsed: forceCollapsed = false,
}: {
  /** One TabFrame, or two for a split. */
  children: ReactNode;
  menu?: Partial<StructuredDataMenuProps>;
  tabs?: ShellTab[];
  activeTabId?: string;
  /** A FloatingTabDialog over the window. */
  floating?: ReactNode;
  /** Only the App Menu stays and the tab reaches the left edge (02 S-07). */
  sidebarCollapsed?: boolean;
}) {
  // Follow the workspace sidebar and split breakpoints when resizing a story.
  const [narrow, setNarrow] = useState(false);
  const [portrait, setPortrait] = useState(false);
  useEffect(() => {
    const compact = window.matchMedia("(width < 1024px)");
    const stacked = window.matchMedia(
      "(orientation: portrait), (max-width: 1279px)",
    );
    const sync = () => {
      setNarrow(compact.matches);
      setPortrait(stacked.matches);
    };
    sync();
    compact.addEventListener("change", sync);
    stacked.addEventListener("change", sync);
    return () => {
      compact.removeEventListener("change", sync);
      stacked.removeEventListener("change", sync);
    };
  }, []);
  const sidebarCollapsed = forceCollapsed || narrow;
  const layout = portrait ? "portrait" : "landscape";
  return (
    <StoryWindow>
      <AppShell
        layout={layout}
        sidebarCollapsed={sidebarCollapsed}
        sidebar={
          <Sidebar
            layout={layout}
            selectedAppId="structured-data"
            pinnedApps={pinnedApps}
            account={account}
            workspace={workspace}
            collapsed={sidebarCollapsed}
          >
            <StructuredDataMenu
              client="desktop"
              state="ready"
              databases={databases}
              canConnectDatabase
              branchSelector={originalBranchSelector}
              selected={{
                kind: "table",
                database: "workspace",
                schema: "public",
                table: "customers",
              }}
              {...menu}
            />
          </Sidebar>
        }
        tabs={tabs}
        activeTabId={activeTabId}
        floatingTabs={exampleFloatingTabs}
        openFloatingTabId={floating ? exampleFloatingTabs[0]?.id : undefined}
        floatingTab={floating}
      >
        {children}
      </AppShell>
    </StoryWindow>
  );
}

export type TableStoryProps = Partial<TableScreenProps> & {
  layout?: "wide" | "narrow";
  initialView?: TableView;
  initialFilters?: DataFilter[];
  initialHiddenColumns?: string[];
  initialSelectedRowKeys?: string[];
  initialSort?: DataSort;
  initialActiveCell?: DataCellPosition;
  initialEditingCell?: DataCellPosition;
  schemaName?: string;
  tableName?: string;
};

const sortCollator = new Intl.Collator("en", { numeric: true });

/** The story sorts loaded rows itself. The server sorts in the app (08 DQ-02). */
function sortRows(rows: DataRow[], sort: DataSort) {
  const direction = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort(
    (left, right) =>
      direction *
      sortCollator.compare(
        valueText(left.values[sort.column] ?? null),
        valueText(right.values[sort.column] ?? null),
      ),
  );
}

/**
 * public.customers of Workspace with view, filters, columns, selection, sort,
 * and the selected cell kept in story state.
 */
export function TableStory({
  layout = "wide",
  initialView = "data",
  initialFilters = [],
  initialHiddenColumns = [],
  initialSelectedRowKeys = [],
  initialSort = { column: "id", direction: "asc" },
  initialActiveCell,
  initialEditingCell,
  schemaName = "public",
  tableName = "customers",
  ...props
}: TableStoryProps) {
  const columns = props.columns ?? customersColumns;
  const [view, setView] = useState<TableView>(initialView);
  const [filters, setFilters] = useState(initialFilters);
  const [order, setOrder] = useState(columns.map((column) => column.name));
  const [hiddenColumns, setHiddenColumns] = useState(initialHiddenColumns);
  const [selected, setSelected] = useState(initialSelectedRowKeys);
  const [sort, setSort] = useState(initialSort);
  const [activeCell, setActiveCell] = useState(initialActiveCell);
  const [editingCell, setEditingCell] = useState(initialEditingCell);
  const orderedColumns = order.flatMap((name) => {
    const column = columns.find((candidate) => candidate.name === name);
    return column === undefined ? [] : [column];
  });
  const kind = props.kind ?? "table";
  const editBlock = props.editBlock;
  const rowsOnlyBlock =
    editBlock === "unsupported-definition" ||
    editBlock === "row-tracking-pending" ||
    editBlock === "row-tracking-unavailable";
  const content =
    props.content?.state === "ready"
      ? { ...props.content, rows: sortRows(props.content.rows, sort) }
      : (props.content ?? { state: "loading" as const });

  return (
    <TableScreen
      header={
        layout === "wide" ? (
          <TableTabHeader
            layout="wide"
            databaseName={props.databaseName ?? "Workspace"}
            schemaName={schemaName}
            tableName={tableName}
            kind={kind}
            commentCount={2}
            editBlock={rowsOnlyBlock ? props.structureEditBlock : editBlock}
          />
        ) : undefined
      }
      databaseName="Workspace"
      kind={kind}
      view={view}
      onViewChange={setView}
      filters={filters}
      onFiltersChange={setFilters}
      hiddenColumns={hiddenColumns}
      onColumnsChange={(nextOrder, nextHidden) => {
        setOrder(nextOrder);
        setHiddenColumns(nextHidden);
      }}
      selectedRowKeys={selected}
      onSelectedRowKeysChange={setSelected}
      structure={{
        indexes: customersIndexes,
        constraints: customersConstraints,
      }}
      {...props}
      content={content}
      columns={orderedColumns}
      grid={{
        sort,
        onSortChange: setSort,
        activeCell,
        onActiveCellChange: setActiveCell,
        editingCell,
        onEditStart: setEditingCell,
        onEditCommit: () => setEditingCell(undefined),
        onEditCancel: () => setEditingCell(undefined),
        ...props.grid,
      }}
    />
  );
}

/** The Table tab of the customers story header, for floating tabs. */
export function CustomersNarrowHeader() {
  return (
    <TableTabHeader
      layout="narrow"
      databaseName="Workspace"
      schemaName="public"
      tableName="customers"
      kind="table"
      commentCount={2}
    />
  );
}
