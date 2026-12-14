import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import {
  fileFormatOf,
  fileNameOf,
  formatFileSize,
} from "@work-system/ui/patterns/files/file-format";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import {
  FileTabBody,
  type FileTabContent,
} from "@work-system/ui/patterns/files/file-tab-body";
import { FileTabHeader } from "@work-system/ui/patterns/files/file-tab-header";
import {
  appSource,
  projectA,
  projectAChanges,
  projectAPaths,
  projects,
} from "@work-system/ui/patterns/files/files.fixtures";
import { ProjectFilesMenu } from "@work-system/ui/patterns/files/project-files-menu";
import {
  defaultOpenWithView,
  OpenWithMenu,
  type OpenWithOptions,
  type OpenWithView,
  PluginFileMenuItems,
} from "@work-system/ui/patterns/plugin/open-with-menu";
import {
  calendarPlugin,
  companyIcon,
  crmPlugin,
  customAppsPlugins,
  finderTagsAllow,
  finderTagsPlugin,
  markdownPlugin,
  mediaPlugin,
  PluginContentStandIn,
  pdfPlugin,
  slidesPlugin,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { AttachmentTabHeader } from "@work-system/ui/patterns/plugin/plugin-attachment-tab";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import { PluginTabHeader } from "@work-system/ui/patterns/plugin/plugin-tab-header";
import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import {
  PluginReleaseBanner,
  PluginView,
  type PluginViewContent,
} from "@work-system/ui/patterns/plugin/plugin-view";
import { jinsu } from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadDetailFrame } from "@work-system/ui/screens/thread/thread-detail-frame.fixtures";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  threadTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import type { TabHeaderLayout } from "@work-system/ui/shell/tab-header";
import { DownloadIcon } from "lucide-react";
import { createContext, type ReactNode, useContext, useState } from "react";
import {
  expect,
  fireEvent,
  fn,
  userEvent,
  waitFor,
  within,
} from "storybook/test";
import { useStoryAppPins } from "./pinned-crm.fixtures";
import { PluginScreen, type PluginScreenProps } from "./plugin-screen";

// 07 플러그인 화면, 파일 탭의 플러그인 화면, and Open with 메뉴. There is no
// Figma reference screen, so the tabs sit in the 1728×1084 shell of the
// AppShell stories. The plugin draws the inside of the iframe, which the
// stories stand in for with a muted box.

