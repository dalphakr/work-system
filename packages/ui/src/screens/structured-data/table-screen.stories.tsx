import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import { unidentifiableRowHint } from "@work-system/ui/patterns/structured-data/data-grid";
import {
  activeCustomersColumns,
  activeCustomersDefinition,
  branchOptions,
  customerIdColumn,
  customerOptions,
  customersBranchRows,
  customersColumns,
  customersRows,
  databases,
  memberOptions,
  membersColumns,
  membersRows,
  ordersColumns,
  ordersRows,
  pra001,
  pra003,
  workspaceDatabase,
} from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import type { StructuredDataMenuProps } from "@work-system/ui/patterns/structured-data/structured-data-menu";
import { EDIT_UNAVAILABLE_HINT } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type {
  DataBranch,
  DatabaseSummary,
  DataRow,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import { channelTab } from "@work-system/ui/shell/stories/fixtures";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import { type ReactNode, useState } from "react";
import {
  expect,
  fireEvent,
  fn,
  userEvent,
  waitFor,
  within,
} from "storybook/test";
import { SchemaScreen } from "./schema-screen";
import {
  CustomersNarrowHeader,
  customersTab,
  ordersTab,
  originalBranchSelector,
  publicSchemaTab,
  StructuredDataWindow,
  TableStory,
  type TableStoryProps,
  workspaceTab,
} from "./structured-data.fixtures";
import { SchemaTabHeader } from "./structured-data-tab-headers";
import { TableScreen, type TableScreenProps } from "./table-screen";

const TableWithData: (
  props: TableScreenProps,
) => ReturnType<typeof TableScreen> = TableScreen;

// 08 Structured Data의 Table 탭. There is no Figma reference frame, so the
// screens sit in the shell of the reference stories at 1728×1084.

const meta = {
  title: "Screens/Structured Data/Table",
  component: TableWithData,
  parameters: { layout: "fullscreen" },
  args: {
    databaseName: "Workspace",
    kind: "table",
    columns: [],
    view: "data",
    content: { state: "loading" },
    filters: [],
    hiddenColumns: [],
    selectedRowKeys: [],
    structure: { indexes: [], constraints: [] },
  },
} satisfies Meta<typeof TableWithData>;

export default meta;
type Story = StoryObj<typeof meta>;

function ready(rows: DataRow[] = customersRows) {
  return { state: "ready" as const, rows, rowCount: rows.length };
}

const pra003Branch: DataBranch = {
  kind: "issue",
  issueKey: pra003.issueKey,
  title: pra003.title,
};

const pra001Branch: DataBranch = {
  kind: "issue",
  issueKey: pra001.issueKey,
  title: pra001.title,
};

/** Databases where Workspace has another Require review setting or extra tables. */
function workspaceWith(change: Partial<DatabaseSummary>): DatabaseSummary[] {
  return databases.map((database) =>
    database.name === "workspace" ? { ...database, ...change } : database,
  );
}

/** public of Workspace with a table this branch added and one it deleted. */
const pra003Databases = workspaceWith({
  schemas: workspaceDatabase.schemas.map((schema) =>
    schema.name === "public"
      ? {
          ...schema,
          tables: [
            ...schema.tables.map((table) =>
              table.name === "deals"
                ? { ...table, branchStatus: "deleted" as const }
                : table,
            ),
            {
              name: "customer_segments",
              kind: "table" as const,
              estimatedRows: 0,
              threadCount: 0,
              branchStatus: "added" as const,
            },
          ],
        }
      : schema,
  ),
});

const pra003Menu: Partial<StructuredDataMenuProps> = {
  branchSelector: { ...branchOptions, branch: pra003Branch },
  databases: pra003Databases,
};

type TableWindowProps = TableStoryProps & {
  menu?: Partial<StructuredDataMenuProps>;
  /** The tab's Toaster, for stories that show a Sonner. */
  toaster?: ReactNode;
};

/** The window with one Table tab. Choose issue opens the branch selector. */
function TableWindow({ menu, toaster, ...props }: TableWindowProps) {
  const [branchOpen, setBranchOpen] = useState(false);
  const branchSelector = menu?.branchSelector ?? originalBranchSelector;
  return (
    <StructuredDataWindow
      menu={{
        ...menu,
        branchSelector: {
          ...branchSelector,
          open: branchOpen,
          onOpenChange: setBranchOpen,
        },
      }}
    >
      <TabFrame toaster={toaster}>
        <TableStory onChooseIssue={() => setBranchOpen(true)} {...props} />
      </TabFrame>
    </StructuredDataWindow>
  );
}

/**
 * Original of Workspace, whose Require review is on by default (P-057). The
 * Alert replaces Insert row and the row checkboxes. Double-click a cell to see it blink.
 */
export const OriginalReviewRequired: Story = {
  render: () => <TableWindow editBlock="review-required" content={ready()} />,
};

/**
 * PRA-003 with local changes on this device: an added row, a deleted row, and
 * changed cells (08 DV-06). The first local change of the registration shows the DV-17 Alert.
 */
export const IssueBranchLocalChanges: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      content={ready(customersBranchRows)}
      localChanges={{
        branch: pra003Branch,
        localChangeCount: 5,
        showFirstTimeNotice: true,
      }}
    />
  ),
};

