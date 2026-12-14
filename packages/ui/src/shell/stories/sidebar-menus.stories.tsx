import type { Meta, StoryObj } from "@storybook/react-vite";
import { AccountMenuContent } from "@work-system/ui/patterns/account/account-menu";
import { WorkspaceMenuContent } from "@work-system/ui/patterns/account/workspace-menu";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar, type SidebarLayout } from "@work-system/ui/shell/sidebar";
import { userEvent, within } from "storybook/test";
import {
  account,
  homeMenu,
  pinnedApps,
  StoryWindow,
  workspace,
} from "./fixtures";

const meta = {
  title: "Shell/Sidebar Menus",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function MenuSidebar({
  layout = "landscape",
  name = account.name,
}: {
  layout?: SidebarLayout;
  name?: string;
}) {
  const email = name === "Anna" ? "anna@example.com" : "jinsu@example.com";
  return (
    <StoryWindow>
      <div className="h-full w-75 bg-sidebar">
        <Sidebar
          layout={layout}
          account={{ name, email }}
          workspace={workspace}
          selectedAppId="home"
          pinnedApps={pinnedApps}
          workspaceMenu={
            <WorkspaceMenuContent
              workspaceName={workspace.name}
              serverAddress="work.example.com"
              canManage
            />
          }
          accountMenu={
            <AccountMenuContent
              name={name}
              email={email}
              side={layout === "portrait" ? "top" : "right"}
            />
          }
        >
          <HomeMenu {...homeMenu} />
        </Sidebar>
      </div>
    </StoryWindow>
  );
}

export const Workspace: Story = {
  render: () => <MenuSidebar />,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", { name: "TeamName" }),
    );
  },
};

export const Account: Story = {
  render: () => <MenuSidebar name="Anna" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", { name: "Anna" }),
    );
  },
};

export const PortraitAccount: Story = {
  render: () => <MenuSidebar layout="portrait" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", { name: /Jinsu Choi/ }),
    );
  },
};