const meta = {
  title: "Screens/Plugin/Plugin screen",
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

/** CRM is pinned next to Slides. */
const storyPinnedApps = [
  ...pinnedApps,
  { id: crmPlugin.name, label: crmPlugin.displayName, icon: crmPlugin.icon },
];

const StoryPins = createContext<ReturnType<typeof useStoryAppPins> | null>(
  null,
);

function pluginTab(plugin: PluginIdentity, place = "global"): ShellTab {
  return {
    id: `plugin-${plugin.name}-${place}`,
    title: plugin.displayName,
    icon: <PluginIcon icon={plugin.icon} />,
  };
}

function ShellWindow({
  tabs,
  activeTabId,
  sidebar,
  floating,
  children,
}: {
  tabs: ShellTab[];
  activeTabId: string;
  /** Defaults to the Home menu. */
  sidebar?: ReactNode;
  /** A floating tab with its open Dialog. */
  floating?: { tab: ShellTab; dialog: ReactNode };
  children: ReactNode;
}) {
  const pins = useStoryAppPins(storyPinnedApps);
  return (
    <StoryPins.Provider value={pins}>
      <AppShell
        sidebar={
          sidebar ?? (
            <Sidebar
              selectedAppId="home"
              pinnedApps={pins.apps}
              onUnpinApp={pins.unpin}
              account={account}
              workspace={workspace}
            >
              <HomeMenu {...homeMenu} />
            </Sidebar>
          )
        }
        tabs={tabs}
        activeTabId={activeTabId}
        floatingTabs={
          floating
            ? [floating.tab, ...exampleFloatingTabs]
            : exampleFloatingTabs
        }
        openFloatingTabId={floating?.tab.id}
        floatingTab={floating?.dialog}
      >
        {children}
      </AppShell>
    </StoryPins.Provider>
  );
}

type PluginTabProps = {
  plugin?: PluginIdentity;
  content: PluginScreenProps["content"];
  layout?: TabHeaderLayout;
  threadTitle?: string;
  dev?: boolean;
  /** The release banner: a newer release is active (PA-07), or this view's release is out of date (PX-18). */
  banner?: "new-release" | "out-of-date";
};

function PluginTabHeaderFor({
  plugin = crmPlugin,
  layout = "wide",
  threadTitle,
  dev,
}: Omit<PluginTabProps, "content">) {
  const pins = useContext(StoryPins);
  const hasHome = customAppsPlugins.some(
    (app) => app.name === plugin.name && app.hasHome,
  );
  return (
    <PluginTabHeader
      layout={layout}
      plugin={plugin}
      threadTitle={threadTitle}
      dev={dev}
      pinned={pins?.apps.some((app) => app.id === plugin.name) ?? false}
      onPinnedChange={
        hasHome && pins ? (next) => pins.setPinned(plugin, next) : undefined
      }
    />
  );
}

/** Inside of a plugin tab. The floating tab Dialog draws the header itself. */
function PluginTab({
  plugin = crmPlugin,
  content,
  layout = "wide",
  threadTitle,
  dev,
  banner,
}: PluginTabProps) {
  return (
    <PluginScreen
      plugin={plugin}
      narrow={layout !== "wide"}
      header={
        layout === "narrow" ? null : (
          <PluginTabHeaderFor
            plugin={plugin}
            layout={layout}
            threadTitle={threadTitle}
            dev={dev}
          />
        )
      }
      banner={
        banner && (
          <PluginReleaseBanner
            plugin={plugin}
            outOfDate={banner === "out-of-date"}
          />
        )
      }
      content={content}
    >
      <PluginContentStandIn
        label={`${plugin.displayName} ${threadTitle ? "Thread" : "Global"} screen`}
      />
    </PluginScreen>
  );
}

/** A Global screen in a main tab, opened from the Custom Apps menu or the app list. */
function MainTab(props: PluginTabProps) {
  const tab = pluginTab(props.plugin ?? crmPlugin);
  return (
    <ShellWindow tabs={[channelTab, tab, myIssuesTab]} activeTabId={tab.id}>
      <TabFrame>
        <PluginTab {...props} />
      </TabFrame>
    </ShellWindow>
  );
}

/** A Global screen in a floating tab (480×720) over the Slides screen. */
function FloatingTab(props: PluginTabProps) {
  const plugin = props.plugin ?? crmPlugin;
  const tab = pluginTab(plugin);
  const slidesTab = pluginTab(slidesPlugin);
  return (
    <ShellWindow
      tabs={[channelTab, slidesTab, myIssuesTab]}
      activeTabId={slidesTab.id}
      floating={{
        tab,
        dialog: (
          <FloatingTabDialog
            title={plugin.displayName}
            header={<PluginTabHeaderFor {...props} layout="narrow" />}
          >
            <PluginTab {...props} layout="narrow" />
          </FloatingTabDialog>
        ),
      }}
    >
      <TabFrame>
        <PluginTab plugin={slidesPlugin} content={{ state: "ready" }} />
      </TabFrame>
    </ShellWindow>
  );
}

async function openMoreMenu(canvasElement: HTMLElement) {
  const button = canvasElement.querySelector<HTMLElement>(
    "[data-slot=tab-frame] [data-slot=tab-header] button[aria-label=More]",
  );
  if (!button) throw new Error("Tab header More button is missing");
  await userEvent.click(button);
}

async function openSubmenu(canvasElement: HTMLElement) {
  const page = within(canvasElement.ownerDocument.body);
  const trigger = await page.findByRole("menuitem", { name: "Open with" });
  trigger.focus();
  await userEvent.keyboard("{ArrowRight}");
  const defaultRow = await page.findByRole("menuitem", { name: /\bDefault\b/ });
  const popup = defaultRow.closest<HTMLElement>('[role="menu"]');
  if (!popup) throw new Error("Open with submenu is missing");
  // The submenu fades in from opacity 0, so wait until it has shown.
  await waitFor(() => expect(popup).toBeVisible());
  return within(popup);
}

/** CRM's Global screen in a main tab (1424). */
export const Global: Story = {
  render: () => <MainTab content={{ state: "ready" }} />,
};

/** A plugin loaded in development mode shows Dev to its loader. The more menu is open. */
export const DevModeMoreMenu: Story = {
  render: () => <MainTab dev content={{ state: "ready" }} />,
  play: async ({ canvasElement }) => {
    await openMoreMenu(canvasElement);
    const menu = within(
      await within(canvasElement.ownerDocument.body).findByRole("menu"),
    );
    await expect(menu.getAllByRole("menuitem")).toEqual([
      menu.getByRole("menuitem", { name: /Reload/ }),
      menu.getByRole("menuitem", { name: "Plugin details" }),
      menu.getByRole("menuitem", { name: "Copy link" }),
      menu.getByRole("menuitem", { name: "Unpin from app list" }),
    ]);
  },
};

/** A Thread screen sits under the first line of its thread (PE-08). */
export const Thread: Story = {
  render: () => {
    const tab = pluginTab(crmPlugin, "thread");
    return (
      <ShellWindow tabs={[channelTab, tab, myIssuesTab]} activeTabId={tab.id}>
        <TabFrame>
          <PluginTab
            threadTitle={threadTab.title}
            content={{ state: "ready" }}
          />
        </TabFrame>
      </ShellWindow>
    );
  },
};

/** A Thread entry point can run without a Global entry point to pin (PE-09). */
export const ThreadWithoutGlobal: Story = {
  render: () => (
    <TabFrame>
      <PluginScreen
        plugin={crmPlugin}
        header={
          <PluginTabHeader
            layout="wide"
            plugin={crmPlugin}
            threadTitle={threadTab.title}
            pinned={false}
          />
        }
        content={{ state: "ready" }}
      >
        <PluginContentStandIn label="CRM Thread screen" />
      </PluginScreen>
    </TabFrame>
  ),
  play: async ({ canvasElement }) => {
    await openMoreMenu(canvasElement);
    const menu = within(
      await within(canvasElement.ownerDocument.body).findByRole("menu"),
    );
    await expect(menu.getAllByRole("menuitem")).toEqual([
      menu.getByRole("menuitem", { name: /Reload/ }),
      menu.getByRole("menuitem", { name: "Plugin details" }),
      menu.getByRole("menuitem", { name: "Copy link" }),
    ]);
  },
};

/** The active release changed while the screen was open (PA-07). */
export const NewRelease: Story = {
  render: () => <MainTab banner="new-release" content={{ state: "ready" }} />,
};

/** A tool this view calls is gone from the active release, so the call failed (PX-18). */
export const OutOfDate: Story = {
  render: () => <MainTab banner="out-of-date" content={{ state: "ready" }} />,
};

export const Loading: Story = {
  render: () => <MainTab content={{ state: "loading" }} />,
};

/** `plugin_timeout` as a plugin admin sees it, with Plugin details. */
export const ErrorForAdmin: Story = {
  render: () => (
    <MainTab
      content={{ state: "error", code: "plugin_timeout", canManage: true }}
    />
  ),
};

/** `plugin_unavailable` as a member sees it. */
export const ErrorNotRunning: Story = {
  render: () => (
    <MainTab content={{ state: "error", code: "plugin_unavailable" }} />
  ),
};

/** A Workspace server plugin on a server that can't run plugin servers shows the server's reason (PX-19). */
export const ErrorServerUnavailable: Story = {
  render: () => (
    <MainTab
      content={{
        state: "error",
        code: "plugin_unavailable",
        description:
          "This server can't run plugin servers. It needs a container runtime.",
      }}
    />
  ),
};

/** A remote MCP server the viewer hasn't connected (PX-06). */
export const Connect: Story = {
  render: () => (
    <MainTab plugin={calendarPlugin} content={{ state: "connect" }} />
  ),
};

/** Finder Tags runs on each member's computer and asks first (PX-14). It has no icon, so the puzzle shows. */
export const AllowToRun: Story = {
  render: () => (
    <MainTab
      plugin={finderTagsPlugin}
      content={{ state: "allow", ...finderTagsAllow }}
    />
  ),
};

/** After Allow, Finder Tags needs TAG_PREFIX from the member (PX-16). */
export const SetUp: Story = {
  render: () => (
    <MainTab plugin={finderTagsPlugin} content={{ state: "setup" }} />
  ),
};

/** Finder Tags with the local runtime disconnected (PX-17). */
export const RuntimeDisconnected: Story = {
  render: () => (
    <MainTab
      plugin={finderTagsPlugin}
      content={{ state: "runtime-disconnected" }}
    />
  ),
};

/** The plugin was disabled or removed. */
export const Unavailable: Story = {
  render: () => <MainTab content={{ state: "unavailable" }} />,
};

/** 02 P-09: the screen doesn't name the plugin. */
export const NoAccess: Story = {
  render: () => <MainTab content={{ state: "no-access" }} />,
};

/** Split view (710 each): CRM beside Finder Tags waiting for Allow. */
export const SplitView: Story = {
  render: () => {
    const left = pluginTab(crmPlugin);
    const right = pluginTab(finderTagsPlugin);
    const tab: ShellTab = {
      ...left,
      split: { title: right.title, icon: right.icon },
    };
    return (
      <ShellWindow tabs={[channelTab, tab, myIssuesTab]} activeTabId={tab.id}>
        <TabFrame>
          <PluginTab banner="new-release" content={{ state: "ready" }} />
        </TabFrame>
        <TabFrame>
          <PluginTab
            plugin={finderTagsPlugin}
            content={{ state: "allow", ...finderTagsAllow }}
          />
        </TabFrame>
      </ShellWindow>
    );
  },
};

/** A floating tab (480). The header keeps its compact menu. */
export const FloatingTabReady: Story = {
  name: "Floating tab",
  render: () => (
    <FloatingTab banner="new-release" content={{ state: "ready" }} />
  ),
};

export const FloatingTabAllowToRun: Story = {
  name: "Floating tab, allow to run",
  render: () => (
    <FloatingTab
      plugin={finderTagsPlugin}
      content={{ state: "allow", ...finderTagsAllow }}
    />
  ),
};

// 파일 탭의 플러그인 화면: 06's file tab with the plugin view as its body.

function fileView(plugin: PluginIdentity): OpenWithView {
  return { kind: "plugin", id: `install-${plugin.name}`, plugin };
}

const markdownViews = [
  ...customAppsPlugins.filter((plugin) => plugin.name === "release-notes"),
  slidesPlugin,
  markdownPlugin,
].map(fileView);
const pdfViews = [slidesPlugin, pdfPlugin].map(fileView);
const pixel: PluginIdentity = { name: "pixel", displayName: "Pixel" };
const canvasPlugin: PluginIdentity = { name: "canvas", displayName: "Canvas" };
// Installation order, before the administrator designates Pixel as the default.
const pngViews = [mediaPlugin, pixel, canvasPlugin].map(fileView);

// Matched File registrations returned by the host in this example workspace.
// Its admin designated Slides for Markdown. The built-in packages have ordinary File registrations.
function fileChoices(
  path: string,
): Pick<OpenWithOptions, "views" | "defaultViewId"> {
  switch (fileFormatOf(path)) {
    case "markdown":
      return { views: markdownViews, defaultViewId: fileView(slidesPlugin).id };
    case "pdf":
      return { views: pdfViews, defaultViewId: fileView(pdfPlugin).id };
    case "image":
      return path.toLowerCase().endsWith(".png")
        ? { views: pngViews, defaultViewId: fileView(pixel).id }
        : { views: [fileView(mediaPlugin)] };
    case "video":
    case "audio":
      return { views: [fileView(mediaPlugin)] };
    default:
      return { views: path.endsWith(".company") ? [fileView(crmPlugin)] : [] };
  }
}

const customFilePaths = [
  ...projectAPaths,
  "거래처/README.md",
  "거래처/다온.company",
  "거래처/한빛.company",
];

function FilesSidebar({
  activePath,
  renderOpenWith,
}: {
  activePath: string;
  renderOpenWith?: (path: string) => ReactNode;
}) {
  const folders = activePath.split("/").slice(0, -1);
  return (
    <Sidebar
      selectedAppId="project-files"
      pinnedApps={storyPinnedApps}
      account={account}
      workspace={workspace}
    >
      <ProjectFilesMenu
        projects={projects}
        projectId={projectA.id}
        client="desktop"
        currentIssue={{ issueKey: "PRA-001", stage: "draft" }}
        state="ready"
        paths={customFilePaths}
        changes={projectAChanges}
        filter=""
        expandedPaths={[
          "거래처",
          ...folders.map((_, index) => folders.slice(0, index + 1).join("/")),
        ]}
        activePath={activePath}
        customFileTypes={[
          { extension: "company", name: "Company", icon: companyIcon },
        ]}
        renderOpenWith={renderOpenWith}
      />
    </Sidebar>
  );
}

const attachmentActions = {
  onDownload: fn(),
  onOpenThread: fn(),
  onCopyLink: fn(),
};

type FileTabWindowProps = {
  path: string;
  initialViewId?: string;
  initialChoices?: Pick<OpenWithOptions, "views" | "defaultViewId">;
  initialState?: "ready" | "loading" | "error";
  banner?: boolean;
} & (
  | {
      attachment?: false;
      fallback?: Extract<FileTabContent, { kind: "code" | "no-preview" }>;
    }
  // Restored unsupported attachments use the attachment transport state in PluginFileTabBody.
  | { attachment: true; fallback?: Extract<FileTabContent, { kind: "code" }> }
);

function FileTabWindow({
  path: initialPath,
  initialViewId,
  initialChoices,
  initialState = "ready",
  attachment = false,
  fallback,
  banner = false,
}: FileTabWindowProps) {
  const [frame, setFrame] = useState(() => {
    const { views, defaultViewId } = initialChoices ?? fileChoices(initialPath);
    return {
      path: initialPath,
      viewId: (
        views.find((view) => view.id === initialViewId) ??
        defaultOpenWithView(views, defaultViewId)
      )?.id,
    };
  });
  const [state, setState] = useState(initialState);
  const { path, viewId } = frame;
  function choicesFor(target: string): OpenWithOptions {
    return {
      ...(target === initialPath && initialChoices
        ? initialChoices
        : fileChoices(target)),
      currentViewId: target === path ? viewId : undefined,
      onOpenWith: (id) => {
        setFrame({ path: target, viewId: id });
        setState("ready");
      },
    };
  }
  const choices = choicesFor(path);
  const plugin = choices.views.find(
    (candidate) => candidate.id === viewId,
  )?.plugin;
  const tab: ShellTab = {
    id: `${attachment ? "attachment" : "file"}-${path}`,
    title: fileNameOf(path),
    icon: path.endsWith(".company") ? companyIcon : <FileIcon path={path} />,
  };
  let content: FileTabContent | undefined = fallback;
  if (plugin) {
    const pluginState: PluginViewContent =
      state === "error"
        ? { state, code: "plugin_timeout", onRetry: () => setState("ready") }
        : { state };
    content = {
      kind: "plugin",
      view: (
        <PluginView plugin={plugin} content={pluginState}>
          <PluginContentStandIn label={`${plugin.displayName} File screen`} />
        </PluginView>
      ),
    };
  }
  if (!content) throw new Error(`Missing file classification for ${path}`);
  return (
    <ShellWindow
      tabs={[channelTab, tab]}
      activeTabId={tab.id}
      sidebar={
        attachment ? undefined : (
          <FilesSidebar
            activePath={path}
            renderOpenWith={(target) => (
              <OpenWithMenu menu="context" {...choicesFor(target)} />
            )}
          />
        )
      }
    >
      <TabFrame>
        {attachment ? (
          <AttachmentTabHeader
            layout="wide"
            path={["Project A", "논의"]}
            name={tab.title}
            menuItems={
              <OpenWithMenu menu="dropdown" {...choices} separatorAfter />
            }
            {...attachmentActions}
          />
        ) : (
          <FileTabHeader
            layout="wide"
            projectName="Project A"
            path={path}
            source="local"
            client="desktop"
            branch={projectA.branch}
            hasCurrentIssue
            commentCount={2}
            icon={tab.icon}
            menuItems={
              plugin ? (
                <PluginFileMenuItems
                  openWith={choices}
                  onReload={() => setState("ready")}
                />
              ) : (
                <OpenWithMenu menu="dropdown" {...choices} />
              )
            }
          />
        )}
        <FileTabBody
          path={path}
          source={attachment ? "remote" : "local"}
          content={content}
          banners={
            banner && plugin
              ? [
                  {
                    kind: "plugin-release",
                    alert: <PluginReleaseBanner plugin={plugin} />,
                  },
                ]
              : []
          }
        />
      </TabFrame>
    </ShellWindow>
  );
}

async function checkChoices(
  canvasElement: HTMLElement,
  names: readonly string[],
  current?: string,
) {
  const popup = await openSubmenu(canvasElement);
  const rows = popup.getAllByRole("menuitem");
  await expect(rows).toHaveLength(names.length);
  for (const [index, name] of names.entries()) {
    const row = rows[index];
    if (!row) throw new Error(`Missing plugin choice: ${name}`);
    await expect(row.querySelector('[data-slot="plugin-icon"]')).toBeVisible();
    await expect(within(row).getByText(name, { exact: true })).toBeVisible();
    await expect(Boolean(within(row).queryByText("Default"))).toBe(index === 0);
    await expect(Boolean(within(row).queryByLabelText("Current"))).toBe(
      name === current,
    );
  }
  return popup;
}

const markdownOrder = ["Slides", "Markdown", "Release Notes"];

/** The one CRM registration adds Reload but no Open with submenu. */
export const FileTab: Story = {
  render: () => <FileTabWindow path="거래처/한빛.company" />,
  play: async ({ canvasElement }) => {
    await openMoreMenu(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await page.findByRole("menuitem", { name: /Reload/ });
    await expect(
      page.queryByRole("menuitem", { name: "Open with" }),
    ).toBeNull();
  },
};

export const FileTabOpenWith: Story = {
  render: () => (
    <FileTabWindow
      path="docs/spec.md"
      initialViewId={fileView(markdownPlugin).id}
    />
  ),
  play: async ({ canvasElement }) => {
    await openMoreMenu(canvasElement);
    const popup = await checkChoices(canvasElement, markdownOrder, "Markdown");
    await userEvent.click(popup.getByText("Release Notes", { exact: true }));
    await within(canvasElement).findByText("Release Notes File screen");
    await openMoreMenu(canvasElement);
    await checkChoices(canvasElement, markdownOrder, "Release Notes");
  },
};

/** PE-11 / CF-05: an open frame keeps Media when Pixel becomes the workspace default. */
export const ImageOpenWith: Story = {
  render: () => (
    <FileTabWindow
      path="docs/logo.png"
      initialViewId={fileView(mediaPlugin).id}
    />
  ),
  play: async ({ canvasElement }) => {
    const menuOrder = ["Pixel", "Canvas", "Media"];
    await openMoreMenu(canvasElement);
    const popup = await checkChoices(canvasElement, menuOrder, "Media");
    await userEvent.click(popup.getByText("Canvas", { exact: true }));
    await within(canvasElement).findByText("Canvas File screen");
    await openMoreMenu(canvasElement);
    await checkChoices(canvasElement, menuOrder, "Canvas");
  },
};

/** PA-16: a legacy PDF and the official PDF can have the same display name and icon. */
export const OpenWithAddressCollision: Story = {
  render: () => (
    <FileTabWindow
      path="docs/안내서.pdf"
      initialChoices={{
        views: [
          {
            kind: "plugin",
            id: "legacy-pdf",
            plugin: { ...pdfPlugin, name: "pdf" },
          },
          {
            kind: "plugin",
            id: "official-pdf",
            plugin: { ...pdfPlugin, name: "work-system-pdf" },
          },
          {
            kind: "plugin",
            id: "paper",
            plugin: { name: "paper", displayName: "Paper" },
          },
        ],
        defaultViewId: "paper",
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    await openMoreMenu(canvasElement);
    let popup = await openSubmenu(canvasElement);
    const official = popup.getByRole("menuitem", {
      name: /app:\/\/work-system-pdf/,
    });
    await expect(
      popup.getByRole("menuitem", { name: /app:\/\/pdf/ }),
    ).toBeVisible();
    await userEvent.click(official);
    await within(canvasElement).findByText("PDF File screen");
    await openMoreMenu(canvasElement);
    popup = await openSubmenu(canvasElement);
    await expect(
      within(
        popup.getByRole("menuitem", { name: /app:\/\/work-system-pdf/ }),
      ).getByLabelText("Current"),
    ).toBeVisible();
    await expect(
      within(
        popup.getByRole("menuitem", { name: /app:\/\/pdf/ }),
      ).queryByLabelText("Current"),
    ).toBeNull();
  },
};

export const FileTabNewRelease: Story = {
  render: () => <FileTabWindow path="거래처/한빛.company" banner />,
};

export const FileTabBuiltInLoading: Story = {
  render: () => (
    <FileTabWindow
      path="docs/img/diagram.png"
      initialViewId={fileView(mediaPlugin).id}
      initialState="loading"
    />
  ),
};

export const FileTabError: Story = {
  render: () => (
    <FileTabWindow
      path="docs/img/diagram.png"
      initialViewId={fileView(mediaPlugin).id}
      initialState="error"
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText("Couldn't open Media");
    await expect(canvas.queryByText("No preview available")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await canvas.findByText("Media File screen");
  },
};

export const UnsupportedFile: Story = {
  render: () => (
    <FileTabWindow
      path="assets/font.woff2"
      fallback={{ kind: "no-preview", size: 16_384 }}
    />
  ),
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByText("No preview available");
    await openMoreMenu(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await page.findByRole("menuitem", { name: "Open comments" });
    await expect(
      page.queryByRole("menuitem", { name: "Open with" }),
    ).toBeNull();
  },
};

export const ReadOnlyCode: Story = {
  render: () => (
    <FileTabWindow
      path="src/app.ts"
      fallback={{ kind: "code", contents: appSource }}
    />
  ),
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(
        canvasElement.querySelector('[data-slot="file-code"]'),
      ).toBeVisible(),
    );
    await expect(
      canvasElement.querySelector(
        '[data-slot="file-code"] [contenteditable="true"]',
      ),
    ).toBeNull();
  },
};

/** A UTF-8 text attachment with no matching File uses exactly the FV-03 view. */
export const AttachmentReadOnlyText: Story = {
  render: () => (
    <FileTabWindow
      path="notes.txt"
      attachment
      fallback={{ kind: "code", contents: "Project A\nRelease notes\n" }}
    />
  ),
  play: ReadOnlyCode.play,
};

export const AttachmentOpenWith: Story = {
  render: () => (
    <FileTabWindow
      path="guide.pdf"
      initialViewId={fileView(slidesPlugin).id}
      attachment
    />
  ),
  play: async ({ canvasElement }) => {
    await openMoreMenu(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    const trigger = await page.findByRole("menuitem", { name: "Open with" });
    const parent = trigger.closest<HTMLElement>('[role="menu"]');
    if (!parent) throw new Error("Attachment menu is missing");
    await expect(
      within(parent)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Open with", "Open thread", "Copy link"]);
    const popup = await checkChoices(
      canvasElement,
      ["PDF", "Slides"],
      "Slides",
    );
    await userEvent.click(popup.getByText("PDF", { exact: true }));
    await within(canvasElement).findByText("PDF File screen");
    await openMoreMenu(canvasElement);
    await checkChoices(canvasElement, ["PDF", "Slides"], "PDF");
  },
};

/** Retrying a non-default File must keep this installation in the attachment frame. */
export const AttachmentError: Story = {
  render: () => (
    <FileTabWindow
      path="README.md"
      attachment
      initialViewId={fileView(markdownPlugin).id}
      initialState="error"
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText("Couldn't open Markdown");
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await canvas.findByText("Markdown File screen");
    await openMoreMenu(canvasElement);
    await checkChoices(canvasElement, markdownOrder, "Markdown");
  },
};

const unsupportedAttachment = {
  id: "attachment-logs",
  name: "logs.zip",
  size: 16_384,
};
// The host checks current read access on each request before downloading original bytes.
const requestOriginal = fn<(id: string) => void>();
function downloadAttachment() {
  requestOriginal(unsupportedAttachment.id);
}

/** Opening a new unsupported attachment requests the original directly from the post. */
export const UnsupportedAttachmentCard: Story = {
  render: () => (
    <ShellWindow tabs={[channelTab, threadTab]} activeTabId={threadTab.id}>
      <ThreadDetailFrame
        channel="논의"
        composer={null}
        post={{
          author: jinsu,
          timestamp: "1 day ago",
          body: threadTab.title,
          sectionCounts: { replies: 0, shares: 0, issues: 0, files: 1 },
          attachments: (
            <Item
              variant="outline"
              size="sm"
              layout="horizontal"
              className="relative w-fit max-w-full"
            >
              <ItemMedia>
                <FileIcon path={unsupportedAttachment.name} />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  <button
                    type="button"
                    className="after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
                    onClick={downloadAttachment}
                  >
                    {unsupportedAttachment.name}
                  </button>
                </ItemTitle>
                <ItemDescription>
                  {formatFileSize(unsupportedAttachment.size)}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="relative">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Download"
                  onClick={downloadAttachment}
                >
                  <DownloadIcon />
                </Button>
              </ItemActions>
            </Item>
          ),
        }}
      >
        {null}
      </ThreadDetailFrame>
    </ShellWindow>
  ),
  play: async ({ canvasElement }) => {
    requestOriginal.mockClear();
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole("button", { name: unsupportedAttachment.name }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Download" }));
    await expect(requestOriginal.mock.calls).toEqual([
      [unsupportedAttachment.id],
      [unsupportedAttachment.id],
    ]);
    await expect(
      canvasElement.querySelector('[data-slot="tab"] [aria-current="page"]'),
    ).toHaveTextContent(threadTab.title);

    const page = within(canvasElement.ownerDocument.body);
    const original = canvasElement.querySelector('[data-slot="root-post"]');
    if (!(original instanceof HTMLElement))
      throw new Error("The original post is missing");
    await expect(
      within(original).queryByRole("button", { name: "Share" }),
    ).toBeNull();
    async function shareFromMenu() {
      await userEvent.click(
        await page.findByRole("menuitem", { name: /^Share\b/ }),
      );
      const dialog = await page.findByRole("dialog", { name: "Share thread" });
      await expect(dialog).toHaveTextContent(threadTab.title);
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Close" }),
      );
      await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
    }

    await openMoreMenu(canvasElement);
    await shareFromMenu();
    await userEvent.pointer({
      keys: "[MouseRight]",
      target: within(original).getByText(threadTab.title),
    });
    await shareFromMenu();
  },
};

/** A custom file in a floating tab (480): the narrow file header and the plugin view. */
export const FileTabFloating: Story = {
  name: "File tab, floating",
  render: () => {
    const path = "거래처/한빛.company";
    const slidesTab = pluginTab(slidesPlugin);
    return (
      <ShellWindow
        sidebar={<FilesSidebar activePath={path} />}
        tabs={[channelTab, slidesTab]}
        activeTabId={slidesTab.id}
        floating={{
          tab: { id: `file-${path}`, title: "한빛.company", icon: companyIcon },
          dialog: (
            <FloatingTabDialog
              title="한빛.company"
              header={
                <FileTabHeader
                  layout="narrow"
                  projectName="Project A"
                  path={path}
                  source="local"
                  client="desktop"
                  branch={projectA.branch}
                  hasCurrentIssue
                  commentCount={2}
                  icon={companyIcon}
                />
              }
            >
              <FileTabBody
                path={path}
                source="local"
                narrow
                banners={[
                  {
                    kind: "plugin-release",
                    alert: <PluginReleaseBanner plugin={crmPlugin} />,
                  },
                ]}
                content={{
                  kind: "plugin",
                  view: (
                    <PluginView plugin={crmPlugin} content={{ state: "ready" }}>
                      <PluginContentStandIn label="CRM File screen" />
                    </PluginView>
                  ),
                }}
              />
            </FloatingTabDialog>
          ),
        }}
      >
        <TabFrame>
          <PluginTab plugin={slidesPlugin} content={{ state: "ready" }} />
        </TabFrame>
      </ShellWindow>
    );
  },
};

/** A tree target outside the active frame has no current-view check. */
export const TreeOpenWith: Story = {
  render: () => <FileTabWindow path="docs/spec.md" />,
  play: async ({ canvasElement }) => {
    const openTreeMenu = async () => {
      const target = await waitFor(() => {
        const row = canvasElement.querySelector<HTMLElement>(
          '[data-tree-path="README.md"]',
        );
        if (!row) throw new Error("README.md is missing from Project Files");
        return row;
      });
      const rect = target.getBoundingClientRect();
      await fireEvent.contextMenu(target, {
        clientX: rect.left + 24,
        clientY: rect.top + rect.height / 2,
      });
    };
    await openTreeMenu();
    const page = within(canvasElement.ownerDocument.body);
    const trigger = await page.findByRole("menuitem", { name: "Open with" });
    const parent = trigger.closest<HTMLElement>('[role="menu"]');
    if (!parent) throw new Error("Project Files context menu is missing");
    const entries = within(parent).getAllByRole("menuitem");
    await expect(entries[entries.indexOf(trigger) - 1]).toHaveTextContent(
      "Open comments",
    );
    const popup = await checkChoices(canvasElement, markdownOrder);
    await userEvent.click(popup.getByText("Markdown", { exact: true }));
    await within(canvasElement).findByText("Markdown File screen");
    await expect(
      within(canvasElement).getByRole("navigation", { name: "Breadcrumb" }),
    ).toHaveTextContent("README.md");
    await openTreeMenu();
    await checkChoices(canvasElement, markdownOrder, "Markdown");
  },
};