/** PRA-003 after another pull request merged a different value into row 2 (08 DV-05). */
export const IssueBranchConflicts: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      content={ready(customersBranchRows)}
      localChanges={{
        branch: pra003Branch,
        localChangeCount: 5,
        conflictCount: 1,
      }}
    />
  ),
};

/** PRA-001 has an open data pull request that adds customers, and no local changes on this device. */
export const IssueBranchPullRequest: Story = {
  render: () => (
    <TableWindow
      menu={{
        branchSelector: { ...branchOptions, branch: pra001Branch },
        databases: workspaceWith({
          schemas: workspaceDatabase.schemas.map((schema) => ({
            ...schema,
            tables: schema.tables.map((table) =>
              table.name === "customers"
                ? { ...table, branchStatus: "added" as const }
                : table,
            ),
          })),
        }),
      }}
      content={ready(
        customersRows.map((row) => ({
          ...row,
          branchStatus: "added" as const,
        })),
      )}
      localChanges={{
        branch: pra001Branch,
        localChangeCount: 0,
        pullRequest: { title: "Add the customers table" },
      }}
    />
  ),
};

const originalLocalRows = customersRows.map((row) =>
  row.key === "3"
    ? {
        ...row,
        values: { ...row.values, name: "Globex Corporation" },
        originalValues: { name: "Globex" },
      }
    : row,
);

/** Require review is off for Workspace. Original edits wait on this device until Apply changes (08 DE-14). */
export const ReviewOffApplyChanges: Story = {
  render: () => (
    <TableWindow
      menu={{
        branchSelector: {
          ...originalBranchSelector,
          originalLocalChangeCount: 1,
        },
        databases: workspaceWith({ reviewRequired: false }),
      }}
      content={ready(originalLocalRows)}
      localChanges={{
        branch: { kind: "original" },
        localChangeCount: 1,
        apply: "enabled",
      }}
    />
  ),
};

/** Review is on again while Original changes are left on this device. They must move to an issue. */
export const ReviewOnWithOriginalChanges: Story = {
  render: () => (
    <TableWindow
      menu={{
        branchSelector: {
          ...originalBranchSelector,
          originalLocalChangeCount: 1,
        },
      }}
      editBlock="review-required"
      content={ready(originalLocalRows)}
      localChanges={{
        branch: { kind: "original" },
        localChangeCount: 1,
        apply: "disabled",
      }}
    />
  ),
};

