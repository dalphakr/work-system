import type { Meta, StoryObj } from "@storybook/react-vite";
import { ContextMenu } from "@work-system/ui/components/ui/context-menu";
import { FileTreeMenuContent } from "@work-system/ui/patterns/files/file-tree-menu";
import {
  projectA,
  projectAChanges,
  projectAPaths,
  projectARemotePaths,
  projectB,
  projects,
} from "@work-system/ui/patterns/files/files.fixtures";
import {
  ProjectFilesMenu,
  type ProjectFilesMenuProps,
} from "@work-system/ui/patterns/files/project-files-menu";
import { ProjectSwitcher } from "@work-system/ui/patterns/files/project-switcher";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { Building2Icon, ScrollTextIcon } from "lucide-react";
import { useState } from "react";
import {
  expect,
  fireEvent,
  fn,
  userEvent,
  waitFor,
  within,
} from "storybook/test";

/** Opens the right-click menu where a pointer would click on the row's name. */
async function rightClick(canvasElement: HTMLElement, name: string) {
  const label = await within(canvasElement).findByText(name);
  const rect = label.getBoundingClientRect();
  fireEvent.contextMenu(label, {
    clientX: rect.left + 24,
    clientY: rect.top + rect.height / 2,
  });
}

// 06 Project Files 사이드바 메뉴 and 프로젝트 전환 메뉴. There is no Figma
// reference frame, so the menu sits in the Sidebar of the shell stories.

const meta = {
  title: "Patterns/Files/Project Files Menu",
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

type MenuStoryProps = Partial<ProjectFilesMenuProps> & {
  layout?: "landscape" | "portrait";
};

/** The menu in the Sidebar, with folders, filter, and rename kept in story state. */
function FilesSidebar({ layout = "landscape", ...props }: MenuStoryProps) {
  const [filter, setFilter] = useState(props.filter ?? "");
  const [expandedPaths, setExpandedPaths] = useState<readonly string[]>(
    props.expandedPaths ?? ["docs"],
  );
  const [activePath, setActivePath] = useState(props.activePath);
  const [renamingPath, setRenamingPath] = useState(props.renamingPath);
  return (
    <Sidebar
      layout={layout}
      selectedAppId="project-files"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    >
      <ProjectFilesMenu
        projects={projects}
        projectId={projectA.id}
        client="desktop"
        writable
        defaultBranch="main"
        currentIssue={{ issueKey: "PRA-001", stage: "draft" }}
        currentIssueTitle="Redesign the client dashboard for mobile"
        issues={[
          {
            id: "issue-1",
            issueKey: "PRA-001",
            title: "Redesign the client dashboard for mobile",
          },
          {
            id: "issue-2",
            issueKey: "PRA-002",
            title: "Update the release notes",
          },
        ]}
        state="ready"
        paths={projectAPaths}
        changes={projectAChanges}
        {...props}
        filter={filter}
        onFilterChange={setFilter}
        expandedPaths={expandedPaths}
        onExpandedPathsChange={setExpandedPaths}
        activePath={activePath}
        onOpenFile={(path) => setActivePath(path)}
        renamingPath={renamingPath}
        onRename={() => setRenamingPath(undefined)}
        onRenameCancel={() => setRenamingPath(undefined)}
        onAction={(action, target) => {
          if (action === "rename" && target.kind !== "root") {
            setRenamingPath(target.path);
          }
        }}
      />
    </Sidebar>
  );
}

/** Local folder on the branch of the current issue PRA-001, with local changes. */
export const Local: Story = {
  render: () => <FilesSidebar activePath="docs/spec.md" />,
};

export const Main: Story = {
  render: () => (
    <FilesSidebar
      projects={[{ ...projectA, branch: "main" }, projectB]}
      currentIssue={undefined}
      changes={[]}
    />
  ),
};

export const LongProjectAndIssue: Story = {
  render: () => (
    <FilesSidebar
      projects={[
        {
          ...projectA,
          name: "Growth marketing and lifecycle campaigns 2027",
          key: "GROWTH",
          branch: "growth-128-win-back-email-sequence",
        },
      ]}
      currentIssue={{ issueKey: "GROWTH-128", stage: "open" }}
      currentIssueTitle="Win-back email sequence"
      issues={[
        {
          id: "growth-131",
          issueKey: "GROWTH-131",
          title: "Spring promotion landing page",
        },
      ]}
    />
  ),
};

export const Switching: Story = {
  render: () => <FilesSidebar switching />,
};

export const ReadOnly: Story = {
  render: () => <FilesSidebar writable={false} />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("img", { name: "Current issue: PRA-001" }),
    ).toBeVisible();
    await expect(canvas.getByLabelText("Read only")).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: /Current issue:/ }),
    ).toBeNull();
  },
};

