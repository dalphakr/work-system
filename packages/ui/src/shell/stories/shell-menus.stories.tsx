import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { AccountMenuContent } from "@work-system/ui/patterns/account/account-menu";
import { WorkspaceMenuContent } from "@work-system/ui/patterns/account/workspace-menu";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { NewTabScreen } from "@work-system/ui/shell/new-tab-screen";
import {
  DrawerTabMenuItems,
  FloatingTabMenuItems,
  MainTabMenuItems,
  TabListMenuItems,
} from "@work-system/ui/shell/shell-menus";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  ChannelHeaderActions,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  splitChannelTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import {
  DrawerTab,
  FloatingTabDialog,
  TabFrame,
} from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import {
  FileTextIcon,
  HashIcon,
  PlusIcon,
  SquareDashedIcon,
} from "lucide-react";
import { useState } from "react";
import { fireEvent, within } from "storybook/test";

// The right-click menus of the shell elements (02, shell menus). Each story right-clicks
// one element; right-click any other element in the same shell to see its menu.

const meta = {
  title: "Shell/Shell Menus",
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

function rightClick(element: Element) {
  const box = element.getBoundingClientRect();
  fireEvent.contextMenu(element, {
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
  });
}

function rightClickButton(name: string | RegExp) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const [button] = await within(canvasElement).findAllByRole("button", {
      name,
    });
    if (button) {
      rightClick(button);
    }
  };
}

function rightClickSlot(selector: string) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const element = canvasElement.querySelector(selector);
    if (element) {
      rightClick(element);
    }
  };
}

/** A frame of a split main tab: Separate tabs and Swap sides are added. */
export const MainTab: Story = {
  render: () => <MenuShell />,
  play: rightClickButton(/^Project A \| 잡담/),
};

export const RightmostTab: Story = {
  render: () => <MenuShell />,
  play: rightClickSlot(
    '[data-slot="horizontal-tab-list"] [data-state="default"] button',
  ),
};

export const LastEmptyTab: Story = {
  render: () => (
    <AppShell
      sidebar={
        <Sidebar
          selectedAppId="home"
          pinnedApps={pinnedApps}
          account={account}
          workspace={workspace}
        >
          <HomeMenu workspaceChannels={[]} projects={[]} />
        </Sidebar>
      }
      tabs={[{ id: "new-tab", title: "New tab", icon: <PlusIcon /> }]}
      activeTabId="new-tab"
      floatingTabs={[]}
      tabMenu={() => (
        <MainTabMenuItems
          disabledActions={[
            "close",
            "close-other-tabs",
            "close-tabs-to-the-right",
          ]}
        />
      )}
      tabListMenu={<TabListMenuItems tabList="horizontal" canReopen={false} />}
    >
      <TabFrame>
        <NewTabScreen query="" recent={[]} channels={[]} noJoinedChannels />
      </TabFrame>
    </AppShell>
  ),
  play: rightClickSlot('[data-slot="tab"] button'),
};

/** The tab header of a main frame has the same menu as its tab. */
export const MainTabHeader: Story = {
  render: () => <MenuShell />,
  play: rightClickSlot('[data-slot="tab-frame"] > [data-slot="tab-header"]'),
};

export const FloatingTab: Story = {
  render: () => <MenuShell />,
  play: rightClickButton("Floating Tab Example"),
};

/** The Dialog header of a floating tab has the same menu as its tab. */
export const FloatingTabHeader: Story = {
  render: () => <MenuShell floating />,
  play: rightClickSlot(
    '[data-slot="floating-tab-dialog"] [data-slot="tab-header"]',
  ),
};

export const DrawerTabHeader: Story = {
  render: () => <MenuShell />,
  play: rightClickSlot('[data-slot="drawer-tab"] [data-slot="tab-header"]'),
};

/** The new tab button and the empty part of the tab list. */
export const TabList: Story = {
  render: () => <MenuShell />,
  play: rightClickButton("New tab"),
};

export const DefaultApp: Story = {
  render: () => <MenuShell />,
  play: rightClickButton("Home"),
};

export const PinnedApp: Story = {
  render: () => <MenuShell />,
  play: rightClickButton("Slides"),
};