/** Anna with the local runtime disconnected: read-only with the Read only badge (08 DV-16). */
export const RuntimeDisconnected: Story = {
  render: () => (
    <TableWindow
      menu={{
        client: "runtime-disconnected",
        branchSelector: { ...originalBranchSelector },
      }}
      editBlock="runtime-disconnected"
      content={ready()}
    />
  ),
};

/** Double-clicking a cell without the local runtime shows the DV-16 Sonner (08 완료 조건 5-1). */
export const RuntimeDisconnectedCellEdit: Story = {
  render: function Render() {
    const [manager] = useState(() => createToastManager());
    return (
      <TableWindow
        menu={{
          client: "runtime-disconnected",
          branchSelector: { ...originalBranchSelector },
        }}
        editBlock="runtime-disconnected"
        content={ready()}
        toaster={<Toaster toastManager={manager} timeout={0} />}
        onRuntimeDisconnectedEdit={() =>
          manager.add({
            id: "runtime-disconnected-edit",
            title: EDIT_UNAVAILABLE_HINT,
          })
        }
      />
    );
  },
  play: async ({ canvasElement }) => {
    const cell = canvasElement.querySelector(
      '[data-row="2"][data-column="segment"]',
    );
    if (cell === null) return;
    await userEvent.dblClick(cell);
    await within(canvasElement.ownerDocument.body).findByText(
      EDIT_UNAVAILABLE_HINT,
    );
  },
};

/** Structure without the local runtime: Add column and the column menus are off (08 DV-16). */
export const RuntimeDisconnectedStructure: Story = {
  render: () => (
    <TableWindow
      menu={{
        client: "runtime-disconnected",
        branchSelector: { ...originalBranchSelector },
      }}
      editBlock="runtime-disconnected"
      initialView="structure"
      content={ready()}
    />
  ),
};

/** A member who hasn't joined Workspace, a public RDB (08 DE-13 5). */
export const NotJoined: Story = {
  render: () => (
    <TableWindow editBlock="not-member" onJoin={() => {}} content={ready()} />
  ),
};

/** sales.orders on an external RDB connected with a read-only user (08 DE-13 4). */
export const ReadOnlyConnection: Story = {
  render: () => (
    <TableWindow
      menu={{
        databases: databases.map((database) =>
          database.name === "warehouse"
            ? { ...database, readOnly: true }
            : database,
        ),
        selected: {
          kind: "table",
          database: "warehouse",
          schema: "sales",
          table: "orders",
        },
      }}
      editBlock="read-only-connection"
      databaseName="Warehouse"
      schemaName="sales"
      tableName="orders"
      columns={ordersColumns}
      content={{ ...ready(ordersRows), rowCount: 18420 }}
    />
  ),
};

/** Two rows selected on PRA-003. */
export const RowsSelected: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      content={ready(customersBranchRows)}
      localChanges={{ branch: pra003Branch, localChangeCount: 5 }}
      initialSelectedRowKeys={["5", "7"]}
    />
  ),
};

function editing(column: string, rowKey = "5"): TableWindowProps {
  return {
    menu: pra003Menu,
    content: ready(customersBranchRows),
    localChanges: { branch: pra003Branch, localChangeCount: 5 },
    initialActiveCell: { rowKey, column },
    initialEditingCell: { rowKey, column },
    grid: { referenceOptions: () => memberOptions },
  };
}

/** Text cell editor (08 DE-02). Enter records, Esc cancels. */
export const EditText: Story = {
  render: () => <TableWindow {...editing("name")} />,
};

/** An enum column edits with a Select. */
export const EditEnum: Story = {
  render: () => <TableWindow {...editing("status")} />,
};

const commitReference = fn();

/**
 * A foreign key to work_system.members edits with a Combobox of members the viewer can see.
 * Clicking a member's chip picks that row (08 DE-02).
 */
