import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import {
  warehouseDatabase,
  workspaceDatabase,
} from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import type { DatabaseSummary } from "@work-system/ui/patterns/structured-data/structured-data-types";
import { channelTab } from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import { SettingsIcon } from "lucide-react";
import { useState } from "react";
import {
  type ConnectionValues,
  TurnOffReviewAlertContent,
} from "./database-dialogs";
import {
  DatabaseSettingsScreen,
  type DatabaseSettingsScreenProps,
  DatabaseSettingsTabHeader,
} from "./database-settings-screen";
import { StructuredDataWindow, workspaceTab } from "./structured-data.fixtures";

// 08 Structured Data의 Database settings와 Require review.

const meta = {
  title: "Screens/Structured Data/Database settings",
  component: DatabaseSettingsScreen,
  parameters: { layout: "fullscreen" },
  args: {
    database: workspaceDatabase,
    canManage: true,
    canDisconnect: false,
    draftDisplayName: "Workspace",
    memberCount: 36,
  },
} satisfies Meta<typeof DatabaseSettingsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

function settingsTab(database: DatabaseSummary): ShellTab {
  return {
    id: `data-${database.name}-settings`,
    title: `${database.displayName} settings`,
    icon: <SettingsIcon />,
  };
}

const warehouseConnection: ConnectionValues = {
  connectionString: "",
  host: "warehouse.example.com",
  port: "5432",
  database: "warehouse",
  user: "work_system",
  password: "password",
  sslMode: "require",
};

type SettingsStoryProps = Partial<DatabaseSettingsScreenProps> & {
  database: DatabaseSummary;
  turningOffReview?: boolean;
};

function SettingsWindow({
  database,
  turningOffReview = false,
  ...props
}: SettingsStoryProps) {
  const [draft, setDraft] = useState(database.displayName);
  const [connection, setConnection] = useState(warehouseConnection);
  const tab = settingsTab(database);
  return (
    <StructuredDataWindow
      tabs={[channelTab, workspaceTab, tab]}
      activeTabId={tab.id}
      menu={{ selected: { kind: "database", database: database.name } }}
    >
      <TabFrame>
        <DatabaseSettingsScreen
          header={
            <DatabaseSettingsTabHeader
              layout="wide"
              databaseName={database.displayName}
            />
          }
          database={database}
          canManage
          canDisconnect={database.source.kind === "postgres"}
          draftDisplayName={draft}
          onDraftDisplayNameChange={setDraft}
          memberCount={database.visibility === "public" ? 36 : 3}
          connection={{
            values: connection,
            onValuesChange: setConnection,
            test: { state: "idle" },
          }}
          schemas={[
            { name: "public", selected: false },
            { name: "sales", selected: true },
            { name: "marketing", selected: false },
          ]}
          {...props}
        />
      </TabFrame>
      <AlertDialog open={turningOffReview}>
        <TurnOffReviewAlertContent databaseName={database.displayName} />
      </AlertDialog>
    </StructuredDataWindow>
  );
}

/** Workspace for its Owner. Require review is on by default (P-057). */
export const BuiltIn: Story = {
  render: () => <SettingsWindow database={workspaceDatabase} />,
};

/** Turning review off asks first. */
export const TurnOffReview: Story = {
  render: () => (
    <SettingsWindow database={workspaceDatabase} turningOffReview />
  ),
};

/** Review is off: the Amber Alert above the section. */
export const ReviewOff: Story = {
  render: () => (
    <SettingsWindow
      database={{ ...workspaceDatabase, reviewRequired: false }}
    />
  ),
};

/** A Member reads the settings as text, without Connection (08 Database settings). */
export const MemberReadOnly: Story = {
  render: () => (
    <SettingsWindow
      database={warehouseDatabase}
      canManage={false}
      canDisconnect={false}
    />
  ),
};

/** Warehouse for its Owner: Connection, Schemas, and Danger zone. */
export const External: Story = {
  render: () => <SettingsWindow database={warehouseDatabase} />,
};

/** Test connection passed. */
export const ExternalTested: Story = {
  render: function Render() {
    const [connection, setConnection] = useState(warehouseConnection);
    return (
      <SettingsWindow
        database={warehouseDatabase}
        connection={{
          values: connection,
          onValuesChange: setConnection,
          test: {
            state: "connected",
            version: "16.4",
            canWrite: false,
            schemas: [],
          },
        }}
      />
    );
  },
};

/** Workspace settings in a floating tab, 480px wide. */
export const FloatingTab: Story = {
  render: function Render() {
    const [draft, setDraft] = useState("Workspace");
    return (
      <StructuredDataWindow
        floating={
          <FloatingTabDialog
            title="Workspace settings"
            header={
              <DatabaseSettingsTabHeader
                layout="narrow"
                databaseName="Workspace"
              />
            }
          >
            <DatabaseSettingsScreen
              database={workspaceDatabase}
              canManage
              canDisconnect={false}
              draftDisplayName={draft}
              onDraftDisplayNameChange={setDraft}
              memberCount={36}
            />
          </FloatingTabDialog>
        }
      >
        <TabFrame>
          <div />
        </TabFrame>
      </StructuredDataWindow>
    );
  },
};
