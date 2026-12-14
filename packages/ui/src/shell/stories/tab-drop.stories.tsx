import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppShell, type AppShellProps } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar, TAB_LIST_APP_ID } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  specFileTab,
  threadsMenuTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { VerticalTabList } from "@work-system/ui/shell/tab";
import {
  DrawerTab,
  TabFrame,
  type TabFrameProps,
} from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { FileTextIcon, HashIcon } from "lucide-react";

// Where a dragged tab or frame would land (02 S-66, S-68). The tab manager passes the
// place under the pointer; the dragged tab itself follows the pointer and isn't drawn here.

const meta = {
  title: "Shell/Tab Drop",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <StoryWindow>
        <Story />
      </StoryWindow>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const tabs = [channelTab, myIssuesTab, threadsMenuTab];

/** Between tabs of the main tab list: a line where the tab goes. */
export const TabList: Story = {
  render: () => <DropShell drop={{ target: "tabList", index: 2 }} />,
};

/** The right half of the Tab Area: the frame becomes the right frame of a split. */
export const AreaRight: Story = {
  render: () => <DropShell drop={{ target: "area", side: "second" }} />,
};

export const AreaLeft: Story = {
  render: () => <DropShell drop={{ target: "area", side: "first" }} />,
};

/** The floating tab list: the frame becomes a floating tab there. */
export const FloatingTabList: Story = {
  render: () => <DropShell drop={{ target: "floatingTabList", index: 1 }} />,
};

/** While a frame is dragged, the right 32px of the main frame marks the Drawer place. */
export const DrawerEdge: Story = {
  render: () => <DropShell drawerDrop="edge" />,
};

/** On the edge: the Drawer's real place and width. */
export const Drawer: Story = {
  render: () => <DropShell drawerDrop="drawer" />,
};

/** On the edge of a frame with a Drawer: the open Drawer moves to a main tab. */
export const DrawerReplace: Story = {
  render: () => <DropShell drawerDrop="replace" withDrawer />,
};

/** The tab list in the sidebar: a line where the tab goes. */
export const VerticalTabListDrop: Story = {
  name: "Vertical Tab List",
  render: () => (
    <AppShell
      tabList="vertical"
      sidebar={
        <Sidebar
          selectedAppId={TAB_LIST_APP_ID}
          showTabListButton
          pinnedApps={pinnedApps}
          account={account}
          workspace={workspace}
        >
          <VerticalTabList
            tabs={tabs}
            activeTabId={channelTab.id}
            dropIndex={1}
          />
        </Sidebar>
      }
      tabs={tabs}
      activeTabId={channelTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <ChannelFrame />
    </AppShell>
  ),
};

function DropShell({
  drop,
  drawerDrop,
  withDrawer = false,
}: {
  drop?: AppShellProps["drop"];
  drawerDrop?: TabFrameProps["drawerDrop"];
  withDrawer?: boolean;
}) {
  return (
    <AppShell
      sidebar={
        <Sidebar
          selectedAppId="home"
          pinnedApps={pinnedApps}
          account={account}
          workspace={workspace}
        >
          <HomeMenu
            {...homeMenu}
            selected={{ kind: "channel", channelId: "project-a-chat" }}
          />
        </Sidebar>
      }
      tabs={tabs}
      activeTabId={channelTab.id}
      floatingTabs={exampleFloatingTabs}
      drop={drop}
    >
      <ChannelFrame drawerDrop={drawerDrop} withDrawer={withDrawer} />
    </AppShell>
  );
}

function ChannelFrame({
  drawerDrop,
  withDrawer = false,
}: {
  drawerDrop?: TabFrameProps["drawerDrop"];
  withDrawer?: boolean;
}) {
  return (
    <TabFrame drawerDrop={drawerDrop}>
      <TabHeader
        layout="wide"
        path={["Project A"]}
        current={{ label: "잡담", icon: <HashIcon /> }}
      />
      {withDrawer && (
        <DrawerTab
          title={specFileTab.title}
          header={
            <TabHeader
              layout="drawer"
              path={["Project A", "docs"]}
              current={{ label: "spec.md", icon: <FileTextIcon /> }}
            />
          }
        />
      )}
    </TabFrame>
  );
}