export const EditReference: Story = {
  render: () => (
    <TableWindow
      {...editing("owner_id")}
      grid={{
        referenceOptions: () => memberOptions,
        onEditCommit: commitReference,
      }}
    />
  ),
  play: async () => {
    const option = memberOptions[1];
    if (option === undefined) throw new Error("No member option");
    const chip = await within(document.body).findByText(
      option.reference.label,
      { selector: '[role="option"] [data-slot="reference-chip"] span' },
    );
    await userEvent.click(chip);
    await expect(commitReference).toHaveBeenLastCalledWith(
      expect.objectContaining({ column: "owner_id" }),
      option.value,
    );
  },
};

/**
 * The app looks up the referenced rows by the typed search (08 DE-02): rows that match
 * "an" arrived.
 */
export const EditReferenceSearch: Story = {
  render: () => (
    <TableWindow
      {...editing("owner_id")}
      grid={{
        referenceOptions: () =>
          memberOptions.filter((option) =>
            option.reference.label.toLowerCase().includes("an"),
          ),
        referenceSearch: () => ({
          query: "an",
          onQueryChange: () => {},
          state: "ready",
        }),
      }}
    />
  ),
  play: async () => {
    const popup = await within(document.body).findByRole("dialog");
    await waitFor(() => {
      const rect = popup.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(
        document.documentElement.clientWidth,
      );
    });
  },
};

/** The rows for the typed search are on the way. */
export const EditReferenceSearchLoading: Story = {
  render: () => (
    <TableWindow
      {...editing("owner_id")}
      grid={{
        referenceSearch: () => ({
          query: "an",
          onQueryChange: () => {},
          state: "loading",
        }),
      }}
    />
  ),
};

/** The lookup failed: Couldn't load rows. and Try again (P-243). */
export const EditReferenceSearchFailed: Story = {
  render: () => (
    <TableWindow
      {...editing("owner_id")}
      grid={{
        referenceSearch: () => ({
          query: "an",
          onQueryChange: () => {},
          state: "error",
          onRetry: () => {},
        }),
      }}
    />
  ),
};

/** No row matches the typed search. */
export const EditReferenceSearchEmpty: Story = {
  render: () => (
    <TableWindow
      {...editing("owner_id")}
      grid={{
        referenceOptions: () => [],
        referenceSearch: () => ({
          query: "zz",
          onQueryChange: () => {},
          state: "ready",
        }),
      }}
    />
  ),
};

const referenceQueryChange = fn();

/**
 * Esc closes the Combobox and clears the typed search, so it opens empty next time
 * like the other Comboboxes (08 DE-02).
 */
export const EditReferenceSearchClearsOnClose: Story = {
  render: function Render() {
    const [query, setQuery] = useState("");
    return (
      <TableWindow
        {...editing("owner_id")}
        grid={{
          referenceOptions: () =>
            memberOptions.filter((option) =>
              option.reference.label.toLowerCase().includes(query),
            ),
          referenceSearch: () => ({
            query,
            onQueryChange: (next) => {
              referenceQueryChange(next);
              setQuery(next);
            },
            state: "ready",
          }),
        }}
      />
    );
  },
  play: async () => {
    const body = within(document.body);
    await userEvent.type(await body.findByRole("combobox"), "an");
    await expect(referenceQueryChange).toHaveBeenLastCalledWith("an");
    await userEvent.keyboard("{Escape}");
    await expect(referenceQueryChange).toHaveBeenLastCalledWith("");
  },
};

function ordersEditing(column: string): TableWindowProps {
  return {
    menu: {
      ...pra003Menu,
      selected: {
        kind: "table",
        database: "warehouse",
        schema: "sales",
        table: "orders",
      },
    },
    databaseName: "Warehouse",
    schemaName: "sales",
    tableName: "orders",
    columns: ordersColumns,
    content: { ...ready(ordersRows), rowCount: 18420 },
    initialActiveCell: { rowKey: "18402", column },
    initialEditingCell: { rowKey: "18402", column },
  };
}

/** A boolean edits with a Switch. */
export const EditBoolean: Story = {
  render: () => <TableWindow {...ordersEditing("paid")} />,
};

