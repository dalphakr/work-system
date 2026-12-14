import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  conversations,
  selfChat,
} from "@work-system/ui/patterns/dm/dm.fixtures";
import { DmMenu } from "@work-system/ui/patterns/dm/dm-menu";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { NewTabScreen } from "@work-system/ui/shell/new-tab-screen";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  discussionTab,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  noticeTab,
  pinnedApps,
  StoryWindow,
  threadTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import {
  FloatingTabList,
  HorizontalTabList,
  VerticalTabList,
} from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { PlusIcon } from "lucide-react";
import { expect, within } from "storybook/test";

import { UnreadBadge, UnreadDot } from "./unread-badge";

// Unread marks of 05 UR-06 in the sidebar, the App List, and the tab lists.

const meta = {
  title: "Patterns/Unread/Indicators",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** Secondary for an unread count, Default for mentions and DM notifications, a dot without a count. */
export const Badges: Story = {
  render: () => (
    <div className="flex items-center gap-4 bg-sidebar p-6">
      <UnreadBadge count={3} />
      <UnreadBadge count={12} emphasized />
      <UnreadBadge count={120} emphasized />
      <UnreadDot />
    </div>
  ),
};

/**
 * DM notifications on the DM button, unread channels without notifications as
 * a dot on Home, bell-dot for unread notifications, and a dot on the workspace
 * button for another workspace (02 A-13).
 */
export const SidebarWithUnread: Story = {
  render: () => (
    <StoryWindow>
      <div className="h-full w-75 bg-sidebar">
        <Sidebar
          selectedAppId="dm"
          pinnedApps={pinnedApps}
          account={account}
          workspace={workspace}
          notificationsUnread
          otherWorkspacesUnread
          appUnread={{ home: { unread: true }, dm: { count: 3 } }}
        >
          <DmMenu
            content={{ state: "ready", selfChat, conversations }}
            selectedId="dm-anna"
          />
        </Sidebar>
      </div>
    </StoryWindow>
  ),
};

/** Home with channel notifications. Nothing unread anywhere else: bell. */
export const SidebarHomeCount: Story = {
  render: () => (
    <StoryWindow>
      <div className="h-full w-75 bg-sidebar">
        <Sidebar
          selectedAppId="home"
          pinnedApps={pinnedApps}
          account={account}
          workspace={workspace}
          notificationsUnread={false}
          appUnread={{ home: { count: 128 } }}
        >
          <HomeMenu
            {...homeMenu}
            selected={{ kind: "channel", channelId: "project-a-discussion" }}
          />
        </Sidebar>
      </div>
    </StoryWindow>
  ),
};

/** One reply in a followed thread while its tab is in the background (05 UR-05–07). */
export const FollowedThreadReply: Story = {
  render: () => (
    <StoryWindow>
      <AppShell
        sidebar={
          <Sidebar
            selectedAppId="home"
            account={account}
            workspace={workspace}
            pinnedApps={pinnedApps}
            appUnread={{ home: { count: 1 } }}
            notificationsUnread
            otherWorkspacesUnread
          >
            <HomeMenu {...homeMenu} threadsUnreadCount={1} />
          </Sidebar>
        }
        tabs={[
          discussionTab,
          { ...threadTab, unread: true },
          { id: "new-tab", title: "New tab", icon: <PlusIcon /> },
        ]}
        activeTabId="new-tab"
        floatingTabs={[]}
      >
        <TabFrame>
          <NewTabScreen
            query=""
            recent={[threadTab, discussionTab]}
            channels={[discussionTab]}
          />
        </TabFrame>
      </AppShell>
    </StoryWindow>
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Home, 1 unread" }),
    ).toBeVisible();
    const menu = within(canvas.getByRole("navigation", { name: "Home" }));
    const threads = menu.getByRole("button", { name: /^Threads/ });
    await expect(within(threads).getByLabelText("1 unread")).toHaveTextContent(
      "1",
    );
    await expect(
      canvas.getByRole("button", { name: "Notifications, unread" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", {
        name: /Client requested dashboard redesign.*unread/,
      }),
    ).not.toHaveAttribute("aria-current");
  },
};

/**
 * Tabs whose frames aren't visible show a dot in place of the close button.
 * Pointing at the tab shows the close button again. A split tab marks each pane.
 */
export const Tabs: Story = {
  render: () => (
    <div className="flex flex-col gap-6 bg-sidebar p-4">
      <HorizontalTabList
        tabs={[
          discussionTab,
          { ...channelTab, unread: true },
          { ...noticeTab, split: { ...threadTab, unread: true } },
          { ...myIssuesTab, unread: true, preview: true },
        ]}
        activeTabId={discussionTab.id}
      />
      <div className="w-75">
        <VerticalTabList
          tabs={[discussionTab, { ...channelTab, unread: true }, myIssuesTab]}
          activeTabId={discussionTab.id}
        />
      </div>
      <FloatingTabList
        tabs={[
          { ...threadTab, unread: true },
          exampleFloatingTabs[1] ?? threadTab,
        ]}
      />
    </div>
  ),
};
