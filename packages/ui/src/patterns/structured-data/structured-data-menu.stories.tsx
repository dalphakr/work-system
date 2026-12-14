import type { Meta, StoryObj } from "@storybook/react-vite";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { useState } from "react";
import { fireEvent, userEvent, within } from "storybook/test";
import {
  branchOptions,
  databases,
  pra001,
  pra003,
  prb010,
  replicaDatabase,
  warehouseDatabase,
  workspaceDatabase,
} from "./structured-data.fixtures";
import {
  StructuredDataMenu,
  type StructuredDataMenuProps,
} from "./structured-data-menu";
import type {
  DatabaseSchema,
  DatabaseSummary,
  SchemaTable,
} from "./structured-data-types";

/** Opens the right-click menu where a pointer would click on the row's name. */
async function rightClick(canvasElement: HTMLElement, name: string) {
  const label = await within(canvasElement).findByText(name);
  const rect = label.getBoundingClientRect();
  fireEvent.contextMenu(label, {
    clientX: rect.left + 24,
    clientY: rect.top + rect.height / 2,
  });
}

async function clickButton(canvasElement: HTMLElement, name: RegExp | string) {
  await userEvent.click(
    await within(canvasElement).findByRole("button", { name }),
  );
}

// 08 Structured Data 사이드바 메뉴 and 브랜치 선택, rebuilt by P-240.

