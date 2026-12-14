import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  WorkspaceMenuContent,
  type WorkspaceRegistration,
} from "@work-system/ui/patterns/account/workspace-menu";
import { FileTabBody } from "@work-system/ui/patterns/files/file-tab-body";
import { FileTabHeader } from "@work-system/ui/patterns/files/file-tab-header";
import { MarkdownStandIn as SpecDocument } from "@work-system/ui/patterns/files/files.fixtures";
import { markdownPlugin } from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { PluginView } from "@work-system/ui/patterns/plugin/plugin-view";
import { PluginStoryFrame } from "@work-system/ui/screens/plugin/plugin-frame.fixtures";
import { AppShell } from "@work-system/ui/shell/app-shell";
import type { AppUpdateReady } from "@work-system/ui/shell/app-update-button";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { NewTabScreen } from "@work-system/ui/shell/new-tab-screen";
import {
  Sidebar,
  type SidebarLayout,
  TAB_LIST_APP_ID,
} from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  specFileTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { VerticalTabList } from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import {
  FrameUpdateNotice,
  type WorkspaceUpdateScreenProps,
} from "@work-system/ui/shell/workspace-update-screen";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { expect, waitFor, within } from "storybook/test";

const meta = {
  title: "Shell/App Update",
  parameters: {
    layout: "fullscreen",
    viewport: {
      options: {
        portraitMonitor: {
          name: "Portrait monitor",
          styles: { width: "1080px", height: "1890px" },
          type: "desktop",
        },
      },
    },
  },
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
const portraitViewport = {
  viewport: { value: "portraitMonitor", isRotated: false },
};

const team: WorkspaceRegistration = {
  id: "team",
  workspaceName: workspace.name,
  serverAddress: "work.example.com",
  email: "jinsu@example.com",
  signedIn: true,
};
const registrations: WorkspaceRegistration[] = [
  team,
  {
    id: "side",
    workspaceName: "Side Project",
    serverAddress: "side.example.com",
    email: "jinsu@side.example.com",
    signedIn: true,
  },
];
const newTab = { id: "new", title: "New tab", icon: <PlusIcon /> };
const recent = [myIssuesTab, specFileTab];
const channels = [channelTab];
const splitTab = { ...specFileTab, split: newTab };
const specPath = "docs/spec.md";

function ReadOnlySpecView() {
  return (
    <PluginView plugin={markdownPlugin} content={{ state: "ready" }}>
      <PluginStoryFrame
        title={`${markdownPlugin.displayName} · ${specFileTab.title}`}
      >
        <section
          aria-label={specPath}
          className="mx-auto min-h-0 w-full max-w-200 overflow-y-auto px-6 pt-6 pb-24"
        >
          <SpecDocument />
        </section>
      </PluginStoryFrame>
    </PluginView>
  );
}

function WorkingFrame() {
  const [query, setQuery] = useState("");
  const matches = (item: { title: string }) =>
    item.title.toLowerCase().includes(query.toLowerCase());
  return (
    <TabFrame>
      <NewTabScreen
        query={query}
        onQueryChange={setQuery}
        recent={recent.filter(matches)}
        channels={channels.filter(matches)}
        autoFocus={false}
      />
    </TabFrame>
  );
}

type UpdateExample =
  | "ready"
  | "download-required"
  | "server-update-required"
  | "missing-frame";

function UpdateShell({
  layout = "landscape",
  vertical = false,
  example = "ready",
}: {
  layout?: SidebarLayout;
  vertical?: boolean;
  example?: UpdateExample;
}) {
  const [current, setCurrent] = useState(team);
  const [collapsed, setCollapsed] = useState(false);
  const [applied, setApplied] = useState(false);
  const finish = () => setApplied(true);
  const release: AppUpdateReady = { version: "0.1.1", onRestart: finish };
  let workspaceUpdate: WorkspaceUpdateScreenProps | undefined;
  if (current.id === team.id && example === "download-required") {
    workspaceUpdate = {
      state: "downloading",
      workspaceName: current.workspaceName,
    };
  }
  if (current.id === team.id && example === "server-update-required") {
    workspaceUpdate = { state: "server-update-required" };
  }
  const split = example === "missing-frame";
  const tabs = split ? [splitTab] : [newTab, myIssuesTab];
  const sidebar = (
    <Sidebar
      layout={layout}
      collapsed={collapsed}
      onToggleSidebar={() => setCollapsed(!collapsed)}
      account={account}
      workspace={{ id: current.id, name: current.workspaceName }}
      pinnedApps={pinnedApps}
      selectedAppId={vertical ? TAB_LIST_APP_ID : "home"}
      showTabListButton={vertical}
      appUpdate={example === "ready" && !applied ? release : undefined}
      workspaceMenu={
        <WorkspaceMenuContent
          workspaceName={current.workspaceName}
          serverAddress={current.serverAddress}
          canManage
          registrations={registrations}
          currentRegistrationId={current.id}
          onRegistrationAction={(registration, action) => {
            if (action === "switch") setCurrent(registration);
          }}
        />
      }
    >
      {!workspaceUpdate &&
        (vertical ? (
          <VerticalTabList tabs={tabs} activeTabId={newTab.id} />
        ) : (
          <HomeMenu {...homeMenu} />
        ))}
    </Sidebar>
  );
  return (
    <AppShell
      layout={layout}
      sidebarCollapsed={collapsed}
      tabList={vertical ? "vertical" : "horizontal"}
      sidebar={sidebar}
      workspaceUpdate={workspaceUpdate}
      tabs={tabs}
      activeTabId={split ? splitTab.id : newTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      {split && (
        <TabFrame>
          {applied ? (
            <>
              <FileTabHeader
                layout="wide"
                path={specPath}
                projectName="Project A"
                branch="main"
                source="remote"
                client="runtime-disconnected"
                hasCurrentIssue={false}
                commentCount={3}
              />
              <FileTabBody
                path={specPath}
                source="remote"
                content={{ kind: "plugin", view: <ReadOnlySpecView /> }}
              />
            </>
          ) : (
            <FrameUpdateNotice onReload={finish} />
          )}
        </TabFrame>
      )}
      <WorkingFrame />
    </AppShell>
  );
}

export const DesktopReady: Story = { render: () => <UpdateShell /> };
export const VerticalTabs: Story = { render: () => <UpdateShell vertical /> };
export const Portrait: Story = {
  globals: portraitViewport,
  render: () => <UpdateShell layout="portrait" />,
};
export const PortraitVerticalTabs: Story = {
  globals: portraitViewport,
  render: () => <UpdateShell layout="portrait" vertical />,
};

export const SwitchWorkspaceDuringUpdate: Story = {
  render: () => <UpdateShell example="download-required" />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    await expect(canvas.getByText("Downloading update…")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: workspace.name }));
    await userEvent.click(
      await page.findByRole("menuitem", { name: /Side Project/ }),
    );
    await expect(
      canvas.getByPlaceholderText("Search or jump to…"),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        page.queryByRole("menu", { hidden: true }),
      ).not.toBeInTheDocument(),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Side Project" }));
    await userEvent.click(
      await page.findByRole("menuitem", { name: /TeamName/ }),
    );
    await expect(canvas.getByText("Downloading update…")).toBeVisible();
  },
};