/** A date edits with a Date Picker. */
export const EditDate: Story = {
  render: () => <TableWindow {...ordersEditing("ship_by")} />,
};

/** A timestamp edits with a Date Picker and the time. */
export const EditTimestamp: Story = {
  render: () => <TableWindow {...ordersEditing("ordered_at")} />,
};

/** jsonb edits in a code input. ⌘Enter saves. */
export const EditJson: Story = {
  render: () => <TableWindow {...ordersEditing("details")} />,
};

/**
 * A foreign key to a table outside work_system (08 DE-02): each row of the Combobox is
 * the id, then the Entity's representative column. A long name truncates.
 */
export const EditReferenceRows: Story = {
  render: () => {
    const props = ordersEditing("customer_id");
    return (
      <TableWindow
        {...props}
        columns={[
          ...ordersColumns.slice(0, 1),
          customerIdColumn,
          ...ordersColumns.slice(1),
        ]}
        content={{
          ...ready(
            ordersRows.map((row, index) => ({
              ...row,
              values: { ...row.values, customer_id: 1042 + (index % 4) },
            })),
          ),
          rowCount: 18420,
        }}
        grid={{ referenceOptions: () => customerOptions }}
      />
    );
  },
};

/** Save with text that isn't JSON keeps the editor open with the error (08 DE-02). */
export const EditJsonInvalid: Story = {
  render: () => <TableWindow {...ordersEditing("details")} />,
  play: async () => {
    const body = within(document.body);
    const input = await body.findByLabelText("JSON");
    await userEvent.clear(input);
    await userEvent.type(input, '{{"gift": true');
    await userEvent.click(body.getByRole("button", { name: "Save" }));
    await expect(await body.findByText("Enter valid JSON.")).toBeVisible();
  },
};

/**
 * A table whose definition the server can't compute row changes for (08 DE-13 5-1):
 * the bar, no Insert row or row checkboxes. Structure stays editable.
 */
export const UnsupportedDefinition: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      editBlock="unsupported-definition"
      content={ready(customersBranchRows)}
    />
  ),
};

/** The same table's Structure keeps Add column and the edit items. */
export const UnsupportedDefinitionStructure: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      editBlock="unsupported-definition"
      initialView="structure"
      content={ready(customersBranchRows)}
    />
  ),
};

/**
 * Row tracking the server will attach within a minute (08 DE-13 5-2): the bar, no
 * cell editing or row checkboxes. Insert row and structure stay editable.
 */
export const RowTrackingPending: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      editBlock="row-tracking-pending"
      onInsertRow={() => {}}
      content={ready(customersBranchRows)}
    />
  ),
};

/** Row tracking the server can't attach (08 DE-13 5-2). The bar names who can fix it. */
export const RowTrackingUnavailable: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      editBlock="row-tracking-unavailable"
      onInsertRow={() => {}}
      content={ready(customersBranchRows)}
    />
  ),
};

const activeFilters = [
  { id: "status", column: "status", operator: "=" as const, value: "active" },
  {
    id: "segment",
    column: "segment",
    operator: "is not null" as const,
    value: "",
  },
];

/** Two filter conditions. Rows must match both (08 DQ-02). */
export const Filter: Story = {
  render: () => (
    <TableWindow
      editBlock="review-required"
      initialFilters={activeFilters}
      content={ready(
        customersRows.filter(
          (row) =>
            row.values.status === "active" && row.values.segment !== null,
        ),
      )}
    />
  ),
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", { name: /Filter/ }),
    );
  },
};

/**
 * Show all of the Member detail opens customers limited to Jinsu Choi's rows
 * (08 EN-05). The chip removes the condition. Filters still work on top of it.
 */