const meta = {
  title: "Patterns/Structured Data/Menu",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <StoryWindow>
        <div className="h-full w-75 bg-sidebar">
          <Story />
        </div>
      </StoryWindow>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function DataSidebar(props: Partial<StructuredDataMenuProps>) {
  const [search, setSearch] = useState("");
  return (
    <Sidebar
      selectedAppId="structured-data"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    >
      <StructuredDataMenu
        client="desktop"
        state="ready"
        databases={databases}
        canConnectDatabase
        schemaEdits={{ rename: true, delete: true }}
        selected={{
          kind: "table",
          database: "workspace",
          schema: "public",
          table: "customers",
        }}
        {...props}
        branchSelector={{
          branch: { kind: "original" },
          ...branchOptions,
          search,
          onSearchChange: setSearch,
          ...props.branchSelector,
        }}
      />
    </Sidebar>
  );
}

const pra003Branch = {
  kind: "issue" as const,
  issueKey: pra003.issueKey,
  title: pra003.title,
};

function table(name: string, extra: Partial<SchemaTable> = {}): SchemaTable {
  return { name, kind: "table", estimatedRows: 0, threadCount: 0, ...extra };
}

function withSchemas(
  database: DatabaseSummary,
  schemas: DatabaseSchema[],
): DatabaseSummary {
  return { ...database, schemas };
}

const publicSchema = workspaceDatabase.schemas[0] as DatabaseSchema;

/** Original for an Owner on the desktop app. Workspace's public schema with customers open. */
export const Original: Story = { render: () => <DataSidebar /> };

/**
 * PRA-003 with local changes on this device. The branch added customer_segments
 * and deleted deals.
 */
export const IssueBranch: Story = {
  render: () => (
    <DataSidebar
      branchSelector={{ ...branchOptions, branch: pra003Branch }}
      databases={[
        withSchemas(workspaceDatabase, [
          {
            ...publicSchema,
            tables: [
              publicSchema.tables[0] as SchemaTable,
              table("customer_segments", { branchStatus: "added" }),
              ...publicSchema.tables
                .slice(1)
                .map((item) =>
                  item.name === "deals"
                    ? { ...item, branchStatus: "deleted" as const }
                    : item,
                ),
            ],
          },
          ...workspaceDatabase.schemas.slice(1),
        ]),
        warehouseDatabase,
        replicaDatabase,
      ]}
    />
  ),
};

/**
 * Schemas and tables PRA-003 renamed and deleted (P-282): billing was payments and
 * clients was customers, each with Renamed and the original name in its Tooltip. The
 * deleted marketing schema stays with Deleted, and so do its tables.
 */
const renamedAndDeletedDatabases = [
  withSchemas(workspaceDatabase, [
    {
      ...publicSchema,
      tables: [
        publicSchema.tables[0] as SchemaTable,
        table("clients", {
          branchStatus: "renamed",
          previousName: "customers",
        }),
        ...publicSchema.tables.slice(2),
      ],
    },
    {
      name: "billing",
      branchStatus: "renamed",
      previousName: "payments",
      tables: [table("invoices"), table("refunds")],
    },
    {
      name: "marketing",
      branchStatus: "deleted",
      tables: [
        table("campaigns", { branchStatus: "deleted" }),
        table("leads", { branchStatus: "deleted" }),
      ],
    },
    ...workspaceDatabase.schemas.slice(1),
  ]),
  warehouseDatabase,
  replicaDatabase,
];

/** A table renamed on the branch is listed by its new name with Renamed (P-282). */
export const IssueBranchRenamedTable: Story = {
  render: () => (
    <DataSidebar
      branchSelector={{ ...branchOptions, branch: pra003Branch }}
      databases={renamedAndDeletedDatabases}
      selected={{
        kind: "table",
        database: "workspace",
        schema: "public",
        table: "clients",
      }}
    />
  ),
};

/** The schema selector lists the renamed and the deleted schema with their Badges. */
export const IssueBranchSchemaSelector: Story = {
  ...IssueBranchRenamedTable,
  play: ({ canvasElement }) => clickButton(canvasElement, /^Schema: /),
};

/** The deleted marketing schema chosen: Deleted on the selector and on each table. */
export const IssueBranchDeletedSchema: Story = {
  render: () => (
    <DataSidebar
      branchSelector={{ ...branchOptions, branch: pra003Branch }}
      databases={renamedAndDeletedDatabases}
      selected={{ kind: "schema", database: "workspace", schema: "marketing" }}
    />
  ),
};

/** The database selector: the RDBs with their state, then Connect database. */
export const DatabaseSelectorOpen: Story = {
  render: () => <DataSidebar />,
  play: ({ canvasElement }) => clickButton(canvasElement, /^Database: /),
};

/** The schema selector: the schemas, work_system last, then New schema…. */
export const SchemaSelectorOpen: Story = {
  render: () => <DataSidebar />,
  play: ({ canvasElement }) => clickButton(canvasElement, /^Schema: /),
};

/** On Original with Require review on, the schema's Rename… and Delete schema… are disabled. */
export const SchemaMoreMenu: Story = {
  render: () => <DataSidebar />,
  play: ({ canvasElement }) => clickButton(canvasElement, "More for public"),
};

/** On an issue branch, public still can't be renamed or deleted. */
export const SchemaMoreMenuPublic: Story = {
  render: () => (
    <DataSidebar branchSelector={{ ...branchOptions, branch: pra003Branch }} />
  ),
  play: ({ canvasElement }) => clickButton(canvasElement, "More for public"),
};

/** The app can't change the structure yet (DB-15). Structure edits are disabled with its reason. */
export const StructureEditHint: Story = {
  render: () => (
    <DataSidebar
      branchSelector={{ ...branchOptions, branch: pra003Branch }}
      databases={[
        {
          ...workspaceDatabase,
          structureEditHint:
            "Database roles are required to run SQL or change the schema.",
        },
        warehouseDatabase,
      ]}
    />
  ),
};

/** The app hides Entities, Metrics, schema Comments, and the schema edits it can't offer yet. */
export const AppLimits: Story = {
  render: () => (
    <DataSidebar
      database="warehouse"
      hiddenPlaces={["entities", "metrics"]}
      schemaEdits={{}}
      schemaComments={false}
      selected={undefined}
    />
  ),
  play: ({ canvasElement }) => clickButton(canvasElement, "More for sales"),
};

/**
 * DE-13 6. New table stays enabled on Original with Require review on and
 * opens this Dialog. Choose issue opens the branch list.
 */
export const ChooseIssue: Story = {
  render: () => <DataSidebar />,
  play: ({ canvasElement }) => clickButton(canvasElement, "New table"),
};

/** The branch list on the desktop app (08 DV-10). */
export const BranchList: Story = {
  render: () => (
    <DataSidebar branchSelector={{ ...branchOptions, branch: pra003Branch }} />
  ),
  play: ({ canvasElement }) => clickButton(canvasElement, /PRA-003/),
};

/** Without the local runtime the list has Original and open pull requests only (08 DV-10, DV-16). */
export const BranchListRuntimeDisconnected: Story = {
  render: () => <DataSidebar client="runtime-disconnected" />,
  play: ({ canvasElement }) => clickButton(canvasElement, /Original/),
};

const noIssues = {
  branch: { kind: "original" as const },
  localChanges: [],
  openPullRequests: [],
  currentIssues: [],
  onOpenProjects: () => {},
};

/** A new workspace without projects, for someone who can change Require review. */
export const BranchListNoIssues: Story = {
  render: () => (
    <DataSidebar
      branchSelector={{ ...noIssues, onOpenDatabaseSettings: () => {} }}
    />
  ),
  play: ({ canvasElement }) => clickButton(canvasElement, /Original/),
};

/** The same list for a member who can't change Require review. */
export const BranchListNoIssuesMember: Story = {
  render: () => <DataSidebar branchSelector={noIssues} />,
  play: ({ canvasElement }) => clickButton(canvasElement, /Original/),
};

/**
 * Without search text the Issues group shows up to 10 open issues the viewer can see,
 * most recently updated first, without the issues the groups above show (P-268).
 */
export const BranchListRecentIssues: Story = {
  render: () => (
    <DataSidebar
      branchSelector={{
        ...noIssues,
        searchResults: [
          prb010,
          {
            issueKey: "PRA-1012",
            title:
              "Backfill the billing history of customers who moved between workspaces before the October migration",
          },
          pra001,
        ],
      }}
    />
  ),
  play: ({ canvasElement }) => clickButton(canvasElement, /Original/),
};

/** The Issues group while it loads. No issues yet waits for the list. */
export const BranchListIssuesLoading: Story = {
  render: () => (
    <DataSidebar branchSelector={{ ...noIssues, issuesState: "loading" }} />
  ),
  play: ({ canvasElement }) => clickButton(canvasElement, /Original/),
};

/** The Issues group couldn't load (P-243 one-line error). */
export const BranchListIssuesError: Story = {
  render: () => (
    <DataSidebar
      branchSelector={{
        ...noIssues,
        issuesState: "error",
        onRetryIssues: () => {},
      }}
    />
  ),
  play: ({ canvasElement }) => clickButton(canvasElement, /Original/),
};

/** DE-13 1. Without the local runtime New table and New schema… are disabled. */
export const RuntimeDisconnected: Story = {
  render: () => <DataSidebar client="runtime-disconnected" />,
};

/** DE-13 2. work_system is read-only. */
export const WorkSystemLocked: Story = {
  render: () => <DataSidebar schema="work_system" selected={undefined} />,
};

/** DE-13 3. A view is read-only in its tab. The Tables group stays the same. */
export const ViewSelected: Story = {
  render: () => (
    <DataSidebar
      selected={{
        kind: "table",
        database: "workspace",
        schema: "public",
        table: "active_customers",
      }}
    />
  ),
};

/** DE-13 4. A connection with a user that can only read. */
export const ReadOnlyConnection: Story = {
  render: () => (
    <DataSidebar
      database="analytics_replica"
      databases={[
        workspaceDatabase,
        warehouseDatabase,
        { ...replicaDatabase, unavailable: false },
      ]}
    />
  ),
};

/** DE-13 5. A public RDB the viewer hasn't joined shows Join database. */
export const NotMember: Story = {
  render: () => (
    <DataSidebar
      databases={[{ ...workspaceDatabase, joined: false }, warehouseDatabase]}
    />
  ),
};

/** Require review off: New table opens the create Dialog on Original (DE-14). */
export const ReviewOff: Story = {
  render: () => (
    <DataSidebar
      canConnectDatabase={false}
      databases={[
        { ...workspaceDatabase, reviewRequired: false },
        warehouseDatabase,
      ]}
    />
  ),
};

/** An external RDB the server can't reach (DX-06). */
export const Unreachable: Story = {
  render: () => <DataSidebar database="analytics_replica" />,
};

/** Warehouse's structure couldn't be read. */
export const SchemasFailed: Story = {
  render: () => (
    <DataSidebar
      database="warehouse"
      databases={[
        workspaceDatabase,
        { ...warehouseDatabase, schemasFailed: true, schemas: [] },
        replicaDatabase,
      ]}
    />
  ),
};

export const SchemasLoading: Story = {
  render: () => <DataSidebar schemasState="loading" />,
};

export const TablesLoading: Story = {
  render: () => <DataSidebar tablesState="loading" />,
};

export const TablesError: Story = {
  render: () => <DataSidebar tablesState="error" />,
};

/** A database with public only, and no tables yet. */
export const EmptySchema: Story = {
  render: () => (
    <DataSidebar
      selected={undefined}
      databases={[
        withSchemas({ ...workspaceDatabase, reviewRequired: false }, [
          { name: "public", tables: [] },
        ]),
      ]}
    />
  ),
};

const manyTables: SchemaTable[] = Array.from({ length: 320 }, (_, index) =>
  table(
    ["events", "orders", "sessions", "invoices"][index % 4] +
      "_" +
      String(2001 + Math.floor(index / 4)),
  ),
).sort((left, right) => left.name.localeCompare(right.name));

const manyTablesDatabase = withSchemas(warehouseDatabase, [
  { name: "sales", tables: manyTables },
]);

/** 320 tables. Only the list scrolls. */
export const ManyTables: Story = {
  render: () => (
    <DataSidebar
      database="warehouse"
      selected={undefined}
      databases={[workspaceDatabase, manyTablesDatabase]}
    />
  ),
};

/** Search tables… narrows the list. */
export const ManyTablesSearch: Story = {
  render: () => (
    <DataSidebar
      database="warehouse"
      selected={undefined}
      databases={[workspaceDatabase, manyTablesDatabase]}
    />
  ),
  play: async ({ canvasElement }) => {
    await userEvent.type(
      await within(canvasElement).findByRole("textbox", {
        name: "Search tables",
      }),
      "invoices_20",
    );
  },
};

export const NoTablesFound: Story = {
  render: () => <DataSidebar />,
  play: async ({ canvasElement }) => {
    await userEvent.type(
      await within(canvasElement).findByRole("textbox", {
        name: "Search tables",
      }),
      "refunds",
    );
  },
};

/** 40 schemas: the selector searches them. */
export const ManySchemas: Story = {
  render: () => (
    <DataSidebar
      database="warehouse"
      selected={undefined}
      databases={[
        workspaceDatabase,
        withSchemas(
          warehouseDatabase,
          Array.from({ length: 40 }, (_, index) => ({
            name: index === 0 ? "sales" : "tenant_" + String(index + 100),
            tables: [table("accounts"), table("orders")],
          })),
        ),
      ]}
    />
  ),
  play: ({ canvasElement }) => clickButton(canvasElement, /^Schema: /),
};

/** Long database, schema, and table names truncate on one line. */
export const LongNames: Story = {
  render: () => {
    const longTable = "customer_lifetime_value_by_acquisition_channel_monthly";
    return (
      <DataSidebar
        database="marketing"
        selected={{
          kind: "table",
          database: "marketing",
          schema: "marketing_attribution_reporting_2026",
          table: longTable,
        }}
        databases={[
          workspaceDatabase,
          {
            ...warehouseDatabase,
            name: "marketing",
            displayName:
              "Marketing analytics warehouse (production read replica)",
            reviewRequired: false,
            schemas: [
              {
                name: "marketing_attribution_reporting_2026",
                tables: [
                  table(longTable, { branchStatus: "added" }),
                  table("campaign_touchpoints_with_utm_parameters_normalized"),
                ],
              },
            ],
          },
        ]}
      />
    );
  },
};

export const Loading: Story = {
  render: () => <DataSidebar state="loading" />,
};

export const LoadError: Story = {
  render: () => <DataSidebar state="error" />,
};

/** No database the viewer can see. Owners and Admins get Connect database. */
export const NoDatabases: Story = {
  render: () => <DataSidebar databases={[]} />,
};

/** S-91 items, then Open in SQL editor, Comments, and Copy name. */
export const TableMenu: Story = {
  render: () => <DataSidebar />,
  play: ({ canvasElement }) => rightClick(canvasElement, "customers"),
};
