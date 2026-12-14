import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  databases,
  replicaDatabase,
  warehouseDatabase,
  workspaceDatabase,
} from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import type { DatabaseSummary } from "@work-system/ui/patterns/structured-data/structured-data-types";
import { channelTab } from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import { DatabaseIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import { DatabaseScreen, type DatabaseScreenContent } from "./database-screen";
import { SchemaScreen, type SchemaScreenProps } from "./schema-screen";
import {
  customersTab,
  originalBranchSelector,
  publicSchemaTab,
  StructuredDataWindow,
  workspaceTab,
} from "./structured-data.fixtures";
import {
  DatabaseTabHeader,
  SchemaTabHeader,
} from "./structured-data-tab-headers";

// 08 Structured Data의 RDB 탭과 Schema 탭.

const meta = {
  title: "Screens/Structured Data/Database and schema",
  component: DatabaseScreen,
  parameters: { layout: "fullscreen" },
  args: { content: { state: "loading" } },
} satisfies Meta<typeof DatabaseScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

function tabOf(database: DatabaseSummary): ShellTab {
  return {
    id: `data-${database.name}`,
    title: database.displayName,
    icon: <DatabaseIcon />,
  };
}

function DatabaseWindow({
  database,
  content = { state: "ready", database },
  databaseList = databases,
}: {
  database: DatabaseSummary;
  content?: DatabaseScreenContent;
  databaseList?: DatabaseSummary[];
}) {
  const tab = tabOf(database);
  return (
    <StructuredDataWindow
      tabs={[channelTab, tab, customersTab]}
      activeTabId={tab.id}
      menu={{
        databases: databaseList,
        selected: { kind: "database", database: database.name },
      }}
    >
      <TabFrame>
        <DatabaseScreen
          header={
            <DatabaseTabHeader
              layout="wide"
              displayName={database.displayName}
              commentCount={4}
              memberCount={database.visibility === "public" ? 36 : 5}
              canDisconnect={database.source.kind !== "built-in"}
            />
          }
          onJoin={fn()}
          onOpenSchema={fn()}
          content={content}
        />
      </TabFrame>
    </StructuredDataWindow>
  );
}

/** Workspace, the built-in RDB. Require review is on, so there is no Review off badge. */
export const Database: Story = {
  render: () => <DatabaseWindow database={workspaceDatabase} />,
};

/** Warehouse, a private external RDB whose Require review is off. */
export const DatabaseReviewOff: Story = {
  render: () => {
    const warehouse = { ...warehouseDatabase, reviewRequired: false };
    return (
      <DatabaseWindow
        database={warehouse}
        databaseList={[workspaceDatabase, warehouse, replicaDatabase]}
      />
    );
  },
};

/** A public RDB the viewer hasn't joined (08 RDB 탭의 참여 막대). */
export const DatabaseNotJoined: Story = {
  render: () => (
    <DatabaseWindow database={{ ...workspaceDatabase, joined: false }} />
  ),
};

/** An external RDB the server can't reach, connected with a read-only user. */
export const DatabaseUnavailable: Story = {
  render: () => <DatabaseWindow database={replicaDatabase} />,
};

export const DatabaseLoading: Story = {
  render: () => (
    <DatabaseWindow
      database={workspaceDatabase}
      content={{ state: "loading" }}
    />
  ),
};

/** The schema list didn't load (08 화면의 공통 상태). */
export const DatabaseLoadError: Story = {
  render: () => (
    <DatabaseWindow
      database={workspaceDatabase}
      content={{
        state: "error",
        message: "Couldn't load schemas.",
        onRetry: fn(),
      }}
    />
  ),
};

/** The more menu of an external RDB for its Admin. */
export const DatabaseMoreMenu: Story = {
  render: () => <DatabaseWindow database={warehouseDatabase} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", { name: "More" }),
    );
  },
};

const publicTables = workspaceDatabase.schemas[0]?.tables ?? [];

function SchemaWindow({
  layout = "wide",
  ...props
}: Partial<SchemaScreenProps> & { layout?: "wide" | "floating" }) {
  const [branchOpen, setBranchOpen] = useState(false);
  const chooseIssue = () => setBranchOpen(true);
  const schema = (
    <SchemaScreen
      size={layout === "wide" ? "standard" : "floating"}
      databaseName="Workspace"
      onChooseIssue={chooseIssue}
      header={
        layout === "wide" ? (
          <SchemaTabHeader
            layout="wide"
            databaseName="Workspace"
            schemaName="public"
            commentCount={3}
            editBlock={props.editBlock}
            onChooseIssue={chooseIssue}
          />
        ) : undefined
      }
      content={{ state: "ready", tables: publicTables }}
      {...props}
    />
  );
  return (
    <StructuredDataWindow
      tabs={[channelTab, workspaceTab, publicSchemaTab]}
      activeTabId={layout === "wide" ? publicSchemaTab.id : workspaceTab.id}
      menu={{
        client:
          props.editBlock === "runtime-disconnected"
            ? "runtime-disconnected"
            : "desktop",
        selected: { kind: "schema", database: "workspace", schema: "public" },
        branchSelector: {
          ...originalBranchSelector,
          open: branchOpen,
          onOpenChange: setBranchOpen,
        },
      }}
      floating={
        layout === "floating" ? (
          <FloatingTabDialog
            title="public"
            header={
              <SchemaTabHeader
                layout="narrow"
                databaseName="Workspace"
                schemaName="public"
                commentCount={3}
              />
            }
          >
            {schema}
          </FloatingTabDialog>
        ) : undefined
      }
    >
      <TabFrame>{layout === "wide" ? schema : <WorkspaceScreen />}</TabFrame>
    </StructuredDataWindow>
  );
}

