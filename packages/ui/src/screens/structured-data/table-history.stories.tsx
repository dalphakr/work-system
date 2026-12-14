import type { Meta, StoryObj } from "@storybook/react-vite";
import { DataDiff } from "@work-system/ui/patterns/structured-data/data-diff";
import {
  customersDiffColumns,
  customersDiffRows,
  customersTarget,
} from "@work-system/ui/patterns/structured-data/data-diff.fixtures";
import { customersRows } from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import { EDIT_UNAVAILABLE_HINT } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { DrawerTab, TabFrame } from "@work-system/ui/shell/tab-frame";
import { StructuredDataWindow, TableStory } from "./structured-data.fixtures";
import {
  DataHistoryItem,
  TableHistory,
  type TableHistoryProps,
  TableHistoryTabHeader,
} from "./table-history";

const meta = {
  title: "Screens/Structured Data/History",
  component: TableHistory,
  parameters: { layout: "fullscreen" },
  args: { state: "ready" },
} satisfies Meta<typeof TableHistory>;

export default meta;
type Story = StoryObj<typeof meta>;

// The merged rows without the conflict, which the merge resolved.
const mergedRows = customersDiffRows.map(({ conflict, ...row }) => row);
const noop = () => {};

function HistoryItems({ revertDisabledHint }: { revertDisabledHint?: string }) {
  const revert = revertDisabledHint === undefined ? () => undefined : undefined;
  return (
    <>
      <DataHistoryItem
        entry={{
          id: "merge-pra-003",
          actor: jinsu,
          kind: "merged",
          pullRequestTitle: "Add enterprise segment to customers",
          timestamp: "2 hours ago",
          counts: { added: 1, modified: 3, deleted: 1 },
        }}
        defaultOpen
        onRevert={revert}
        revertDisabledHint={revertDisabledHint}
      >
        <DataDiff
          target={{ ...customersTarget, conflict: false }}
          columns={customersDiffColumns}
          rows={mergedRows}
        />
      </DataHistoryItem>
      <DataHistoryItem
        entry={{
          id: "merge-dot",
          actor: {
            name: "Dot",
            cloudAgent: { service: "ChatGPT Dot", connectedBy: "Anna" },
          },
          kind: "merged",
          pullRequestTitle: "Close out stale leads",
          allowedBy: "James",
          timestamp: "1 hour ago",
          counts: { added: 0, modified: 4, deleted: 0 },
        }}
        onRevert={revert}
        revertDisabledHint={revertDisabledHint}
      />
      <DataHistoryItem
        entry={{
          id: "apply-anna",
          actor: anna,
          kind: "applied",
          changeCount: 3,
          agentName: "Claude Code",
          timestamp: "Yesterday",
          counts: { added: 0, modified: 3, deleted: 0 },
        }}
        onRevert={revert}
        revertDisabledHint={revertDisabledHint}
      />
      <DataHistoryItem
        entry={{
          id: "apply-james",
          actor: james,
          kind: "applied",
          changeCount: 1,
          timestamp: "3 days ago",
          counts: { added: 1, modified: 0, deleted: 0 },
        }}
        onRevert={revert}
        revertDisabledHint={revertDisabledHint}
      />
    </>
  );
}

/** History opens as a Drawer tab over the customers table (08 DH-02). */
function HistoryWindow({
  state,
  runtimeDisconnected = false,
}: {
  state: TableHistoryProps["state"];
  /** The app isn't connected to its local runtime: the table is read-only and Revert is off (08 DV-16). */
  runtimeDisconnected?: boolean;
}) {
  return (
    <StructuredDataWindow
      menu={{
        client: runtimeDisconnected ? "runtime-disconnected" : "desktop",
      }}
    >
      <TabFrame>
        <TableStory
          editBlock={runtimeDisconnected ? "runtime-disconnected" : undefined}
          content={{
            state: "ready",
            rows: customersRows,
            rowCount: customersRows.length,
          }}
        />
        <DrawerTab
          title="customers | History"
          header={<TableHistoryTabHeader tableName="customers" />}
        >
          <TableHistory
            state={state}
            hasMore={state === "ready"}
            onRetry={noop}
          >
            <HistoryItems
              revertDisabledHint={
                runtimeDisconnected ? EDIT_UNAVAILABLE_HINT : undefined
              }
            />
          </TableHistory>
        </DrawerTab>
      </TabFrame>
    </StructuredDataWindow>
  );
}

/** The latest entries first. The first one is open to its data diff. */
export const Ready: Story = {
  render: () => <HistoryWindow state="ready" />,
};

/** Revert needs the local runtime (08 DH-03). */
export const RuntimeDisconnected: Story = {
  render: () => <HistoryWindow state="ready" runtimeDisconnected />,
};

export const Loading: Story = {
  render: () => <HistoryWindow state="loading" />,
};

export const Empty: Story = {
  render: () => <HistoryWindow state="empty" />,
};

export const LoadError: Story = {
  render: () => <HistoryWindow state="error" />,
};
