import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Composer,
  type ComposerRowAnchor,
} from "@work-system/ui/patterns/composer/composer";
import {
  DataChannelBody,
  type DataChannelContent,
  DataChannelHeader,
  DataChannelJoinBar,
  type DataChannelTarget,
  RowThreadLabel,
} from "@work-system/ui/patterns/structured-data/data-channel";
import { customersRows } from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { channelTab } from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import {
  DrawerTab,
  FloatingTabDialog,
  TabFrame,
} from "@work-system/ui/shell/tab-frame";
import { MessageCircleIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import {
  customersTab,
  StructuredDataWindow,
  TableStory,
  workspaceTab,
} from "./structured-data.fixtures";

// 08 Structured Data의 채널(DC). Comments on a Table, Schema, RDB, or Metric View
// opens its channel as a side Drawer tab (DC-06), like the file comments of 06.

const meta = {
  title: "Screens/Structured Data/Channels",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const customersChannel: DataChannelTarget = {
  kind: "table",
  database: "Workspace",
  schema: "public",
  table: "customers",
};

function customerThreads(size: ThreadSize, rowOnly = false) {
  return (
    <>
      <ThreadRow
        size={size}
        author={anna}
        timestamp="2 hours ago"
        actions={
          <ThreadActions
            context="channel"
            replies={{ count: 2, people: [jinsu, james] }}
          />
        }
      >
        <ThreadBody>
          <RowThreadLabel table="customers" primaryKey="1" />
          <p>
            Northwind wants SSO before they sign. Who owns the security review?
          </p>
        </ThreadBody>
      </ThreadRow>
      {!rowOnly && (
        <ThreadRow
          size={size}
          author={james}
          timestamp="Yesterday"
          actions={<ThreadActions context="channel" />}
        >
          <ThreadBody>
            <p>
              Can we add a segment column so the weekly report can split by
              company size?
            </p>
          </ThreadBody>
        </ThreadRow>
      )}
      <ThreadRow
        size={size}
        author={jinsu}
        timestamp="Nov 18"
        actions={<ThreadActions context="channel" />}
      >
        <ThreadBody>
          <RowThreadLabel table="customers" primaryKey="1" />
          <p>Sent the updated DPA. Waiting for their legal team.</p>
        </ThreadBody>
      </ThreadRow>
      {!rowOnly && (
        <ThreadRow
          size={size}
          author={anna}
          timestamp="Nov 12"
          actions={<ThreadActions context="channel" />}
        >
          <ThreadBody>
            <RowThreadLabel table="customers" primaryKey="14" rowDeleted />
            <p>
              Duplicate of Acme Corporation. I'll merge the notes into row 2.
            </p>
          </ThreadBody>
        </ThreadRow>
      )}
    </>
  );
}

/**
 * The composer of every data channel: Issue and PR are off with the 08 DC-04
 * reason, and a row thread's composer shows the row it pins to (DC-08).
 */
function channelComposer(
  size: "standard" | "floating",
  options: {
    targetName?: string;
    rowAnchor?: ComposerRowAnchor;
    inputText?: string;
    state?: "default" | "focus";
  } = {},
) {
  return (
    <Composer
      size={size}
      placeholder={`Comment on ${options.targetName ?? "customers"}`}
      contextBar={{ context: "data-channel" }}
      rowAnchor={options.rowAnchor}
      inputText={options.inputText}
      state={options.state}
    />
  );
}

/** A row thread draft. The x unpins the row and keeps what was written. */
function RowThreadComposer() {
  const [pinned, setPinned] = useState(true);
  return channelComposer("floating", {
    inputText: "They asked for a separate invoice per warehouse.",
    rowAnchor: pinned
      ? {
          table: "customers",
          primaryKey: "1",
          onRemove: () => setPinned(false),
        }
      : undefined,
  });
}

/** customers with its channel in the side Drawer. */
function DrawerWindow({
  content,
  footer,
  deletedMessage,
  rowFilter,
}: {
  content: DataChannelContent;
  footer?: ReactNode;
  deletedMessage?: string;
  rowFilter?: { primaryKey: string };
}) {
  return (
    <StructuredDataWindow>
      <TabFrame>
        <TableStory
          editBlock="review-required"
          content={{
            state: "ready",
            rows: customersRows,
            rowCount: customersRows.length,
          }}
        />
        <DrawerTab
          title="customers | Comments"
          header={
            <DataChannelHeader layout="drawer" target={customersChannel} />
          }
          footer={footer ?? channelComposer("floating")}
        >
          <DataChannelBody
            size="floating"
            targetName="customers"
            content={content}
            deletedMessage={deletedMessage}
            rowFilter={rowFilter}
          />
        </DrawerTab>
      </TabFrame>
    </StructuredDataWindow>
  );
}

/** Comments on the Table tab opens the channel in the Drawer (08 DC-06). Row threads show their row (DC-08). */
export const TableChannelInDrawer: Story = {
  render: () => (
    <DrawerWindow
      content={{ state: "ready", threads: customerThreads("floating") }}
    />
  ),
};

/** The row's thread count opens the channel filtered to that row. The composer pins the new thread to it (08 DC-08). */
export const RowThreads: Story = {
  render: () => (
    <DrawerWindow
      content={{ state: "ready", threads: customerThreads("floating", true) }}
      rowFilter={{ primaryKey: "1" }}
      footer={<RowThreadComposer />}
    />
  ),
};

/** The x unpins the row. The draft stays and the thread posts to the whole table. */
export const RowAnchorRemoved: Story = {
  render: RowThreads.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Remove row anchor" }),
    );
    await expect(
      canvasElement.querySelector('[data-slot="composer-row-anchor"]'),
    ).toBeNull();
    await expect(
      canvas.getByText("They asked for a separate invoice per warehouse."),
    ).toBeVisible();
  },
};