async function openIssueSelector(element: HTMLElement) {
  await userEvent.click(
    within(element).getByRole("button", { name: "Current issue: PRA-001" }),
  );
  return within(element.ownerDocument.body).findByRole("dialog", {
    name: "Change current issue",
  });
}

export const IssuePicker: Story = {
  render: () => <FilesSidebar />,
  play: async ({ canvasElement }) => {
    const menu = within(await openIssueSelector(canvasElement));
    await expect(menu.getByRole("option", { name: /PRA-001/ })).toHaveAttribute(
      "data-checked",
      "true",
    );
    await expect(menu.getByRole("option", { name: "main" })).toBeVisible();
  },
};

export const IssuesLoading: Story = {
  render: () => <FilesSidebar issuesState="loading" />,
  play: async ({ canvasElement }) => {
    await openIssueSelector(canvasElement);
  },
};

export const IssuesError: Story = {
  render: () => <FilesSidebar issuesState="error" />,
  play: async ({ canvasElement }) => {
    await openIssueSelector(canvasElement);
  },
};

export const NoOtherIssues: Story = {
  render: () => <FilesSidebar issues={[]} />,
  play: async ({ canvasElement }) => {
    await openIssueSelector(canvasElement);
  },
};

/** No current issue: the source row shows the checked-out branch (P-046). */
export const LocalBranchWithoutIssue: Story = {
  render: () => (
    <FilesSidebar
      projects={[{ ...projectA, branch: "experiment" }, projectB]}
      currentIssue={undefined}
      activePath="README.md"
    />
  ),
};

/** Local runtime disconnected: the remote default branch, read only. File operations are disabled. */
export const RemoteRuntimeDisconnected: Story = {
  render: () => (
    <FilesSidebar
      client="runtime-disconnected"
      projects={[{ ...projectA, source: "remote", branch: "main" }, projectB]}
      paths={projectARemotePaths}
      expandedPaths={["docs", "docs/img"]}
      activePath="docs/img/diagram.png"
    />
  ),
};

/** Flow 1, step 3: the desktop tree reads GitHub until the member links a folder. */
export const BeforeLinkingFolder: Story = {
  play: async ({ mount, userEvent, canvasElement }) => {
    const onLinkFolder = fn();
    const canvas = await mount(
      <FilesSidebar
        client="desktop"
        projects={[{ ...projectA, source: "remote", branch: "main" }, projectB]}
        paths={projectARemotePaths}
        currentIssue={undefined}
        onLinkFolder={onLinkFolder}
      />,
    );
    await expect(canvas.getByLabelText("Read only")).toBeVisible();
    await userEvent.click(
      canvas.getByRole("button", { name: `Project: ${projectA.name}` }),
    );
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(
      await page.findByRole("option", { name: "Connect local folder…" }),
    );
    await expect(onLinkFolder).toHaveBeenCalledOnce();
  },
};

/** GitHub sent part of the tree. */
export const RemoteTruncated: Story = {
  render: () => (
    <FilesSidebar
      client="runtime-disconnected"
      projects={[{ ...projectA, source: "remote", branch: "main" }, projectB]}
      paths={projectARemotePaths}
      truncated
    />
  ),
};