export const ServerUpdateRequired: Story = {
  render: () => <UpdateShell example="server-update-required" />,
};

export const MissingFrameInSplit: Story = {
  render: () => <UpdateShell example="missing-frame" />,
  play: async ({ canvas, userEvent }) => {
    const search = canvas.getByPlaceholderText("Search or jump to…");
    await userEvent.type(search, "spec");
    await expect(canvas.getByRole("option", { name: "spec.md" })).toBeVisible();
    await userEvent.clear(search);
    await expect(canvas.getByRole("button", { name: "Reload" })).toBeEnabled();
  },
};

export const ReloadMissingFrameInSplit: Story = {
  render: MissingFrameInSplit.render,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvas.getByText("A new version is available")).toBeVisible();
    await expect(
      canvas.queryByTitle("Markdown · spec.md"),
    ).not.toBeInTheDocument();
    await userEvent.type(
      canvas.getByPlaceholderText("Search or jump to…"),
      "spec",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Reload" }));

    const file = await waitFor(
      () => {
        const body = canvasElement.querySelector<HTMLIFrameElement>(
          '[data-slot="file-plugin"] iframe[title="Markdown · spec.md"]',
        )?.contentDocument?.body;
        if (!body) throw new Error("Waiting for the Markdown plugin iframe");
        return within(body).getByRole("region", { name: specPath });
      },
      { timeout: 5000 },
    );
    await expect(
      within(file).getByRole("heading", {
        level: 1,
        name: "Dashboard redesign spec",
      }),
    ).toBeVisible();
    await expect(file).toHaveTextContent("배포는 매주 월요일에 한다.");
    await expect(file.ownerDocument.querySelector(":read-write")).toBeNull();
    await expect(
      canvas.queryByText("A new version is available"),
    ).not.toBeInTheDocument();
    await expect(
      within(canvas.getByRole("navigation", { name: "Breadcrumb" })).getByRole(
        "button",
        { name: specFileTab.title, current: "page" },
      ),
    ).toBeVisible();
    await expect(canvas.getByText("Read only", { exact: true })).toBeVisible();
    await expect(canvas.getByPlaceholderText("Search or jump to…")).toHaveValue(
      "spec",
    );
    await expect(canvas.getByRole("option", { name: "spec.md" })).toBeVisible();
  },
};
