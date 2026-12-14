import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar, TAB_LIST_APP_ID } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  discussionTab,
  exampleFloatingTabs,
  homeMenu,
  laterMenuTab,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  threadsMenuTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { type ShellTab, VerticalTabList } from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";

// The tab list right after opening Threads from the sidebar, under each tab
// opening setting (P-038). The settings screen itself belongs to another session.

const meta = {
  title: "Shell/Tab Opening",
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

const previewThreadsTab: ShellTab = { ...threadsMenuTab, preview: true };

/** Preview tab (default). Menus open in one reused preview tab, shown with an italic title. */
export const PreviewTab: Story = {
  render: () => (
    <OpeningShell tabs={[channelTab, myIssuesTab, previewThreadsTab]} />
  ),
};

/** Preview tab with the tab list in the sidebar. */
export const PreviewTabVertical: Story = {
  render: () => (
    <OpeningShell
      tabList="vertical"
      tabs={[channelTab, myIssuesTab, previewThreadsTab]}
    />
  ),
};

/** Open in the current tab. The focused tab moves to Threads, and ⌘-click opens a new tab. */
export const CurrentTab: Story = {
  render: () => <OpeningShell tabs={[threadsMenuTab, myIssuesTab]} />,
};

/** A tab for each menu. Every menu opens in its own tab. */
export const TabPerMenu: Story = {
  render: () => (
    <OpeningShell
      tabs={[
        channelTab,
        discussionTab,
        laterMenuTab,
        myIssuesTab,
        threadsMenuTab,
      ]}
    />
  ),
};

function OpeningShell({
  tabs,
  tabList = "horizontal",
}: {
  tabs: ShellTab[];
  tabList?: "horizontal" | "vertical";
}) {
  const vertical = tabList === "vertical";
  return (
    <AppShell
      tabList={tabList}
      sidebar={
        <Sidebar
          selectedAppId={vertical ? TAB_LIST_APP_ID : "home"}
          showTabListButton={vertical}
          pinnedApps={pinnedApps}
          account={account}
          workspace={workspace}
        >
          {vertical ? (
            <VerticalTabList tabs={tabs} activeTabId={threadsMenuTab.id} />
          ) : (
            <HomeMenu {...homeMenu} selected={{ kind: "threads" }} />
          )}
        </Sidebar>
      }
      tabs={tabs}
      activeTabId={threadsMenuTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        <TabHeader
          layout="wide"
          path={[]}
          current={{ label: threadsMenuTab.title, icon: threadsMenuTab.icon }}
        />
      </TabFrame>
    </AppShell>
  );
}
