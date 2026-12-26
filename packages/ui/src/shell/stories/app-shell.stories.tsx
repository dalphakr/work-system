import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  conversations,
  selfChat,
} from "@work-system/ui/patterns/dm/dm.fixtures";
import { DmMenu } from "@work-system/ui/patterns/dm/dm-menu";
import {
  projectA,
  projectAPaths,
  projects,
} from "@work-system/ui/patterns/files/files.fixtures";
import { ProjectFilesMenu } from "@work-system/ui/patterns/files/project-files-menu";
import { CustomAppsMenu } from "@work-system/ui/patterns/plugin/custom-apps-menu";
import { customAppsPlugins } from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { PluginSidebarMenu } from "@work-system/ui/patterns/plugin/plugin-sidebar-menu";
import {
  branchOptions,
  databases,
} from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import { StructuredDataMenu } from "@work-system/ui/patterns/structured-data/structured-data-menu";
import { AgentsAppMenu } from "@work-system/ui/screens/ai-models/agents-app-menu";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar, TAB_LIST_APP_ID } from "@work-system/ui/shell/sidebar";
import {
  account,
  ChannelHeaderActions,
  channelTab,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  pinnedApps,
  pullRequestTab,
  StoryWindow,
  splitChannelTab,
  ThreadMoreAction,
  threadTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { type ShellTab, VerticalTabList } from "@work-system/ui/shell/tab";
import {
  DrawerTab,
  FloatingTabDialog,
  TabFrame,
} from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { HashIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { expect, userEvent, within } from "storybook/test";

// Each story reproduces a Figma reference frame of the Work-System file.
// Landscape frames are 1728×1084 and portrait frames are 1080×1890.

const meta = {
  title: "Shell/AppShell",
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

const baseSidebar = (
  <Sidebar
    selectedAppId="home"
    pinnedApps={pinnedApps}
    account={account}
    workspace={workspace}
  />
);

const homeSidebar = (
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
);

const chatHeaderPath = ["Project A"];
const chatHeaderCurrent = { label: "잡담", icon: <HashIcon /> };

/** Macbook Pro 16 - Default (1 Tab Area), node 5:14 */
export const Default: Story = {
  render: () => (
    <AppShell
      sidebar={baseSidebar}
      tabs={[channelTab, myIssuesTab]}
      activeTabId={channelTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame />
    </AppShell>
  ),
};

/** Macbook Pro 16 - 2 Column Tab Area, node 14:1449 */
export const TwoColumns: Story = {
  render: () => (
    <AppShell
      sidebar={baseSidebar}
      tabs={[splitChannelTab, myIssuesTab]}
      activeTabId={channelTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame />
      <TabFrame />
    </AppShell>
  ),
};

/** Macbook Pro 16 - Floating Tab Area, node 122:2848 */
export const FloatingTab: Story = {
  render: () => (
    <AppShell
      sidebar={baseSidebar}
      tabs={[channelTab, myIssuesTab]}
      activeTabId={channelTab.id}
      floatingTabs={[channelTab, exampleFloatingTabs[1] ?? channelTab]}
      openFloatingTabId={channelTab.id}
      floatingTab={
        <FloatingTabDialog
          title={channelTab.title}
          header={
            <TabHeader
              layout="narrow"
              path={chatHeaderPath}
              current={chatHeaderCurrent}
            />
          }
        />
      }
    >
      <TabFrame />
    </AppShell>
  ),
};

/** Macbook Pro 16 - Drawer Tab Area, node 122:3023 */
export const DrawerTabOpen: Story = {
  name: "Drawer Tab",
  render: () => <DrawerShell retracted={false} />,
};

/** Macbook Pro 16 - Drawer Tab Area (Scrolling main tab area), node 134:1529 */
export const DrawerTabWhileScrolling: Story = {
  name: "Drawer Tab While Scrolling",
  render: () => <DrawerShell retracted />,
};

/** Macbook Pro 16 1 (channel screen), node 122:2069. The thread list and composer belong to other patterns. */
export const ChannelShell: Story = {
  render: () => (
    <AppShell
      sidebar={homeSidebar}
      tabs={[channelTab, myIssuesTab]}
      activeTabId={channelTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        <TabHeader
          layout="wide"
          path={chatHeaderPath}
          current={chatHeaderCurrent}
          actions={<ChannelHeaderActions />}
        />
      </TabFrame>
    </AppShell>
  ),
};

/** Macbook Pro 16 4 (thread in a floating tab), node 180:3332. The thread content belongs to other patterns. */
export const FloatingThreadShell: Story = {
  render: () => (
    <AppShell
      sidebar={homeSidebar}
      tabs={[channelTab, myIssuesTab]}
      activeTabId={channelTab.id}
      floatingTabs={[threadTab, pullRequestTab]}
      openFloatingTabId={threadTab.id}
      floatingTab={
        <FloatingTabDialog
          title={threadTab.title}
          moreAction={<ThreadMoreAction frame="floating" />}
          header={
            <TabHeader
              layout="narrow"
              path={chatHeaderPath}
              current={chatHeaderCurrent}
            />
          }
        />
      }
    >
      <TabFrame>
        <TabHeader
          layout="wide"
          path={chatHeaderPath}
          current={chatHeaderCurrent}
          actions={<ChannelHeaderActions />}
        />
      </TabFrame>
    </AppShell>
  ),
};

function DrawerShell({ retracted }: { retracted: boolean }) {
  return (
    <AppShell
      sidebar={baseSidebar}
      tabs={[channelTab, myIssuesTab]}
      activeTabId={channelTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        <DrawerTab
          title={channelTab.title}
          retracted={retracted}
          header={
            <TabHeader
              layout="drawer"
              path={chatHeaderPath}
              current={chatHeaderCurrent}
            />
          }
        />
      </TabFrame>
    </AppShell>
  );
}

/** Macbook Pro 16 - Vertical Tab Default, node 134:2480 */
export const VerticalTabs: Story = {
  render: () => (
    <TabsShell
      layout="landscape"
      tabList="vertical"
      tabs={[channelTab, myIssuesTab]}
    >
      <TabFrame />
    </TabsShell>
  ),
};

/** Macbook Pro 16 - Vertical Tab 2 Column, node 137:955 */
export const VerticalTabsTwoColumns: Story = {
  render: () => (
    <TabsShell
      layout="landscape"
      tabList="vertical"
      tabs={[splitChannelTab, myIssuesTab]}
    >
      <TabFrame />
      <TabFrame />
    </TabsShell>
  ),
};

/** Vertical Monitor - Default (1 Tab Area), node 147:1030. Capture at 1080×1890. */
export const Portrait: Story = {
  render: () => (
    <TabsShell
      layout="portrait"
      tabList="horizontal"
      tabs={[channelTab, myIssuesTab]}
    >
      <TabFrame />
    </TabsShell>
  ),
};

/** Vertical Monitor - 2 Row Tab Area, node 147:1266. Capture at 1080×1890. */
export const PortraitTwoRows: Story = {
  render: () => (
    <TabsShell
      layout="portrait"
      tabList="horizontal"
      tabs={[splitChannelTab, myIssuesTab]}
    >
      <TabFrame />
      <TabFrame />
    </TabsShell>
  ),
};

/** Vertical Monitor - Vertical Tab 2 Row, node 147:1506. Capture at 1080×1890. */
export const PortraitVerticalTabsTwoRows: Story = {
  render: () => (
    <TabsShell
      layout="portrait"
      tabList="vertical"
      tabs={[splitChannelTab, myIssuesTab]}
    >
      <TabFrame />
      <TabFrame />
    </TabsShell>
  ),
};

function TabsShell({
  layout,
  tabList,
  tabs,
  children,
}: {
  layout: "landscape" | "portrait";
  tabList: "horizontal" | "vertical";
  tabs: ShellTab[];
  children: ReactNode;
}) {
  const vertical = tabList === "vertical";
  return (
    <AppShell
      layout={layout}
      tabList={tabList}
      sidebar={
        <Sidebar
          layout={layout}
          selectedAppId={vertical ? TAB_LIST_APP_ID : "home"}
          showTabListButton={vertical}
          pinnedApps={pinnedApps}
          account={account}
          workspace={workspace}
        >
          {vertical && (
            <VerticalTabList tabs={tabs} activeTabId={channelTab.id} />
          )}
        </Sidebar>
      }
      tabs={tabs}
      activeTabId={channelTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      {children}
    </AppShell>
  );
}

/** Collapsed sidebar, node 568:17051. Hover an app to preview its menu. */
export const SidebarCollapsed: Story = {
  render: () => <CollapsedShell tabList="horizontal" />,
};

/** The Tabs button previews the vertical tab list. */
export const SidebarCollapsedVerticalTabs: Story = {
  render: () => <CollapsedShell tabList="vertical" />,
};

export const SidebarAppPreview: Story = {
  render: () => <CollapsedShell tabList="horizontal" initialPreview="home" />,
};

/** The catalog fixture includes both added and built-in plugins. */
export const CustomAppsAlignment: Story = {
  render: () => (
    <CollapsedShell tabList="horizontal" initialPreview="custom-apps" />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const checkLabels = async (offset: 68 | 72) => {
      const origin = canvasElement.getBoundingClientRect().left;
      for (const name of ["Apps", "Built-in"]) {
        const label = canvas.getByText(name, {
          selector: '[data-slot="sidebar-group-label"] span',
        });
        await expect(label).toBeVisible();
        await expect(label.getBoundingClientRect().left - origin).toBe(offset);
      }
      await expect(
        canvas.getByRole("button", { name: "Markdown" }),
      ).toBeVisible();
    };
    await checkLabels(72);
    await userEvent.click(
      canvas.getByRole("button", { name: "Keep sidebar open" }),
    );
    await checkLabels(68);
  },
};

export const SidebarSplitPreview: Story = {
  render: () => (
    <CollapsedShell tabList="horizontal" initialPreview="home" split />
  ),
};

const railTabs = [channelTab, myIssuesTab];
const appMenus: Record<string, ReactNode> = {
  home: <HomeMenu {...homeMenu} />,
  dm: <DmMenu content={{ state: "ready", selfChat, conversations }} />,
  "project-files": (
    <ProjectFilesMenu
      client="desktop"
      state="ready"
      projects={projects}
      projectId={projectA.id}
      paths={projectAPaths}
      expandedPaths={["docs"]}
      filter=""
    />
  ),
  "structured-data": (
    <StructuredDataMenu
      client="desktop"
      state="ready"
      databases={databases}
      canConnectDatabase
      branchSelector={{ branch: { kind: "original" }, ...branchOptions }}
    />
  ),
  agents: <AgentsAppMenu />,
  "custom-apps": (
    <CustomAppsMenu
      client="desktop"
      state="ready"
      plugins={customAppsPlugins}
    />
  ),
  slides: <PluginSidebarMenu entries={[]} />,
  [TAB_LIST_APP_ID]: (
    <VerticalTabList tabs={railTabs} activeTabId={channelTab.id} />
  ),
};

function CollapsedShell({
  tabList,
  initialPreview,
  split = false,
}: {
  tabList: "horizontal" | "vertical";
  initialPreview?: string;
  split?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(true);
  const [selected, setSelected] = useState("home");
  const [preview, setPreview] = useState(initialPreview);
  const [sticky, setSticky] = useState(false);
  const appId = preview ?? selected;
  const railOnly = collapsed && !preview;
  useEffect(() => {
    if (!preview) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        (event.target instanceof Element &&
          event.target.closest('[role="menu"]'))
      )
        return;
      setPreview(undefined);
      setSticky(false);
      document
        .querySelector<HTMLButtonElement>(`button[data-app-id="${preview}"]`)
        ?.focus();
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [preview]);
  return (
    <AppShell
      tabList={tabList}
      sidebarCollapsed={collapsed}
      sidebar={
        <Sidebar
          collapsed={railOnly}
          railOnly={railOnly}
          preview={Boolean(preview)}
          previewAppId={preview}
          selectedAppId={selected}
          onLeavePreview={() => {
            if (!sticky) setPreview(undefined);
          }}
          showTabListButton={tabList === "vertical"}
          pinnedApps={pinnedApps}
          account={{ name: "CN" }}
          workspace={workspace}
          onPreviewApp={
            collapsed
              ? (id, event) => {
                  if (!event.buttons && event.pointerType !== "touch")
                    setPreview(id);
                }
              : undefined
          }
          onSelectApp={(id) => {
            setSelected(id);
            if (collapsed) {
              setPreview(id);
              setSticky(true);
            }
          }}
          onToggleSidebar={() => {
            setSelected(appId);
            setPreview(undefined);
            setSticky(false);
            setCollapsed(!collapsed);
          }}
        >
          {appMenus[appId]}
        </Sidebar>
      }
      tabs={split ? [splitChannelTab, myIssuesTab] : railTabs}
      activeTabId={channelTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame />
      {split && <TabFrame />}
    </AppShell>
  );
}