export const CollapseSidebarButton: Story = {
  render: () => <MenuShell />,
  play: rightClickButton("Collapse sidebar"),
};

export const HistoryButton: Story = {
  render: () => <MenuShell />,
  play: rightClickButton("History"),
};

/** Before 05 defines them, Coming soon buttons show their item disabled. */
export const NotificationsButton: Story = {
  render: () => <MenuShell comingSoon />,
  play: rightClickButton(/^Notifications/),
};

export const SearchButton: Story = {
  render: () => <MenuShell />,
  play: rightClickButton("Search"),
};

/** Right-click opens the same menu as a click. */
export const WorkspaceButton: Story = {
  render: () => <MenuShell />,
  play: rightClickButton(/^TeamName/),
};

export const AccountButton: Story = {
  render: () => <MenuShell />,
  play: rightClickButton("Jinsu Choi"),
};

function MenuShell({
  floating = false,
  comingSoon = false,
}: {
  floating?: boolean;
  comingSoon?: boolean;
}) {
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const floatingTab = exampleFloatingTabs[0];
  return (
    <AppShell
      sidebar={
        <Sidebar
          selectedAppId="home"
          pinnedApps={pinnedApps}
          account={account}
          workspace={workspace}
          disabledHeaderButtons={comingSoon ? ["notifications", "search"] : []}
          onOpenWorkspaceMenu={() => setWorkspaceMenuOpen(true)}
          onOpenAccountMenu={() => setAccountMenuOpen(true)}
          renderWorkspaceTrigger={(button) => (
            <DropdownMenu
              open={workspaceMenuOpen}
              onOpenChange={setWorkspaceMenuOpen}
            >
              <DropdownMenuTrigger render={button} />
              <WorkspaceMenuContent
                workspaceName={workspace.name}
                serverAddress="work.teamname.com"
                canManage
              />
            </DropdownMenu>
          )}
          renderAccountTrigger={(button) => (
            <DropdownMenu
              open={accountMenuOpen}
              onOpenChange={setAccountMenuOpen}
            >
              <DropdownMenuTrigger render={button} />
              <AccountMenuContent
                name={account.name}
                email={account.email ?? ""}
              />
            </DropdownMenu>
          )}
        >
          <HomeMenu
            {...homeMenu}
            selected={{ kind: "channel", channelId: "project-a-chat" }}
          />
        </Sidebar>
      }
      tabs={[splitChannelTab, myIssuesTab]}
      activeTabId={splitChannelTab.id}
      tabMenu={(tab) => (
        <MainTabMenuItems
          split={Boolean(tab.split)}
          disabledActions={
            tab.id === myIssuesTab.id ? ["close-tabs-to-the-right"] : undefined
          }
        />
      )}
      tabListMenu={<TabListMenuItems tabList="horizontal" />}
      floatingTabs={exampleFloatingTabs}
      floatingTabMenu={() => <FloatingTabMenuItems />}
      openFloatingTabId={floating ? floatingTab?.id : undefined}
      floatingTab={
        floating && (
          <FloatingTabDialog
            title="Floating Tab Example"
            header={
              <TabHeader
                layout="narrow"
                path={[]}
                current={{
                  label: "Floating Tab Example",
                  icon: <SquareDashedIcon />,
                }}
                menu={<FloatingTabMenuItems />}
              />
            }
          />
        )
      }
    >
      <TabFrame>
        <TabHeader
          layout="wide"
          path={["Project A"]}
          current={{ label: "잡담", icon: <HashIcon /> }}
          actions={<ChannelHeaderActions />}
          menu={<MainTabMenuItems split />}
        />
      </TabFrame>
      <TabFrame>
        <TabHeader
          layout="wide"
          path={[]}
          current={{ label: "Tab Example", icon: <SquareDashedIcon /> }}
          menu={<MainTabMenuItems split />}
        />
        <DrawerTab
          title="spec.md"
          header={
            <TabHeader
              layout="drawer"
              path={["Project A", "docs"]}
              current={{ label: "spec.md", icon: <FileTextIcon /> }}
              menu={<DrawerTabMenuItems />}
            />
          }
        />
      </TabFrame>
    </AppShell>
  );
}
