import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { WorkspaceMenuContent } from "@work-system/ui/patterns/account/workspace-menu";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import {
  Sidebar,
  type SidebarLayout,
  TAB_LIST_APP_ID,
} from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  discussionTab,
  homeMenu,
  laterMenuTab,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  splitChannelTab,
  threadTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { VerticalTabList } from "@work-system/ui/shell/tab";
import { expect, fn } from "storybook/test";

// Reproduces the Sidebar component (node 295:14339).

/** Back entries of the focused frame, nearest first (02 S-22 shows up to 10). */
const backEntries = [threadTab, discussionTab, myIssuesTab, laterMenuTab];

const meta = {
  title: "Shell/Sidebar",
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

/** Content=Base */
export const Base: Story = {
  render: () => (
    <Sidebar
      selectedAppId="home"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    />
  ),
};

/** Content=Home */
export const Home: Story = {
  render: () => (
    <Sidebar
      selectedAppId="home"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    >
      <HomeMenu
        {...homeMenu}
        selected={{ kind: "channel", channelId: "project-a-discussion" }}
      />
    </Sidebar>
  ),
};

/** Reproduces the long registration name from the two-account unread check. */
export const LongWorkspaceName: StoryObj<{
  name: string;
  layout: SidebarLayout;
  otherWorkspacesUnread: boolean;
  notificationsUnread: boolean;
  onOpenNotifications: () => void;
  onOpenSearch: () => void;
}> = {
  args: {
    name: "Preview workspace",
    layout: "landscape",
    otherWorkspacesUnread: true,
    notificationsUnread: true,
    onOpenNotifications: fn(),
    onOpenSearch: fn(),
  },
  argTypes: {
    layout: { control: "radio", options: ["landscape", "portrait"] },
  },
  render: ({ name, ...args }) => (
    <Sidebar
      {...args}
      selectedAppId="home"
      pinnedApps={pinnedApps}
      account={account}
      workspace={{ name }}
      appUnread={{ home: { count: 1 } }}
      workspaceMenu={
        <WorkspaceMenuContent
          workspaceName={name}
          serverAddress="work.example.com"
          canManage
        />
      }
    >
      <HomeMenu {...homeMenu} />
    </Sidebar>
  ),
  play: async ({ canvas, args, userEvent }) => {
    const name = canvas.getByText(args.name, { exact: true });
    await expect(name).toHaveStyle({ textOverflow: "ellipsis" });
    const registration = name.closest("button");
    const notifications = canvas.getByRole("button", {
      name: /^Notifications/,
    });
    const search = canvas.getByRole("button", { name: "Search" });
    const header = search.closest("[data-slot='menu-header']");
    if (!registration || !header)
      throw new Error("Missing workspace menu header");
    await expect(registration).toHaveAccessibleName(args.name);
    if (args.name === "Preview workspace") {
      await expect(
        registration.querySelector('[data-slot="avatar-fallback"]'),
      ).toHaveTextContent("P");
    }
    if (args.otherWorkspacesUnread) {
      const dot = canvas.getByRole("img", {
        name: "Unread in another workspace",
      });
      await expect(
        registration.querySelector('[data-slot="avatar"]'),
      ).toContainElement(dot);
      await expect(registration).toHaveAccessibleDescription(
        "Unread in another workspace",
      );
    }
    const { left, right } = header.getBoundingClientRect();
    for (const button of [registration, notifications, search]) {
      const box = button.getBoundingClientRect();
      await expect(box.left).toBeGreaterThanOrEqual(left);
      await expect(box.right).toBeLessThanOrEqual(right);
      await expect(
        button.contains(
          button.ownerDocument.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          ),
        ),
      ).toBe(true);
    }
    await userEvent.click(notifications);
    await userEvent.click(search);
    await expect(args.onOpenNotifications).toHaveBeenCalled();
    await expect(args.onOpenSearch).toHaveBeenCalled();
  },
};

/** Another app selected, with a pinned custom app. */
export const PinnedAppSelected: Story = {
  render: () => (
    <Sidebar
      selectedAppId="slides"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    />
  ),
};

/** Layout=Landscape, Content=Tabs (node 295:13716) */
export const LandscapeTabs: Story = {
  render: () => (
    <Sidebar
      selectedAppId={TAB_LIST_APP_ID}
      showTabListButton
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    >
      <VerticalTabList
        tabs={[channelTab, myIssuesTab]}
        activeTabId={channelTab.id}
      />
    </Sidebar>
  ),
};

/** Layout=Portrait, Content=Base (node 295:13754). Capture at 1080×1890. */
export const PortraitBase: Story = {
  render: () => (
    <Sidebar
      layout="portrait"
      selectedAppId="home"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    />
  ),
};

/** Layout=Portrait, Content=Tabs (node 295:13799). Capture at 1080×1890. */
export const PortraitTabs: Story = {
  render: () => (
    <Sidebar
      layout="portrait"
      selectedAppId={TAB_LIST_APP_ID}
      showTabListButton
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    >
      <VerticalTabList
        tabs={[splitChannelTab, myIssuesTab]}
        activeTabId={channelTab.id}
      />
    </Sidebar>
  ),
};

/** Flow 1 (02 S-03): entry points without screens are disabled and show the Tooltip Coming soon. */
export const ComingSoon: Story = {
  render: () => (
    <Sidebar
      selectedAppId="home"
      pinnedApps={pinnedApps}
      disabledAppIds={["dm", "project-files"]}
      disabledHeaderButtons={["notifications", "search"]}
      canGoBack={false}
      canGoForward={false}
      account={account}
      workspace={workspace}
    >
      <HomeMenu
        {...homeMenu}
        selected={{ kind: "channel", channelId: "project-a-discussion" }}
      />
    </Sidebar>
  ),
};

/** renderBackButton wraps the Back button with the menu of back entries (02 S-22), open here. */
export const BackEntriesMenu: Story = {
  render: () => (
    <Sidebar
      selectedAppId="home"
      pinnedApps={pinnedApps}
      canGoForward={false}
      account={account}
      workspace={workspace}
      renderBackButton={(button) => (
        <DropdownMenu defaultOpen modal={false}>
          <DropdownMenuTrigger render={button} />
          <DropdownMenuContent align="start" className="w-56">
            {backEntries.map((entry) => (
              <DropdownMenuItem key={entry.id}>
                {entry.icon}
                <span className="truncate">{entry.title}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    >
      <HomeMenu
        {...homeMenu}
        selected={{ kind: "channel", channelId: "project-a-discussion" }}
      />
    </Sidebar>
  ),
};

/** The App Menu and landscape rail stay visible with the detail menu closed. */
export const Collapsed: Story = {
  render: () => (
    <Sidebar
      collapsed
      railOnly
      selectedAppId="home"
      pinnedApps={pinnedApps}
      account={{ name: "CN" }}
      workspace={workspace}
      onPreviewApp={fn()}
    />
  ),
};

/** Scroll to the pinned app while the update and account controls stay at the bottom. */
export const ShortRail: Story = {
  render: () => (
    <div className="h-80">
      <Sidebar
        collapsed
        railOnly
        showTabListButton
        selectedAppId="dm"
        pinnedApps={pinnedApps}
        appUnread={{ home: { count: 103 }, dm: { unread: true } }}
        appUpdate={{ version: "0.1.1", onRestart: fn() }}
        account={account}
        workspace={workspace}
        onPreviewApp={fn()}
      />
    </div>
  ),
};

/** Compact windows reserve just the App Menu. */
export const Compact: Story = {
  render: () => (
    <Sidebar
      collapsed
      selectedAppId="home"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    />
  ),
};
