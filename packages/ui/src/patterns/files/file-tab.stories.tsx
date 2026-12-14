import type { Meta, StoryObj } from "@storybook/react-vite";
import type { FileBanner } from "@work-system/ui/patterns/files/file-banner";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import {
  FileTabBody,
  type FileTabContent,
} from "@work-system/ui/patterns/files/file-tab-body";
import {
  FileTabHeader,
  type FileTabHeaderProps,
  fileTabWindowHeader,
} from "@work-system/ui/patterns/files/file-tab-header";
import {
  appSource,
  markdownFileContent,
  pluginFileContent,
  projectA,
  projectAChanges,
  projectAPaths,
  projectARemotePaths,
  projects,
} from "@work-system/ui/patterns/files/files.fixtures";
import type { LocalChange } from "@work-system/ui/patterns/files/files-types";
import { ProjectFilesMenu } from "@work-system/ui/patterns/files/project-files-menu";
import { CrmCompanyDetail } from "@work-system/ui/patterns/plugin/crm-example";
import {
  companyIcon,
  crmMembers,
  crmPlugin,
  hanbit,
  mediaPlugin,
  pdfPlugin,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { pluginFileTabPane } from "@work-system/ui/patterns/plugin/plugin-file-tab-body";
import { PluginViewerBody } from "@work-system/ui/screens/plugin/builtin-file-views";
import { viewerSamples } from "@work-system/ui/screens/plugin/builtin-views.fixtures";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import {
  DrawerTab,
  FloatingTabDialog,
  TabFrame,
} from "@work-system/ui/shell/tab-frame";
import { useState } from "react";
import { expect, fireEvent, fn, waitFor, within } from "storybook/test";

// 06 파일 탭. There is no Figma reference frame, so the tab sits in the
// 1728×1084 shell of the AppShell stories with the Project Files menu.

const meta = {
  title: "Patterns/Files/File Tab",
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

type StoryHeader = Partial<FileTabHeaderProps> & { path: string };

type FileTabStoryProps = StoryHeader & {
  content: FileTabContent;
  banners?: FileBanner[];
  onRetry?: () => void;
};

function fileTab(path: string): ShellTab {
  return {
    id: `file-${path}`,
    title: path.slice(path.lastIndexOf("/") + 1),
    icon: <FileIcon path={path} />,
  };
}

function headerProps(props: StoryHeader): FileTabHeaderProps {
  return {
    layout: "wide",
    projectName: "Project A",
    source: "local",
    client: "desktop",
    branch: projectA.branch,
    hasCurrentIssue: true,
    commentCount: 3,
    change: projectAChanges.find((change) => change.path === props.path),
    ...props,
  };
}

const localPaths = [
  ...projectAPaths,
  ...Object.values(viewerSamples).map(({ path }) => path),
];

function FilesSidebar({
  activePath,
  header,
}: {
  activePath?: string;
  /** The tab's source and branch, so the menu matches the header. */
  header?: FileTabHeaderProps;
}) {
  const folders = activePath?.split("/").slice(0, -1) ?? [];
  const source = header?.source ?? "local";
  const branch = header?.branch ?? projectA.branch;
  const hasCurrentIssue = header?.hasCurrentIssue ?? true;
  return (
    <Sidebar
      selectedAppId="project-files"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    >
      {activePath && (
        <ProjectFilesMenu
          projects={projects.map((project) =>
            project.id === projectA.id
              ? { ...project, source, branch }
              : project,
          )}
          projectId={projectA.id}
          client={header?.client ?? "desktop"}
          currentIssue={
            hasCurrentIssue
              ? { issueKey: "PRA-001", stage: "draft" }
              : undefined
          }
          state="ready"
          paths={source === "remote" ? projectARemotePaths : localPaths}
          changes={projectAChanges}
          filter=""
          expandedPaths={folders.map((_, index) =>
            folders.slice(0, index + 1).join("/"),
          )}
          activePath={activePath}
        />
      )}
    </Sidebar>
  );
}

/** A main tab with the file. */
function FileTabWindow({
  content,
  banners,
  onRetry,
  ...props
}: FileTabStoryProps) {
  const tab = fileTab(props.path);
  const header = headerProps(props);
  const canRead = content.kind !== "no-access";
  const filePane = canRead
    ? tab
    : { id: tab.id, ...pluginFileTabPane("none", tab) };
  return (
    <AppShell
      sidebar={
        <FilesSidebar
          activePath={canRead ? props.path : undefined}
          header={header}
        />
      }
      tabs={[channelTab, filePane]}
      activeTabId={tab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        {canRead && <FileTabHeader {...header} />}
        <FileTabBody
          path={props.path}
          source={props.source ?? "local"}
          content={content}
          banners={banners}
          onRetry={onRetry}
        />
      </TabFrame>
    </AppShell>
  );
}

const specMarkdown = markdownFileContent();

/** Markdown on the branch of the current issue PRA-001. */
export const Markdown: Story = {
  render: () => <FileTabWindow path="docs/spec.md" content={specMarkdown} />,
};

/** No comments yet: Comments shows 0 (06 file tab header, completion condition 5.1). */
export const NoComments: Story = {
  render: () => (
    <FileTabWindow
      path="docs/spec.md"
      content={specMarkdown}
      commentCount={0}
    />
  ),
  play: async ({ canvasElement }) => {
    const comments = within(canvasElement).getByRole("button", {
      name: /^Comments/,
    });
    await expect(comments).toHaveTextContent("0");
  },
};

/** FB-03 on the default branch: the header shows the branch, and the first edit shows the banner. */
export const EditingOnDefaultBranch: Story = {
  render: () => (
    <FileTabWindow
      path="README.md"
      branch="main"
      hasCurrentIssue={false}
      content={specMarkdown}
      banners={[
        { kind: "editing-without-issue", branch: "main", defaultBranch: true },
      ]}
    />
  ),
};

/** FB-03 on a branch that no issue uses (P-046). */
export const EditingOnOtherBranch: Story = {
  render: () => (
    <FileTabWindow
      path="README.md"
      branch="experiment"
      hasCurrentIssue={false}
      content={specMarkdown}
      banners={[
        {
          kind: "editing-without-issue",
          branch: "experiment",
          defaultBranch: false,
        },
      ]}
    />
  ),
};

/** FE-11. The failed save comes before the branch notice. */
export const SaveFailed: Story = {
  render: () => (
    <FileTabWindow
      path="README.md"
      branch="main"
      hasCurrentIssue={false}
      content={specMarkdown}
      banners={[
        { kind: "editing-without-issue", branch: "main", defaultBranch: true },
        { kind: "save-failed" },
      ]}
    />
  ),
};

/** FE-10 with unsaved edits. */
export const ChangedOnDisk: Story = {
  render: () => (
    <FileTabWindow
      path="docs/spec.md"
      content={specMarkdown}
      banners={[{ kind: "changed-on-disk" }]}
    />
  ),
};

export const DeletedOnDisk: Story = {
  render: () => (
    <FileTabWindow
      path="docs/spec.md"
      content={specMarkdown}
      banners={[{ kind: "deleted-on-disk" }]}
    />
  ),
};

/** Remote: the default branch from GitHub, read only. */
export const RemoteReadOnly: Story = {
  render: () => (
    <FileTabWindow
      path="docs/spec.md"
      source="remote"
      client="runtime-disconnected"
      branch="main"
      hasCurrentIssue={false}
      content={specMarkdown}
    />
  ),
};

const renamed: LocalChange = {
  path: "docs/meeting-notes.md",
  status: "renamed",
  originalPath: "docs/notes.md",
};

/** Renamed: the Badge Tooltip shows the original path. */
export const Renamed: Story = {
  render: () => (
    <FileTabWindow
      path={renamed.path}
      change={renamed}
      content={specMarkdown}
    />
  ),
};

/** Text and code with the lines of the location (FV-03, FV-09). */
export const Code: Story = {
  render: () => (
    <FileTabWindow
      path="src/app.ts"
      content={{
        kind: "code",
        contents: appSource,
        lines: { start: 6, end: 10 },
      }}
    />
  ),
};

function viewerFileContent(format: keyof typeof viewerSamples) {
  const { officialKind, resource } = viewerSamples[format];
  return pluginFileContent(
    officialKind === "pdf" ? pdfPlugin : mediaPlugin,
    <main className="flex size-full min-h-0 flex-col overflow-hidden">
      <PluginViewerBody entry="file" resource={resource} />
    </main>,
  );
}

export const Image: Story = {
  render: () => (
    <FileTabWindow
      path={viewerSamples.image.path}
      content={viewerFileContent("image")}
    />
  ),
};

export const Pdf: Story = {
  render: () => (
    <FileTabWindow
      path={viewerSamples.pdf.path}
      content={viewerFileContent("pdf")}
    />
  ),
};

/** FV-05/08: restoring a page updates the badge; user scrolling also updates the File location. */
export const PdfUserPageChange: Story = {
  play: async ({ mount, canvasElement }) => {
    const onUserPageChange = fn();
    await mount(
      <FileTabWindow
        path={viewerSamples.pdf.path}
        content={pluginFileContent(
          pdfPlugin,
          <PluginViewerBody
            entry="file"
            resource={{
              ...viewerSamples.pdf.resource,
              page: 3,
              onUserPageChange,
            }}
          />,
        )}
      />,
    );
    const scroller = await waitFor(() => {
      const frame = canvasElement.querySelector<HTMLIFrameElement>(
        "iframe[data-slot=plugin-story-iframe]",
      );
      const body = frame?.contentDocument?.body;
      if (!body) throw new Error("Waiting for the PDF frame");
      return within(body).getByRole("region", { name: "PDF pages" });
    });
    const canvas = within(scroller.ownerDocument.body);
    const pages = scroller.querySelectorAll<HTMLElement>("[data-pdf-page]");
    function scrollToPage(page: number) {
      const item = pages[page - 1];
      if (!item) throw new Error(`Missing PDF page ${page}`);
      const bounds = item.getBoundingClientRect();
      scroller.scrollTop +=
        bounds.top +
        bounds.height / 2 -
        (scroller.getBoundingClientRect().top + scroller.clientHeight / 2);
    }

    await expect(await canvas.findByText("3 / 3")).toBeVisible();
    await expect(onUserPageChange).not.toHaveBeenCalled();
    // The scroll offset may change before the wheel event reaches the viewer.
    scrollToPage(2);
    fireEvent.wheel(scroller, { deltaY: -100 });
    await expect(await canvas.findByText("2 / 3")).toBeVisible();
    await expect(onUserPageChange).toHaveBeenNthCalledWith(1, 2);
    fireEvent.scroll(scroller);
    await expect(onUserPageChange).toHaveBeenCalledTimes(1);
    fireEvent.wheel(scroller, { deltaY: 100 });
    scrollToPage(3);
    await expect(await canvas.findByText("3 / 3")).toBeVisible();
    await expect(onUserPageChange).toHaveBeenNthCalledWith(2, 3);
    scroller.focus();
    fireEvent.keyDown(scroller, { key: "Home" });
    scrollToPage(1);
    await expect(await canvas.findByText("1 / 3")).toBeVisible();
    await expect(onUserPageChange).toHaveBeenNthCalledWith(3, 1);
    await expect(onUserPageChange).toHaveBeenCalledTimes(3);
  },
};

export const Audio: Story = {
  render: () => (
    <FileTabWindow
      path={viewerSamples.audio.path}
      content={viewerFileContent("audio")}
    />
  ),
};

export const Video: Story = {
  render: () => (
    <FileTabWindow
      path={viewerSamples.video.path}
      content={viewerFileContent("video")}
    />
  ),
};

/** A custom File uses the same host slot as the built-in packages (07 CF-06). */
export const PluginBody: Story = {
  render: () => (
    <FileTabWindow
      path="거래처/한빛.company"
      icon={companyIcon}
      content={pluginFileContent(
        crmPlugin,
        <CrmCompanyDetail company={hanbit} members={crmMembers} />,
      )}
    />
  ),
};

/** File acquisition, before the Markdown plugin starts. */
export const LoadingMarkdown: Story = {
  render: () => (
    <FileTabWindow path="docs/spec.md" content={{ kind: "loading" }} />
  ),
};

export const LoadingImage: Story = {
  render: () => (
    <FileTabWindow path="docs/img/diagram.png" content={{ kind: "loading" }} />
  ),
};

function MarkdownLoadError({
  failure,
}: {
  failure: "File read" | "Plugin startup";
}) {
  const [retried, setRetried] = useState(false);
  const retry = () => setRetried(true);
  let content: FileTabContent = specMarkdown;
  if (!retried) {
    content =
      failure === "File read"
        ? { kind: "error" }
        : markdownFileContent({ status: { state: "error", onRetry: retry } });
  }
  return (
    <FileTabWindow path="docs/spec.md" content={content} onRetry={retry} />
  );
}

export const LoadError: StoryObj<typeof MarkdownLoadError> = {
  args: { failure: "File read" },
  argTypes: {
    failure: { control: "radio", options: ["File read", "Plugin startup"] },
  },
  render: ({ failure }) => (
    <MarkdownLoadError key={failure} failure={failure} />
  ),
};

/** FV-10: the path is not on the branch, and its comments have posts. */
export const NotFound: Story = {
  render: () => (
    <FileTabWindow
      path="docs/old-plan.md"
      content={{ kind: "not-found", branch: "main", hasComments: true }}
    />
  ),
};

export const NoAccess: Story = {
  render: () => (
    <FileTabWindow path="docs/spec.md" content={{ kind: "no-access" }} />
  ),
};

/** FV-02 on a local folder. */
export const TooLarge: Story = {
  render: () => (
    <FileTabWindow
      path="docs/research-export.pdf"
      content={{ kind: "too-large", size: 73_400_320 }}
    />
  ),
};

/** A remote binary without a matching File registration. */
export const NoPreview: Story = {
  render: () => (
    <FileTabWindow
      path="assets/font.woff2"
      source="remote"
      client="runtime-disconnected"
      branch="main"
      hasCurrentIssue={false}
      content={{ kind: "no-preview", size: 48_200 }}
    />
  ),
};

/** A PDF on a device without the project's local folder (06 FV-14, 07 CF-26). */
export const LinkFolder: Story = {
  render: () => (
    <FileTabWindow
      path="docs/안내서.pdf"
      source="remote"
      branch="main"
      hasCurrentIssue={false}
      content={{ kind: "link-folder" }}
    />
  ),
};

const widgetPath = "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx";

/** Split view: the narrow pane folds the folders into the … menu. */
export const SplitView: Story = {
  render: () => {
    const left = fileTab("docs/spec.md");
    const tab: ShellTab = { ...left, split: fileTab(widgetPath) };
    return (
      <AppShell
        sidebar={<FilesSidebar activePath={widgetPath} />}
        tabs={[channelTab, tab]}
        activeTabId={tab.id}
        floatingTabs={exampleFloatingTabs}
      >
        <TabFrame>
          <FileTabHeader {...headerProps({ path: "docs/spec.md" })} />
          <FileTabBody
            path="docs/spec.md"
            source="local"
            content={specMarkdown}
          />
        </TabFrame>
        <TabFrame>
          <FileTabHeader {...headerProps({ path: widgetPath })} />
          <FileTabBody
            path={widgetPath}
            source="local"
            content={{ kind: "code", contents: appSource }}
          />
        </TabFrame>
      </AppShell>
    );
  },
};

/** Floating tab: the narrow header with the folded path. */
export const FloatingTab: Story = {
  render: () => {
    const tab = fileTab("docs/spec.md");
    return (
      <AppShell
        sidebar={<FilesSidebar activePath="docs/spec.md" />}
        tabs={[channelTab]}
        activeTabId={channelTab.id}
        floatingTabs={[tab, exampleFloatingTabs[1] ?? tab]}
        openFloatingTabId={tab.id}
        floatingTab={
          <FloatingTabDialog
            title={tab.title}
            {...fileTabWindowHeader({
              ...headerProps({ path: "docs/spec.md" }),
              layout: "narrow",
              branch: "main",
              hasCurrentIssue: false,
            })}
          >
            <FileTabBody
              path="docs/spec.md"
              source="local"
              narrow
              content={markdownFileContent({ narrow: true })}
            />
          </FloatingTabDialog>
        }
      >
        <TabFrame />
      </AppShell>
    );
  },
};

/** Drawer tab: the wide path buttons, folded from the start. */
export const DrawerTabFile: Story = {
  name: "Drawer Tab",
  render: () => (
    <AppShell
      sidebar={<FilesSidebar activePath={viewerSamples.image.path} />}
      tabs={[channelTab]}
      activeTabId={channelTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        <DrawerTab
          title={viewerSamples.image.resource.name}
          {...fileTabWindowHeader({
            ...headerProps({ path: viewerSamples.image.path }),
            layout: "drawer",
          })}
        >
          <FileTabBody
            path={viewerSamples.image.path}
            source="local"
            narrow
            content={viewerFileContent("image")}
          />
        </DrawerTab>
      </TabFrame>
    </AppShell>
  ),
};
