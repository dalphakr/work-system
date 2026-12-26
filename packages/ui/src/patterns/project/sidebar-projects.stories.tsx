import type { Meta, StoryObj } from "@storybook/react-vite";
import { HomeMenu, type HomeMenuProps } from "@work-system/ui/shell/home-menu";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import type { CurrentIssueBadgeProps } from "@work-system/ui/shell/sidebar-menu";
import {
  account,
  homeMenu,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { expect, fn, userEvent, within } from "storybook/test";
import { ProjectMenuItems } from "./project-menu-items";

const meta = {
  title: "Patterns/Project Sidebar",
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

const openProjectSettings = fn();

/** The home menu of the Sidebar with the Projects group of 03 PJ-18. */
function Projects(props: Partial<HomeMenuProps>) {
  return (
    <Sidebar
      selectedAppId="home"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    >
      <HomeMenu
        {...homeMenu}
        selected={{ kind: "channel", channelId: "project-a-discussion" }}
        projectMenuItems={(projectId) => (
          <ProjectMenuItems
            localFolder={projectId === "project-a" ? "linked" : "unlinked"}
            hasCurrentIssue={Boolean(
              (props.projects ?? homeMenu.projects).find(
                (project) => project.id === projectId,
              )?.currentIssue,
            )}
            canLeave={projectId !== "project-a"}
            onOpenSettings={() => openProjectSettings(projectId)}
          />
        )}
        {...props}
      />
    </Sidebar>
  );
}

/** Home after joining the project's default channel. */
function JoinedProject({
  currentIssue,
}: {
  currentIssue?: CurrentIssueBadgeProps;
}) {
  const channel = { id: "project-a-general", name: "general", main: true };
  return (
    <Projects
      selected={{ kind: "channel", channelId: channel.id }}
      projects={[
        {
          id: "project-a",
          name: "Project A",
          currentIssue,
          channels: [channel],
          folders: [],
        },
      ]}
    />
  );
}

export const JoinedProjectChannel: Story = {
  render: () => <JoinedProject />,
  play: async ({ canvasElement }) => {
    const channel = within(canvasElement).getByRole("button", {
      name: "general",
    });
    await expect(channel).toHaveAttribute("aria-current", "page");
    await expect(channel).toHaveTextContent(/^general$/);
    await expect(channel).toHaveAccessibleDescription("Main channel");
    const canvas = within(canvasElement);
    const more = canvas.getByRole("button", {
      name: "More actions for Project A",
    });
    await expect(more).not.toBeVisible();
    canvas.getByRole("button", { name: "Add project" }).focus();
    await userEvent.tab();
    await expect(more).toHaveFocus();
    await expect(more).toBeVisible();
    await userEvent.click(more);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(
      await body.findByRole("menuitem", { name: "Project settings" }),
    );
    await expect(openProjectSettings).toHaveBeenCalledWith("project-a");
  },
};

const selectChannel = fn();

/** A folder's main channel counts only mentions while muted. */
export const FolderChannels: Story = {
  render: () => (
    <Projects
      onSelect={selectChannel}
      selected={{ kind: "channel", channelId: "general" }}
      projects={[
        {
          id: "project-a",
          name: "Project A",
          channels: [{ id: "general", name: "general", main: true }],
          folders: [
            {
              id: "docs",
              name: "docs",
              channels: [
                {
                  id: "guides",
                  name: "guides",
                  main: true,
                  notificationLevel: "mute",
                  unreadCount: 7,
                  mentionCount: 2,
                },
                { id: "translations", name: "translations" },
              ],
            },
          ],
        },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const channel = canvas.getByRole("button", { name: /^guides/ });
    await expect(channel).toHaveAccessibleDescription("Main channel");
    await expect(channel).not.toHaveTextContent("Main");
    await expect(
      canvas.getByRole("button", { name: "translations" }),
    ).not.toHaveAccessibleDescription();
    await expect(within(channel).getByLabelText("Muted")).toBeVisible();
    await expect(within(channel).getByLabelText("2 unread")).toBeVisible();
    const root = canvas.getByRole("button", { name: "general" });
    const bounds = channel.getBoundingClientRect();
    const reference = root.getBoundingClientRect();
    await expect(bounds.left).toBeCloseTo(reference.left);
    await expect(bounds.right).toBeCloseTo(reference.right);
    await userEvent.click(channel);
    await expect(selectChannel).toHaveBeenCalledWith({
      kind: "channel",
      channelId: "guides",
    });
  },
};

export const CurrentTodoIssue: Story = {
  render: () => (
    <JoinedProject
      currentIssue={{ issueKey: "PRA-005", stage: "none", status: "todo" }}
    />
  ),
};

/** Project A's local folder is gone, so its label warns (LF-06). */
export const FolderNotFound: Story = {
  render: () => (
    <Projects
      projects={homeMenu.projects.map((project) =>
        project.id === "project-a"
          ? { ...project, folderNotFound: true }
          : project,
      )}
    />
  ),
  play: async ({ canvasElement }) => {
    await userEvent.hover(
      await within(canvasElement).findByLabelText("Folder not found"),
    );
  },
};

/** The Projects label's plus menu. */
export const AddProjectMenu: Story = {
  render: () => <Projects />,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", { name: "Add project" }),
    );
  },
};

/** Right-click on Project A's label. */
export const ProjectLabelMenu: Story = {
  render: () => <Projects />,
  play: async ({ canvasElement }) => {
    await userEvent.pointer({
      keys: "[MouseRight]",
      target: await within(canvasElement).findByText("Project A"),
    });
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole("menuitem", {
        name: "Project settings",
      }),
    ).toBeVisible();
  },
};

/** Right-click on the current Issue Badge. */
export const CurrentIssueBadgeMenu: Story = {
  render: () => <Projects />,
  play: async ({ canvasElement }) => {
    await userEvent.pointer({
      keys: "[MouseRight]",
      target: await within(canvasElement).findByRole("button", {
        name: "Open PRA-001",
      }),
    });
  },
};

/** Project A's current issue has no pull request yet, so the badge shows its status icon. */
export const CurrentIssueWithoutPullRequest: Story = {
  render: () => (
    <Projects
      projects={homeMenu.projects.map((project) =>
        project.id === "project-a"
          ? {
              ...project,
              currentIssue: {
                issueKey: "PRA-001",
                stage: "none",
                status: "in-progress",
              },
            }
          : project,
      )}
    />
  ),
};

export const NoProjects: Story = {
  render: () => <Projects projects={[]} />,
};

export const ProjectsLoading: Story = {
  render: () => <Projects projectsStatus="loading" />,
};

export const ProjectsLoadFailed: Story = {
  render: () => <Projects projectsStatus="error" />,
};