/** Filter: matching files and their folders, all open (FS-11). */
export const Filtered: Story = {
  render: () => <FilesSidebar filter="dashboard" />,
};

export const FilterWithoutMatches: Story = {
  render: () => <FilesSidebar filter="invoice" />,
};

export const Loading: Story = {
  render: () => <FilesSidebar state="loading" />,
};

export const LoadingProjects: Story = {
  render: () => <FilesSidebar projects={[]} projectId="" state="loading" />,
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.queryByText("No projects yet")).toBeNull();
    await expect(
      canvasElement.querySelector('[data-slot="file-tree-skeleton"]')?.children,
    ).toHaveLength(8);
  },
};

export const ProjectListError: Story = {
  render: () => <FilesSidebar projects={[]} projectId="" state="error" />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await expect(canvas.queryByText("No projects yet")).toBeNull();
  },
};

export const LoadError: Story = {
  render: () => (
    <FilesSidebar
      state="error"
      projects={[{ ...projectA, source: "remote", branch: "main" }, projectB]}
      errorDescription="GitHub can't access acme/project-a"
    />
  ),
};

/** The linked local folder is gone (03 LF-06). */
export const FolderNotFound: Story = {
  render: () => <FilesSidebar state="folder-missing" />,
};

export const EmptyRepository: Story = {
  render: () => (
    <FilesSidebar paths={[]} changes={[]} currentIssue={undefined} />
  ),
};

export const NoProjects: Story = {
  render: () => <FilesSidebar projects={[]} />,
};

/** Rename in the row (FL-13). Enter with a name in use shows the error under the row. */
export const RenameWithNameInUse: Story = {
  render: () => <FilesSidebar renamingPath="docs/guide.pdf" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole("textbox", {
      name: "Rename guide.pdf",
    });
    await userEvent.clear(input);
    await userEvent.type(input, "spec.md{Enter}");
    const alert = await canvas.findByRole("alert");
    const next = input.closest('[role="treeitem"]')?.nextElementSibling;
    await expect(next).toBeVisible();
    if (next)
      await waitFor(() =>
        expect(alert.getBoundingClientRect().bottom).toBeLessThanOrEqual(
          next.getBoundingClientRect().top,
        ),
      );
  },
};

/** The portrait Sidebar gives the menu the full sidebar width. */
export const Portrait: Story = {
  render: () => <FilesSidebar layout="portrait" activePath="docs/spec.md" />,
};

/** Right-click on a file with a local change. */
export const FileMenu: Story = {
  render: () => <FilesSidebar activePath="docs/spec.md" />,
  play: ({ canvasElement }) => rightClick(canvasElement, "README.md"),
};

/** Right-click on a folder. */
export const FolderMenu: Story = {
  render: () => <FilesSidebar />,
  play: ({ canvasElement }) => rightClick(canvasElement, "docs"),
};

/** A plugin's file type (07 CF-01): 거래처/한빛.company is one row with the type's icon, and folders offer the Company template. */
export const CustomFileType: Story = {
  render: () => (
    <FilesSidebar
      paths={[...projectAPaths, "거래처/한빛.company", "거래처/README.md"]}
      expandedPaths={["거래처", "docs"]}
      activePath="docs/spec.md"
      customFileTypes={[
        { extension: "company", name: "Company", icon: <Building2Icon /> },
      ]}
    />
  ),
  play: ({ canvasElement }) => rightClick(canvasElement, "거래처"),
};