/** Issue and PR are off in a data channel, with the reason in a Tooltip (08 DC-04). */
export const IssueAndPullRequestOff: Story = {
  render: () => (
    <DrawerWindow
      content={{ state: "ready", threads: customerThreads("floating") }}
      footer={channelComposer("floating", { state: "focus" })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("tab", { name: "PR" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    const issue = canvas.getByRole("tab", { name: "Issue" });
    await expect(issue).toHaveAttribute("aria-disabled", "true");
    await userEvent.hover(issue);
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole("tooltip"),
    ).toHaveTextContent(
      "Issues belong to a project. Share this thread to a project channel to make it an issue.",
    );
  },
};

export const Empty: Story = {
  render: () => <DrawerWindow content={{ state: "empty" }} />,
};

export const Loading: Story = {
  render: () => <DrawerWindow content={{ state: "loading" }} />,
};

export const LoadError: Story = {
  render: () => <DrawerWindow content={{ state: "error" }} />,
};

/** A member who hasn't joined Workspace reads the channel and sees the join bar. */
export const NotJoined: Story = {
  render: () => (
    <DrawerWindow
      content={{ state: "ready", threads: customerThreads("floating") }}
      footer={<DataChannelJoinBar databaseName="Workspace" />}
    />
  ),
};

/** The table was deleted. Its channel and threads stay (08 DC-05). */
export const TableDeleted: Story = {
  render: () => (
    <DrawerWindow
      content={{ state: "ready", threads: customerThreads("floating") }}
      deletedMessage="This table no longer exists in Workspace."
    />
  ),
};

const customersCommentsTab: ShellTab = {
  id: "customers-comments",
  title: "customers | Comments",
  icon: <MessageCircleIcon />,
};

/** Expanded into a main tab: the wide header with the more menu. */
export const MainTab: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={[channelTab, customersTab, customersCommentsTab]}
      activeTabId={customersCommentsTab.id}
    >
      <TabFrame>
        <DataChannelHeader layout="wide" target={customersChannel} />
        <DataChannelBody
          targetName="customers"
          content={{ state: "ready", threads: customerThreads("standard") }}
        />
        {channelComposer("standard")}
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** The RDB channel, the top of the hierarchy (08 DC-02). */
export const DatabaseChannel: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={[
        channelTab,
        workspaceTab,
        {
          ...customersCommentsTab,
          id: "workspace-comments",
          title: "Workspace | Comments",
        },
      ]}
      activeTabId="workspace-comments"
      menu={{ selected: { kind: "database", database: "workspace" } }}
    >
      <TabFrame>
        <DataChannelHeader
          layout="wide"
          target={{ kind: "rdb", database: "Workspace" }}
        />
        <DataChannelBody
          targetName="Workspace"
          content={{
            state: "ready",
            threads: (
              <ThreadRow
                size="standard"
                author={jinsu}
                timestamp="1 day ago"
                actions={<ThreadActions context="channel" />}
              >
                <ThreadBody>
                  <p>
                    Review is on for Workspace. Edit tables on an issue branch
                    and open a pull request.
                  </p>
                </ThreadBody>
              </ThreadRow>
            ),
          }}
        />
        {channelComposer("standard", { targetName: "Workspace" })}
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** A Schema channel (08 DC-02). */
export const SchemaChannel: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={[
        channelTab,
        workspaceTab,
        {
          ...customersCommentsTab,
          id: "public-comments",
          title: "public | Comments",
        },
      ]}
      activeTabId="public-comments"
      menu={{
        selected: { kind: "schema", database: "workspace", schema: "public" },
      }}
    >
      <TabFrame>
        <DataChannelHeader
          layout="wide"
          target={{ kind: "schema", database: "Workspace", schema: "public" }}
        />
        <DataChannelBody
          targetName="public"
          content={{
            state: "ready",
            threads: (
              <ThreadRow
                size="standard"
                author={james}
                timestamp="3 hours ago"
                actions={<ThreadActions context="channel" />}
              >
                <ThreadBody>
                  <p>
                    Let's keep sales tables in public until the warehouse import
                    is done.
                  </p>
                </ThreadBody>
              </ThreadRow>
            ),
          }}
        />
        {channelComposer("standard", { targetName: "public" })}
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** A Metric View channel (08 DC-02). */
export const MetricViewChannel: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={[
        channelTab,
        workspaceTab,
        {
          ...customersCommentsTab,
          id: "revenue-comments",
          title: "revenue | Comments",
        },
      ]}
      activeTabId="revenue-comments"
      menu={{ selected: { kind: "metrics", database: "warehouse" } }}
    >
      <TabFrame>
        <DataChannelHeader
          layout="wide"
          target={{
            kind: "metric_view",
            database: "Warehouse",
            metricView: "revenue",
          }}
        />
        <DataChannelBody targetName="revenue" content={{ state: "empty" }} />
        {channelComposer("standard", { targetName: "revenue" })}
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** A Table channel in a floating tab, 480px wide. */
export const FloatingTab: Story = {
  render: () => (
    <StructuredDataWindow
      floating={
        <FloatingTabDialog
          title="customers | Comments"
          header={
            <DataChannelHeader layout="narrow" target={customersChannel} />
          }
          footer={channelComposer("floating")}
        >
          <DataChannelBody
            size="floating"
            targetName="customers"
            content={{ state: "ready", threads: customerThreads("floating") }}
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
  ),
};