export const LinkedEntity: Story = {
  render: () => {
    const rows = customersRows.filter((row) =>
      JSON.stringify(row.values.owner_id).includes("Jinsu Choi"),
    );
    return (
      <TableWindow
        editBlock="review-required"
        linkedEntity={{
          entityDisplayName: "Member",
          keyLabel: "Jinsu Choi",
          onClear: () => {},
        }}
        content={ready(rows)}
      />
    );
  },
};

/** A long display name and composite key label truncate in the tool row. */
export const LinkedEntityLongLabel: Story = {
  render: () => (
    <TableWindow
      editBlock="review-required"
      linkedEntity={{
        entityDisplayName: "Enterprise customer account",
        keyLabel: "Northwind Traders International Holdings, APAC, 2026",
        onClear: () => {},
      }}
      content={ready(customersRows.slice(0, 1))}
    />
  ),
};

/** Hidden columns. Drag a row by its handle to reorder. */
export const Columns: Story = {
  render: () => (
    <TableWindow
      editBlock="review-required"
      initialHiddenColumns={["thread_id", "notes"]}
      content={ready()}
    />
  ),
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", { name: /Columns/ }),
    );
  },
};

/** Space on a selected cell shows the whole value (08 DQ-02). */
export const FullValue: Story = {
  render: () => (
    <TableWindow
      editBlock="review-required"
      content={ready()}
      initialActiveCell={{ rowKey: "6", column: "notes" }}
    />
  ),
  play: async ({ canvasElement }) => {
    const cell = canvasElement.querySelector(
      '[data-row="6"][data-column="notes"]',
    );
    if (cell === null) return;
    await userEvent.click(cell);
    await userEvent.keyboard(" ");
  },
};

/** A cell's right-click menu: Copy, Copy link to row, and Comment on row (08 DQ-09, DC-08). */
export const RowMenu: Story = {
  render: () => (
    <TableWindow
      editBlock="review-required"
      content={ready()}
      grid={{ onCommentOnRow: () => {} }}
    />
  ),
  play: async ({ canvasElement }) => {
    const cell = canvasElement.querySelector(
      '[data-row="6"][data-column="name"]',
    );
    if (cell === null) return;
    const rect = cell.getBoundingClientRect();
    fireEvent.contextMenu(cell, {
      clientX: rect.left + 24,
      clientY: rect.top + rect.height / 2,
    });
  },
};

/** An empty table on PRA-003, where the member can insert. */
export const NoRows: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      content={ready([])}
      localChanges={{ branch: pra003Branch, localChangeCount: 5 }}
    />
  ),
};

export const NoMatchingRows: Story = {
  render: () => (
    <TableWindow
      editBlock="review-required"
      initialFilters={[
        { id: "name", column: "name", operator: "contains", value: "Zenith" },
      ]}
      content={ready([])}
    />
  ),
};

export const Loading: Story = {
  render: () => (
    <TableWindow editBlock="review-required" content={{ state: "loading" }} />
  ),
};

export const DeletedTable: Story = {
  render: () => <TableWindow content={{ state: "deleted" }} />,
};

export const LoadError: Story = {
  render: () => (
    <TableWindow
      editBlock="review-required"
      content={{
        state: "error",
        message: "Couldn't load table rows.",
        onRetry: fn(),
      }}
    />
  ),
};

/** 02 P-09 for an address the viewer can't open. */
export const NoAccess: Story = {
  render: () => <TableWindow content={{ state: "no-access" }} />,
};

/** work_system.members (08 완료 조건 1-2): Product data is read-only, without Choose issue. */
export const WorkSystemMembers: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={[
        channelTab,
        workspaceTab,
        { ...customersTab, id: "members", title: "members" },
      ]}
      activeTabId="members"
      menu={{
        selected: {
          kind: "table",
          database: "workspace",
          schema: "work_system",
          table: "members",
        },
      }}
    >
      <TabFrame>
        <TableStory
          schemaName="work_system"
          tableName="members"
          columns={membersColumns}
          editBlock="product-data"
          content={ready(membersRows)}
        />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** A view is read-only (08 DE-13 3). */