/** Two detected types can provide different icons for the same extension (07 CF-03). */
export const CustomFileIconsByPath: Story = {
  render: () => {
    const icons = new Map([
      [
        "거래처/한빛.company",
        <Building2Icon aria-hidden data-testid="crm-icon" />,
      ],
      [
        "거래처/계약.company",
        <ScrollTextIcon aria-hidden data-testid="contract-icon" />,
      ],
    ]);
    return (
      <FilesSidebar
        paths={[...icons.keys(), "거래처/notes.company"]}
        changes={[]}
        expandedPaths={["거래처"]}
        customFileTypes={[
          { extension: "company", name: "Company", icon: <Building2Icon /> },
        ]}
        renderFileIcon={(path) => icons.get(path)}
      />
    );
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const crm = await canvas.findByRole("treeitem", { name: "한빛.company" });
    const contract = await canvas.findByRole("treeitem", {
      name: "계약.company",
    });
    const notes = await canvas.findByRole("treeitem", {
      name: "notes.company",
    });
    await expect(within(crm).getByTestId("crm-icon")).toBeVisible();
    await expect(within(contract).getByTestId("contract-icon")).toBeVisible();
    await expect(notes.querySelector("svg.lucide-file")).toBeVisible();

    await rightClick(canvasElement, "거래처");
    const page = within(canvasElement.ownerDocument.body);
    const trigger = await page.findByRole("menuitem", {
      name: "New from template",
    });
    await userEvent.hover(trigger);
    const company = await page.findByRole("menuitem", {
      name: /Company…\s*\.company/,
    });
    await waitFor(() => expect(company).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
  },
};

const sampleTemplates = [
  { extension: "pdf", name: "PDF document", icon: <ScrollTextIcon /> },
  { extension: "company", name: "Company", icon: <Building2Icon /> },
];

export const EmptyAreaTemplates: Story = {
  render: () => (
    <ContextMenu defaultOpen>
      <FileTreeMenuContent
        target={{ kind: "root" }}
        source="local"
        client="desktop"
        customFileTypes={sampleTemplates}
      />
    </ContextMenu>
  ),
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = await page.findByRole("menuitem", {
      name: "New from template",
    });
    await waitFor(() => expect(trigger).toBeVisible());
    trigger.focus();
    await userEvent.keyboard("{ArrowRight}");
    const first = await page.findByRole("menuitem", {
      name: /Company…\s*\.company/,
    });
    await waitFor(() => expect(first).toHaveFocus());
  },
};

export const DisconnectedTemplates: Story = {
  render: () => (
    <ContextMenu defaultOpen>
      <FileTreeMenuContent
        target={{ kind: "root" }}
        source="remote"
        client="runtime-disconnected"
        customFileTypes={sampleTemplates}
      />
    </ContextMenu>
  ),
};

export const PinnedTemplates: Story = {
  render: () => (
    <ContextMenu defaultOpen>
      <FileTreeMenuContent
        target={{ kind: "folder", path: "docs" }}
        source="local"
        client="desktop"
        readOnlySnapshot
        customFileTypes={sampleTemplates}
      />
    </ContextMenu>
  ),
};

/** File menu with the local runtime disconnected: file operations are disabled with a Tooltip (FL-10). */
export const FileMenuRuntimeDisconnected: Story = {
  render: () => (
    <ContextMenu defaultOpen>
      <FileTreeMenuContent
        target={{ kind: "file", path: "docs/spec.md" }}
        source="remote"
        client="runtime-disconnected"
      />
    </ContextMenu>
  ),
};

/** Right-click on the empty area of the tree. */
export const EmptyAreaMenu: Story = {
  render: () => (
    <ContextMenu defaultOpen>
      <FileTreeMenuContent
        target={{ kind: "root" }}
        source="local"
        client="desktop"
      />
    </ContextMenu>
  ),
};

/** The desktop project picker with Project A linked to a local folder. */
export const ProjectSwitcherOpen: Story = {
  render: () => (
    <div className="px-1 pt-12">
      <ProjectSwitcher
        defaultOpen
        projects={projects}
        selectedId={projectA.id}
        client="desktop"
      />
    </div>
  ),
};

/** With the local runtime disconnected the local folder item is disabled. */
export const ProjectSwitcherRuntimeDisconnected: Story = {
  render: () => (
    <div className="px-1 pt-12">
      <ProjectSwitcher
        defaultOpen
        projects={[{ ...projectA, source: "remote", branch: "main" }, projectB]}
        selectedId={projectA.id}
        client="runtime-disconnected"
      />
    </div>
  ),
};