function WorkspaceScreen(): ReactNode {
  return (
    <DatabaseScreen
      header={
        <DatabaseTabHeader
          layout="wide"
          displayName="Workspace"
          commentCount={4}
          memberCount={36}
          canDisconnect={false}
        />
      }
      content={{ state: "ready", database: workspaceDatabase }}
    />
  );
}

/** public of Workspace on Original. */
export const Schema: Story = {
  render: () => <SchemaWindow editBlock="review-required" />,
};

/**
 * On Original with Require review on, Rename… and Delete schema… are disabled.
 * New table stays enabled and opens the Choose issue Dialog (DE-13 6, P-240).
 */
export const SchemaMoreMenuReviewRequired: Story = {
  render: () => <SchemaWindow editBlock="review-required" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", { name: "More" }),
    );
  },
};

/** Without the local runtime, New table, Rename…, and Delete… are off (08 DE-13 1, DV-16). */
export const SchemaMoreMenuRuntimeDisconnected: Story = {
  render: () => <SchemaWindow editBlock="runtime-disconnected" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", { name: "More" }),
    );
  },
};

/** An empty schema on an issue branch, where the member can add a table. */
export const SchemaEmpty: Story = {
  render: () => (
    <SchemaWindow onNewTable={fn()} content={{ state: "ready", tables: [] }} />
  ),
};

export const SchemaLoading: Story = {
  render: () => <SchemaWindow content={{ state: "loading" }} />,
};

export const SchemaLoadError: Story = {
  render: () => (
    <SchemaWindow
      content={{
        state: "error",
        message: "Couldn't load tables.",
        onRetry: fn(),
      }}
    />
  ),
};

/** The schema was deleted outside this tab (08 화면의 공통 상태). */
export const SchemaDeleted: Story = {
  render: () => <SchemaWindow content={{ state: "deleted" }} />,
};

/**
 * An empty schema on Original with Require review on. New table opens the
 * Choose issue Dialog, and Choose issue opens the branch list (DE-13 6, P-240).
 */
export const SchemaEmptyReviewRequired: Story = {
  render: () => (
    <SchemaWindow
      editBlock="review-required"
      content={{ state: "ready", tables: [] }}
    />
  ),
  play: async ({ canvasElement }) => {
    const screen = canvasElement.querySelector<HTMLElement>(
      '[data-slot="schema-screen"]',
    );
    if (screen === null) return;
    await userEvent.click(
      await within(screen).findByRole("button", { name: "New table" }),
    );
  },
};

/** Workspace and public side by side at 710px each. */
export const SplitView: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={[channelTab, { ...workspaceTab, split: publicSchemaTab }]}
      activeTabId={workspaceTab.id}
      menu={{ selected: { kind: "database", database: "workspace" } }}
    >
      <TabFrame>
        <WorkspaceScreen />
      </TabFrame>
      <TabFrame>
        <SchemaScreen
          databaseName="Workspace"
          header={
            <SchemaTabHeader
              layout="wide"
              databaseName="Workspace"
              schemaName="public"
              commentCount={3}
            />
          }
          content={{ state: "ready", tables: publicTables }}
        />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** public in a floating tab, 480px wide. */
export const SchemaFloatingTab: Story = {
  render: () => <SchemaWindow layout="floating" editBlock="review-required" />,
};

export const CatalogSummary: Story = {
  render: () => (
    <DatabaseScreen
      joinPending
      onJoin={fn()}
      content={{
        state: "ready",
        database: {
          ...workspaceDatabase,
          joined: false,
          serverVersion: undefined,
          schemas: [
            { name: "public", tableCount: 0 },
            {
              name: "work_system",
              locked: true,
              tableCount: 3,
              threadCount: 0,
            },
          ],
        },
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("button", { name: "Join database" }),
    ).toBeDisabled();
    await expect(canvas.getByText("0 tables")).toBeVisible();
    await expect(canvas.getByText("3 tables")).toBeVisible();
  },
};

export const CatalogCounts: Story = {
  render: () => (
    <SchemaWindow
      content={{
        state: "ready",
        tables: [
          { name: "unmeasured", kind: "table", estimatedRows: null },
          {
            name: "empty_table",
            kind: "table",
            estimatedRows: 0,
            threadCount: 0,
          },
          { name: "members", kind: "view", exactRows: 2 },
        ],
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("~0 rows")).toBeVisible();
    await expect(canvas.getByText("2 rows")).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "unmeasured" }),
    ).toBeNull();
  },
};
/**
 * Workspace on PRA-003, which renamed payments to billing and deleted marketing
 * (P-282). The deleted schema stays with Deleted.
 */
export const DatabaseIssueBranch: Story = {
  render: () => (
    <DatabaseWindow
      database={workspaceDatabase}
      content={{
        state: "ready",
        database: {
          ...workspaceDatabase,
          schemas: [
            ...workspaceDatabase.schemas.slice(0, 1),
            {
              name: "billing",
              branchStatus: "renamed",
              previousName: "payments",
              tableCount: 2,
            },
            { name: "marketing", branchStatus: "deleted", tableCount: 2 },
            ...workspaceDatabase.schemas.slice(1),
          ],
        },
      }}
    />
  ),
};

/** public on PRA-003, which renamed customers to clients (P-282). */
export const SchemaRenamedTable: Story = {
  render: () => (
    <SchemaWindow
      content={{
        state: "ready",
        tables: publicTables.map((table) =>
          table.name === "customers"
            ? {
                ...table,
                name: "clients",
                branchStatus: "renamed" as const,
                previousName: "customers",
              }
            : table,
        ),
      }}
    />
  ),
};