export const View: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      kind="view"
      editBlock="view"
      tableName="active_customers"
      columns={activeCustomersColumns}
      content={ready(
        customersRows.filter((row) => row.values.status === "active"),
      )}
      structure={{
        indexes: [],
        constraints: [],
        definition: activeCustomersDefinition,
      }}
    />
  ),
};

/**
 * A table without a primary key on PRA-003: the structure can change, the rows
 * can't. Double-click a cell to see why (08 DE-03).
 */
export const TableWithoutPrimaryKey: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      columns={customersColumns.map(
        ({ primaryKey: _primaryKey, ...column }) => column,
      )}
      content={ready()}
      localChanges={{ branch: pra003Branch, localChangeCount: 5 }}
    />
  ),
  play: async ({ canvasElement }) => {
    const cell = canvasElement.querySelector(
      '[data-row="1"][data-column="name"]',
    );
    if (cell !== null) fireEvent.doubleClick(cell);
  },
};

/** Row 3 has no key the server can identify it by (08 DE-03). */
const unidentifiableRowGrid: TableStoryProps["grid"] = {
  canEditRow: (key) => key !== "3",
  rowEditHint: (key) => (key === "3" ? unidentifiableRowHint : undefined),
};

async function doubleClickUnidentifiableRow(canvasElement: HTMLElement) {
  const cell = canvasElement.querySelector(
    '[data-row="3"][data-column="name"]',
  );
  if (cell !== null) fireEvent.doubleClick(cell);
  await expect(
    await within(canvasElement.ownerDocument.body).findByText(
      unidentifiableRowHint,
    ),
  ).toBeVisible();
}

/**
 * Row 3 on PRA-003 can't be identified (no primary key or UNIQUE value). Its
 * checkbox is off with the reason, and double-clicking a cell shows it (08 DE-03).
 */
export const UnidentifiableRow: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      content={ready(customersBranchRows)}
      localChanges={{ branch: pra003Branch, localChangeCount: 5 }}
      grid={unidentifiableRowGrid}
    />
  ),
  play: async ({ canvasElement }) =>
    doubleClickUnidentifiableRow(canvasElement),
};

/** The same row in the left tab of a split view, 710px wide. */
export const UnidentifiableRowSplit: Story = {
  render: () => (
    <StructuredDataWindow
      menu={pra003Menu}
      tabs={[
        channelTab,
        { ...customersTab, split: publicSchemaTab },
        ordersTab,
      ]}
    >
      <TabFrame>
        <TableStory
          content={ready(customersBranchRows)}
          localChanges={{ branch: pra003Branch, localChangeCount: 5 }}
          grid={unidentifiableRowGrid}
        />
      </TabFrame>
      <TabFrame>{publicSchema("wide")}</TabFrame>
    </StructuredDataWindow>
  ),
  play: async ({ canvasElement }) =>
    doubleClickUnidentifiableRow(canvasElement),
};

/** The same row in a floating tab, 480px wide. */
export const UnidentifiableRowFloating: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={[channelTab, workspaceTab, publicSchemaTab]}
      activeTabId={publicSchemaTab.id}
      menu={pra003Menu}
      floating={
        <FloatingTabDialog title="customers" header={<CustomersNarrowHeader />}>
          <TableStory
            layout="narrow"
            content={ready(customersBranchRows)}
            localChanges={{ branch: pra003Branch, localChangeCount: 5 }}
            grid={unidentifiableRowGrid}
          />
        </FloatingTabDialog>
      }
    >
      <TabFrame>{publicSchema("wide")}</TabFrame>
    </StructuredDataWindow>
  ),
};

/** Structure on PRA-003, where Add column and the row menus show. */
export const Structure: Story = {
  render: () => (
    <TableWindow
      menu={pra003Menu}
      initialView="structure"
      content={ready(customersBranchRows)}
      localChanges={{ branch: pra003Branch, localChangeCount: 5 }}
    />
  ),
};

