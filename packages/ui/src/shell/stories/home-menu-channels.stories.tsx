import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { HomeMenu, type HomeMenuProps } from "@work-system/ui/shell/home-menu";
import { SidebarChannelMenuItems } from "@work-system/ui/shell/sidebar-menu";
import type * as React from "react";

// The channel list of the home menu (01 사이드바의 채널 목록, C-11, C-21, 05 UR-06, NS-01).

const meta = {
  title: "Shell/Home Menu Channels",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function SidebarFrame({ children }: { children: React.ReactNode }) {
  return <div className="h-screen w-61 bg-sidebar py-2">{children}</div>;
}

const projects: HomeMenuProps["projects"] = [
  {
    id: "project-a",
    name: "Project A",
    currentIssue: { issueKey: "PRA-001", stage: "draft" },
    channels: [
      { id: "project-a-general", name: "general", main: true },
      {
        id: "project-a-discussion",
        name: "논의",
        unreadCount: 3,
        mentionCount: 1,
      },
      { id: "project-a-notice", name: "공지", unreadCount: 2 },
      {
        id: "project-a-chat",
        name: "잡담",
        notificationLevel: "mute",
        unreadCount: 8,
      },
    ],
    folders: [
      {
        id: "project-a-docs",
        name: "docs",
        channels: [
          {
            id: "project-a-docs-main",
            name: "문서",
            main: true,
            unreadCount: 1,
          },
          { id: "project-a-docs-translation", name: "번역" },
        ],
      },
      {
        id: "project-a-apps-web",
        name: "apps/web",
        channels: [
          {
            id: "project-a-web",
            name: "web",
            main: true,
            notificationLevel: "mute",
            unreadCount: 4,
            mentionCount: 1,
          },
        ],
      },
    ],
  },
];

/**
 * Unread counts, an emphasized count for mentions, muted channels that count
 * only mentions, and the main channel of each folder.
 */
export const ChannelStates: Story = {
  render: () => (
    <SidebarFrame>
      <HomeMenu
        workspaceChannels={[
          { id: "all-hands", name: "전체 공지", unreadCount: 12 },
        ]}
        projects={projects}
        selected={{ kind: "channel", channelId: "project-a-discussion" }}
      />
    </SidebarFrame>
  ),
};

/** Skeleton rows while the channels load. */
export const Loading: Story = {
  render: () => (
    <SidebarFrame>
      <HomeMenu
        workspaceChannels={[]}
        projects={projects}
        channelsStatus="loading"
      />
    </SidebarFrame>
  ),
};

export const LoadFailed: Story = {
  render: () => (
    <SidebarFrame>
      <HomeMenu
        workspaceChannels={[]}
        projects={projects}
        channelsStatus="error"
      />
    </SidebarFrame>
  ),
};

/** Groups without joined channels offer Browse channels (01 C-11). */
export const NoJoinedChannels: Story = {
  render: () => (
    <SidebarFrame>
      <HomeMenu
        workspaceChannels={[]}
        projects={[
          { id: "project-b", name: "Project B", channels: [], folders: [] },
        ]}
      />
    </SidebarFrame>
  ),
};

/** Right-click on a channel. The submenu sets its notification level (05 NS-01). */
export const ChannelMenu: Story = {
  render: () => (
    <SidebarFrame>
      <div className="px-2">
        <DropdownMenu defaultOpen>
          <DropdownMenuTrigger className="text-sm"># 논의</DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            <SidebarChannelMenuItems notificationLevel="mentions" />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </SidebarFrame>
  ),
};

/** Right-click on a project label. The project session adds its items after a separator (03). */
export const ProjectLabelMenuItems: Story = {
  render: () => (
    <SidebarFrame>
      <HomeMenu
        workspaceChannels={[{ id: "all-hands", name: "전체 공지" }]}
        projects={projects}
        projectMenuItems={() => (
          <>
            <ContextMenuItem>Open issues</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem>Project settings</ContextMenuItem>
          </>
        )}
      />
    </SidebarFrame>
  ),
};
