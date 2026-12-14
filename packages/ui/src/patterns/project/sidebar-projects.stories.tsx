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
import { userEvent, within } from "storybook/test";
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
  const channel = { id: "project-a-general", name: "general" };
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