/** Structure on Original with Require review on: no Add column and no edit items. */
export const StructureReviewRequired: Story = {
  render: () => (
    <TableWindow
      editBlock="review-required"
      initialView="structure"
      content={ready()}
    />
  ),
};

/** A view's Structure shows its definition. */
export const StructureView: Story = {
  render: () => (
    <TableWindow
      editBlock="view"
      initialView="structure"
      kind="view"
      tableName="active_customers"
      columns={activeCustomersColumns}
      content={ready()}
      structure={{
        indexes: [],
        constraints: [],
        definition: activeCustomersDefinition,
      }}
    />
  ),
};

/**
 * Copying the definition failed (P-257). The button shows the X icon for two seconds and
 * gives the reason on hover and to screen readers.
 */
export const StructureViewCopyFailed: Story = {
  render: StructureView.render,
  play: async ({ canvasElement }) => {
    const { navigator } = window;
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new Error("Write permission denied.")),
      },
    });
    try {
      const canvas = within(canvasElement);
      await userEvent.click(canvas.getByRole("button", { name: "Copy" }));
      const button = await canvas.findByRole("button", {
        name: "Couldn't copy",
      });
      await expect(button).toHaveAttribute(
        "title",
        "Couldn't copy the code. Select the text and copy it.",
      );
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  },
};

function publicSchema(layout: "wide" | "narrow"): ReactNode {
  const publicTables = workspaceDatabase.schemas[0]?.tables ?? [];
  return (
    <SchemaScreen
      size={layout === "wide" ? "standard" : "floating"}
      databaseName="Workspace"
      header={
        layout === "wide" ? (
          <SchemaTabHeader
            layout="wide"
            databaseName="Workspace"
            schemaName="public"
            commentCount={3}
            editBlock="review-required"
          />
        ) : undefined
      }
      editBlock="review-required"
      content={{ state: "ready", tables: publicTables }}
    />
  );
}

/** Split view: customers on PRA-003 at 710px beside public. */
export const SplitView: Story = {
  render: () => (
    <StructuredDataWindow
      menu={pra003Menu}
      tabs={[
        channelTab,
        { ...customersTab, split: publicSchemaTab },
        ordersTab,
      ]}
    >
      <TabFrame>
        <TableStory
          content={ready(customersBranchRows)}
          localChanges={{ branch: pra003Branch, localChangeCount: 5 }}
        />
      </TabFrame>
      <TabFrame>{publicSchema("wide")}</TabFrame>
    </StructuredDataWindow>
  ),
};

/** customers in a floating tab without the local runtime: the Read only badge at 480px (08 DV-16). */
export const RuntimeDisconnectedFloating: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={[channelTab, workspaceTab, publicSchemaTab]}
      activeTabId={publicSchemaTab.id}
      menu={{
        client: "runtime-disconnected",
        selected: { kind: "schema", database: "workspace", schema: "public" },
      }}
      floating={
        <FloatingTabDialog title="customers" header={<CustomersNarrowHeader />}>
          <TableStory
            layout="narrow"
            editBlock="runtime-disconnected"
            content={ready()}
          />
        </FloatingTabDialog>
      }
    >
      <TabFrame>{publicSchema("wide")}</TabFrame>
    </StructuredDataWindow>
  ),
};

/** customers in a floating tab, 480px wide, over the public tab. */
export const FloatingTab: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={[channelTab, workspaceTab, publicSchemaTab]}
      activeTabId={publicSchemaTab.id}
      menu={{
        selected: { kind: "schema", database: "workspace", schema: "public" },
      }}
      floating={
        <FloatingTabDialog title="customers" header={<CustomersNarrowHeader />}>
          <TableStory
            layout="narrow"
            editBlock="review-required"
            content={ready()}
          />
        </FloatingTabDialog>
      }
    >
      <TabFrame>{publicSchema("wide")}</TabFrame>
    </StructuredDataWindow>
  ),
};
