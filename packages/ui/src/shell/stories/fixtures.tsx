import { Avatar, AvatarFallback } from "@work-system/ui/components/ui/avatar";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { ProjectMenuItems } from "@work-system/ui/patterns/project/project-menu-items";
import {
  ThreadMenuItems,
  type ThreadMenuItemsProps,
} from "@work-system/ui/patterns/thread/thread-menu-items";
import type { HomeMenuProps } from "@work-system/ui/shell/home-menu";
import type {
  PinnedApp,
  ShellAccount,
  ShellWorkspace,
} from "@work-system/ui/shell/sidebar";
import type { ShellTab } from "@work-system/ui/shell/tab";
import {
  BellRingIcon,
  BookmarkIcon,
  EllipsisVerticalIcon,
  FileTextIcon,
  GitPullRequestIcon,
  HashIcon,
  ListTodoIcon,
  MessageSquareTextIcon,
  PresentationIcon,
  SearchIcon,
  SquareDashedIcon,
  UserRoundIcon,
} from "lucide-react";
import type { ReactNode } from "react";

// Values from the Figma reference frames and docs/디자인/예시 데이터.md in the vault.

export const account: ShellAccount = {
  name: "Jinsu Choi",
  email: "jinsu@example.com",
};

export const workspace: ShellWorkspace = { name: "TeamName" };

export const pinnedApps: PinnedApp[] = [
  { id: "slides", label: "Slides", icon: <PresentationIcon /> },
];

export const homeMenu: Pick<
  HomeMenuProps,
  "workspaceChannels" | "projects" | "projectMenuItems"
> = {
  projectMenuItems: () => (
    <ProjectMenuItems localFolder="linked" hasCurrentIssue canLeave />
  ),
  workspaceChannels: [{ id: "all-hands", name: "전체 공지" }],
  projects: [
    {
      id: "project-a",
      name: "Project A",
      currentIssue: { issueKey: "PRA-001", stage: "draft" },
      channels: [
        { id: "project-a-discussion", name: "논의" },
        { id: "project-a-notice", name: "공지" },
        { id: "project-a-chat", name: "잡담" },
      ],
      folders: [
        {
          id: "project-a-docs",
          name: "docs",
          channels: [
            { id: "project-a-docs-1", name: "Label" },
            { id: "project-a-docs-2", name: "Label" },
          ],
        },
        {
          id: "project-a-apps",
          name: "apps",
          channels: [{ id: "project-a-apps-1", name: "Label" }],
        },
      ],
    },
    {
      id: "project-b",
      name: "Project B",
      currentIssue: { issueKey: "PRB-010", stage: "open" },
      channels: [
        { id: "project-b-1", name: "Label" },
        { id: "project-b-2", name: "Label" },
        { id: "project-b-3", name: "Label" },
      ],
      folders: [
        {
          id: "project-b-docs",
          name: "docs",
          channels: [
            { id: "project-b-docs-1", name: "Label" },
            { id: "project-b-docs-2", name: "Label" },
          ],
        },
        {
          id: "project-b-apps",
          name: "apps",
          channels: [{ id: "project-b-apps-1", name: "Label" }],
        },
      ],
    },
  ],
};

export const channelTab: ShellTab = {
  id: "project-a-chat",
  title: "Project A | 잡담",
  icon: <HashIcon />,
};

export const myIssuesTab: ShellTab = {
  id: "my-issues",
  title: "My issues",
  icon: <ListTodoIcon />,
};

/** The channel tab split with a second pane, as in the split reference frames. */
export const splitChannelTab: ShellTab = {
  ...channelTab,
  split: { title: "Tab Example", icon: <SquareDashedIcon /> },
};

export const discussionTab: ShellTab = {
  id: "project-a-discussion",
  title: "Project A | 논의",
  icon: <HashIcon />,
};

export const noticeTab: ShellTab = {
  id: "project-a-notice",
  title: "Project A | 공지",
  icon: <HashIcon />,
};

/** Screens opened from the sidebar use the menu's icon and name. */
export const threadsMenuTab: ShellTab = {
  id: "threads",
  title: "Threads",
  icon: <MessageSquareTextIcon />,
};

export const laterMenuTab: ShellTab = {
  id: "later",
  title: "Later",
  icon: <BookmarkIcon />,
};

export const specFileTab: ShellTab = {
  id: "file-docs-spec",
  title: "spec.md",
  icon: <FileTextIcon />,
};

export const exampleFloatingTabs: ShellTab[] = [
  {
    id: "floating-1",
    title: "Floating Tab Example",
    icon: <SquareDashedIcon />,
  },
  {
    id: "floating-2",
    title: "Floating Tab Example",
    icon: <SquareDashedIcon />,
  },
];

export const threadTab: ShellTab = {
  id: "thread-dashboard",
  title:
    "Client requested dashboard redesign with focus on mobile responsiveness.",
  icon: <AuthorAvatar />,
};

export const pullRequestTab: ShellTab = {
  id: "pr-external-link",
  title: "Introduces a shared ExternalLink component for outbound links",
  icon: <GitPullRequestIcon className="text-success-foreground" />,
};

function AuthorAvatar() {
  return (
    <Avatar className="size-4">
      <AvatarFallback className="bg-muted-foreground" />
    </Avatar>
  );
}

/** A thread detail supplies the same menu as its root post. */
export function ThreadMoreAction({
  frame,
  onAction,
}: Pick<ThreadMenuItemsProps, "frame" | "onAction">) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label="More">
            <EllipsisVerticalIcon />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <ThreadMenuItems frame={frame} onAction={onAction} canReply canReact />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ChannelHeaderActions() {
  return (
    <>
      <Button variant="ghost" size="lg">
        <UserRoundIcon />
        36
      </Button>
      <Button variant="ghost" size="icon-lg" aria-label="Notifications">
        <BellRingIcon />
      </Button>
      <Button variant="ghost" size="icon-lg" aria-label="Search">
        <SearchIcon />
      </Button>
      <Button variant="ghost" size="icon-lg" aria-label="More">
        <EllipsisVerticalIcon />
      </Button>
    </>
  );
}

/** Fills the 1728×1084 viewport and draws macOS window controls, which the desktop app gets from the OS. */
export function StoryWindow({
  children,
  size = "viewport",
}: {
  children: ReactNode;
  /** viewport fills the story canvas. figma is fixed at 1728×1084, for windows shown side by side. */
  size?: "viewport" | "figma";
}) {
  return (
    <div
      className={
        size === "figma"
          ? "relative h-271 w-432 shrink-0 overflow-hidden"
          : "relative h-screen w-screen"
      }
    >
      {children}
      <div
        aria-hidden="true"
        // token-check-ignore-next-line: macOS spaces its 14px window controls 9px apart.
        className="pointer-events-none absolute top-3.75 left-2 flex gap-2.25"
      >
        <span className="size-3.5 rounded-full bg-border inset-ring inset-ring-border" />
        <span className="size-3.5 rounded-full bg-border inset-ring inset-ring-border" />
        <span className="size-3.5 rounded-full bg-border inset-ring inset-ring-border" />
      </div>
    </div>
  );
}
