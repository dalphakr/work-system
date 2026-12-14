import type { Meta, StoryObj } from "@storybook/react-vite";
import { Composer } from "@work-system/ui/patterns/composer/composer";
import {
  FileCommentHighlight,
  FileCommentQuote,
  FileCommentsBody,
  type FileCommentsContent,
  FileCommentsHeader,
  FileCommentsJoinBar,
  fileCommentsWindowHeader,
} from "@work-system/ui/patterns/files/file-comments";
import { FileTabBody } from "@work-system/ui/patterns/files/file-tab-body";
import {
  FileTabHeader,
  fileTabWindowHeader,
} from "@work-system/ui/patterns/files/file-tab-header";
import {
  markdownFileContent,
  projectA,
} from "@work-system/ui/patterns/files/files.fixtures";
import { pluginFileTabPane } from "@work-system/ui/patterns/plugin/plugin-file-tab-body";
import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { channelContextBar } from "@work-system/ui/screens/thread/reference-window.fixtures";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  pinnedApps,
  StoryWindow,
  specFileTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import {
  DrawerTab,
  FloatingTabDialog,
  TabFrame,
} from "@work-system/ui/shell/tab-frame";
import { MessageCircleIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";

// 06 파일의 댓글창. The Comments button of a file tab opens it as a side
// Drawer tab (P-042, FC-12). Composer size and thread size follow the shell's
// Drawer story.

const meta = {
  title: "Patterns/Files/File Comments",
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

const specPath = "docs/spec.md";

function specThreads(size: ThreadSize) {
  return (
    <>
      <ThreadRow
        size={size}
        author={anna}
        timestamp="2 hours ago"
        actions={
          <ThreadActions
            context="channel"
            replies={{ count: 2, people: [jinsu, james] }}
          />
        }
      >
        <ThreadBody>
          <FileCommentQuote text="Cards stack in one column below 640px. The daily and weekly metrics widgets share one card with a segmented control." />
          <p>Should the segmented control remember the last choice per user?</p>
        </ThreadBody>
      </ThreadRow>
      <ThreadRow
        size={size}
        author={james}
        timestamp="Yesterday"
        status="outdated"
        actions={<ThreadActions context="channel" />}
      >
        <ThreadBody>
          <FileCommentQuote
            outdated
            text="Show the last sync time in the footer."
          />
          <p>The footer is hidden on phones. Can we move this up?</p>
        </ThreadBody>
      </ThreadRow>
      <ThreadRow
        size={size}
        author={jinsu}
        timestamp="Nov 18"
        actions={<ThreadActions context="channel" />}
      >
        <ThreadBody>
          <p>I'll share the first mobile mockups here before Monday.</p>
        </ThreadBody>
      </ThreadRow>
    </>
  );
}

function commentsComposer(size: "standard" | "floating") {
  return (
    <Composer
      size={size}
      placeholder="Comment on spec.md"
      contextBar={channelContextBar}
    />
  );
}

function FilesSidebar({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <Sidebar
      collapsed={collapsed}
      selectedAppId="project-files"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    />
  );
}

/** The file tab with its comments in the side Drawer. */
function DrawerWindow({
  content,
  deletedOnBranch,
  missingOnBranch,
  footer,
  onRetry,
}: {
  content: FileCommentsContent;
  onRetry?: () => void;
  deletedOnBranch?: string;
  missingOnBranch?: string;
  footer?: ReactNode;
}) {
  // Mirror the app's closed overlay below its desktop breakpoint.
  const [narrow, setNarrow] = useState(
    () => window.matchMedia("(width < 1024px)").matches,
  );
  useLayoutEffect(() => {
    const media = window.matchMedia("(width < 1024px)");
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const canRead = content.state !== "no-access";
  const absentBranch = deletedOnBranch ?? missingOnBranch;
  const source = absentBranch ? "remote" : "local";
  const fileTab = canRead
    ? specFileTab
    : { id: specFileTab.id, ...pluginFileTabPane("none", specFileTab) };
  return (
    <AppShell
      sidebarCollapsed={narrow}
      sidebar={<FilesSidebar collapsed={narrow} />}
      tabs={[fileTab, channelTab]}
      activeTabId={fileTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        {canRead && (
          <FileTabHeader
            layout="wide"
            projectName="Project A"
            path={specPath}
            source={source}
            client="desktop"
            branch={absentBranch ?? projectA.branch}
            hasCurrentIssue
            commentCount={3}
          />
        )}
        <FileTabBody
          path={specPath}
          source={source}
          content={
            !canRead
              ? { kind: "no-access" }
              : absentBranch
                ? { kind: "not-found", branch: absentBranch, hasComments: true }
                : markdownFileContent()
          }
        />
        <DrawerTab
          title={canRead ? "spec.md | Comments" : "Comments"}
          {...(canRead
            ? fileCommentsWindowHeader({
                layout: "drawer",
                projectName: projectA.name,
                path: specPath,
              })
            : { header: null })}
          footer={
            canRead ? (footer ?? commentsComposer("floating")) : undefined
          }
        >
          <FileCommentsBody
            size="floating"
            path={specPath}
            content={content}
            onRetry={onRetry}
            deletedOnBranch={deletedOnBranch}
            missingOnBranch={missingOnBranch}
          />
        </DrawerTab>
      </TabFrame>
    </AppShell>
  );
}

/** FC-12: Comments opens the file's comments in the Drawer. Pinned threads show their quote (FA-07). */
export const InDrawer: Story = {
  render: () => (
    <DrawerWindow
      content={{ state: "ready", threads: specThreads("floating") }}
    />
  ),
};

export const Empty: Story = {
  render: () => <DrawerWindow content={{ state: "empty" }} />,
};

export const Loading: Story = {
  render: () => <DrawerWindow content={{ state: "loading" }} />,
};

function FailedComments() {
  const [failed, setFailed] = useState(true);
  return (
    <DrawerWindow
      content={
        failed
          ? { state: "error" }
          : { state: "ready", threads: specThreads("floating") }
      }
      onRetry={() => setFailed(false)}
    />
  );
}

export const LoadError: Story = {
  render: () => <FailedComments />,
};

export const NoAccess: Story = {
  render: () => <DrawerWindow content={{ state: "no-access" }} />,
};

/** Someone outside the public project reads the comments and sees the join bar. */
export const NotProjectMember: Story = {
  render: () => (
    <DrawerWindow
      content={{ state: "ready", threads: specThreads("floating") }}
      footer={<FileCommentsJoinBar projectName="Project A" />}
    />
  ),
};

/** FC-10: the file is gone from the default branch, and the threads stay. */
export const FileDeleted: Story = {
  render: () => (
    <DrawerWindow
      content={{ state: "ready", threads: specThreads("floating") }}
      deletedOnBranch="main"
    />
  ),
};

/** A second device can read the comments on a file that only exists locally for its author. */
export const FileNotOnBranch: Story = {
  render: () => (
    <DrawerWindow
      content={{ state: "ready", threads: specThreads("floating") }}
      missingOnBranch="main"
    />
  ),
  play: async ({ canvas }) => {
    const drawer = within(
      canvas.getByRole("dialog", { name: "spec.md | Comments" }),
    );
    await expect(drawer.getByText("File not found on main.")).toBeVisible();
    await expect(
      drawer.getByText(
        "Should the segmented control remember the last choice per user?",
      ),
    ).toBeVisible();
  },
};

const commentsTab: ShellTab = {
  id: "comments-docs-spec",
  title: "spec.md | Comments",
  icon: <MessageCircleIcon />,
};

/** Expanded into a main tab: the wide header with the more menu. */
export const MainTab: Story = {
  render: () => (
    <AppShell
      sidebar={<FilesSidebar />}
      tabs={[specFileTab, commentsTab]}
      activeTabId={commentsTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        <FileCommentsHeader
          layout="wide"
          projectName="Project A"
          path={specPath}
        />
        <FileCommentsBody
          path={specPath}
          content={{ state: "ready", threads: specThreads("standard") }}
        />
        {commentsComposer("standard")}
      </TabFrame>
    </AppShell>
  ),
};

/** A floating tab with the file's comments. */
export const FloatingTab: Story = {
  render: () => (
    <AppShell
      sidebar={<FilesSidebar />}
      tabs={[specFileTab]}
      activeTabId={specFileTab.id}
      floatingTabs={[commentsTab, exampleFloatingTabs[1] ?? commentsTab]}
      openFloatingTabId={commentsTab.id}
      floatingTab={
        <FloatingTabDialog
          title={commentsTab.title}
          {...fileCommentsWindowHeader({
            layout: "narrow",
            projectName: projectA.name,
            path: specPath,
          })}
          footer={commentsComposer("floating")}
        >
          <FileCommentsBody
            size="floating"
            path={specPath}
            content={{ state: "ready", threads: specThreads("floating") }}
          />
        </FloatingTabDialog>
      }
    >
      <TabFrame />
    </AppShell>
  ),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const nav = within(
      await page.findByRole("navigation", { name: "Breadcrumb" }),
    );
    const file = nav.getByRole("button", { name: "spec.md" });
    await expect(file.querySelector("svg")).toBeVisible();
    const project = nav.getByTitle(projectA.name).getBoundingClientRect();
    const name = file.getBoundingClientRect();
    await expect(Math.abs(project.top - name.top)).toBeLessThan(1);
    const label = nav.getByText("spec.md").getBoundingClientRect();
    await expect(name.right - label.right).toBeLessThan(8);
  },
};

function FloatingFileComments() {
  const [open, setOpen] = useState(false);
  return (
    <AppShell
      sidebar={<FilesSidebar />}
      tabs={[channelTab]}
      activeTabId={channelTab.id}
      floatingTabs={[specFileTab]}
      openFloatingTabId={specFileTab.id}
      floatingTab={
        <FloatingTabDialog
          title={specFileTab.title}
          {...fileTabWindowHeader({
            layout: "narrow",
            projectName: projectA.name,
            path: specPath,
            source: "local",
            client: "desktop",
            branch: projectA.branch,
            hasCurrentIssue: true,
            commentCount: 3,
            onAction: (action) => {
              if (action === "open-comments") setOpen(true);
            },
          })}
          drawer={
            open
              ? {
                  title: commentsTab.title,
                  ...fileCommentsWindowHeader({
                    layout: "drawer",
                    projectName: projectA.name,
                    path: specPath,
                  }),
                  children: (
                    <FileCommentsBody
                      size="floating"
                      path={specPath}
                      content={{
                        state: "ready",
                        threads: specThreads("floating"),
                      }}
                    />
                  ),
                  footer: commentsComposer("floating"),
                  onClose: () => setOpen(false),
                }
              : undefined
          }
        >
          <FileTabBody
            narrow
            path={specPath}
            source="local"
            content={markdownFileContent({ narrow: true })}
          />
        </FloatingTabDialog>
      }
    >
      <TabFrame />
    </AppShell>
  );
}

/** FC-12: open and dismiss comments inside the floating file window. */
export const InFloatingFile: Story = {
  render: () => <FloatingFileComments />,
  play: async ({ canvas, userEvent }) => {
    const file = within(
      canvas.getByRole("dialog", { name: specFileTab.title }),
    );
    const comments = file.getByRole("button", { name: /^Comments/ });
    await userEvent.click(comments);
    const drawer = await file.findByRole("dialog", { name: commentsTab.title });
    await expect(drawer).toHaveAttribute("data-side", "bottom");
    await expect(comments.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      drawer.getBoundingClientRect().top,
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "Close" }),
    );
    await expect(
      file.queryByRole("dialog", { name: commentsTab.title }),
    ).toBeNull();
    await userEvent.click(comments);
    await expect(
      await file.findByRole("dialog", { name: commentsTab.title }),
    ).toBeVisible();
  },
};

/** The spec with pinned ranges (FA-05): one thread, a Private thread, and two threads on one range. */
function HighlightedSpec() {
  return (
    <article className="flex flex-col gap-3 text-sm text-foreground">
      <h1 className="pb-1 text-3xl font-semibold tracking-tight">
        Dashboard redesign spec
      </h1>
      <p>
        The client asked for a dashboard that works on phones first. This spec
        covers the layout, the metrics widgets, and the release plan.
      </p>
      <h2 className="pt-3 text-2xl font-semibold tracking-tight">Layout</h2>
      <p>
        <FileCommentHighlight
          threads={[
            {
              id: "anna",
              author: "Anna",
              firstLine:
                "Should the segmented control remember the last choice per user?",
            },
          ]}
        >
          Cards stack in one column below 640px.
        </FileCommentHighlight>{" "}
        The daily and weekly metrics widgets share one card with a segmented
        control.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-6">
        <li>
          <FileCommentHighlight
            threads={[
              {
                id: "note",
                author: "Jinsu Choi",
                firstLine: "Check this with the mobile team first.",
                isPrivate: true,
              },
            ]}
          >
            Keep the navigation in a bottom bar on phones.
          </FileCommentHighlight>
        </li>
        <li>
          <FileCommentHighlight
            threads={[
              {
                id: "james",
                author: "James",
                firstLine: "A sheet hides the active filters. Show chips too?",
              },
              {
                id: "mina",
                author: "Mina",
                firstLine: "Sheets are fine on iOS, but check Android back.",
              },
            ]}
          >
            Move filters into a sheet that opens from the header.
          </FileCommentHighlight>
        </li>
        <li>Show the last sync time under the title.</li>
      </ul>
      <h2 className="pt-3 text-2xl font-semibold tracking-tight">Release</h2>
      <p>배포는 매주 월요일에 한다.</p>
    </article>
  );
}

/** Inline comments in the document (FA-05), with the comments in the Drawer. Pointing at a range shows its author and first line. */
export const InlineComments: Story = {
  render: () => (
    <AppShell
      sidebar={<FilesSidebar />}
      tabs={[specFileTab, channelTab]}
      activeTabId={specFileTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        <FileTabHeader
          layout="wide"
          projectName="Project A"
          path={specPath}
          source="local"
          client="desktop"
          branch={projectA.branch}
          hasCurrentIssue
          commentCount={3}
        />
        <FileTabBody
          path={specPath}
          source="local"
          content={markdownFileContent({ document: <HighlightedSpec /> })}
        />
      </TabFrame>
    </AppShell>
  ),
  play: async ({ canvasElement }) => {
    const range = await waitFor(
      () => {
        const frame = canvasElement.querySelector<HTMLIFrameElement>(
          'iframe[title="Markdown File"]',
        );
        const body = frame?.contentDocument?.body;
        if (!body) throw new Error("Waiting for the Markdown File frame");
        return within(body).getByRole("button", {
          name: "Cards stack in one column below 640px.",
        });
      },
      { timeout: 5000 },
    );
    await userEvent.setup({ document: range.ownerDocument }).hover(range);
  },
};
