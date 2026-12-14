import type { Meta, StoryObj } from "@storybook/react-vite";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import { account, homeMenu, pinnedApps, workspace } from "./fixtures";

const meta = {
  component: HomeMenu,
  title: "Shell/Home Menu Threads",
  args: { ...homeMenu },
  argTypes: { threadsUnreadCount: { control: { type: "number", min: 0 } } },
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="h-screen w-75 bg-sidebar">
        <Sidebar
          selectedAppId="home"
          pinnedApps={pinnedApps}
          account={account}
          workspace={workspace}
        >
          <Story />
        </Sidebar>
      </div>
    ),
  ],
} satisfies Meta<typeof HomeMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllRead: Story = { args: { threadsUnreadCount: 0 } };
export const Unread: Story = { args: { threadsUnreadCount: 3 } };
