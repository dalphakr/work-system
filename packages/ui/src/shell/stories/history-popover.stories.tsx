import type { Meta, StoryObj } from "@storybook/react-vite";
import { Avatar, AvatarFallback } from "@work-system/ui/components/ui/avatar";
import { AppShell } from "@work-system/ui/shell/app-shell";
import {
  formatHistoryDay,
  type HistoryDay,
  HistoryPopover,
  type HistoryPopoverProps,
} from "@work-system/ui/shell/history-popover";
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
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import {
  BookmarkIcon,
  FileTextIcon,
  GitPullRequestIcon,
  HashIcon,
  ListTodoIcon,
  MessageSquareTextIcon,
} from "lucide-react";
import { useState } from "react";

// The History Popover of 02 S-23 under the History button of the App Menu.
// There is no Figma frame for it: the layout follows the proposal in 02.

const meta = {
  title: "Shell/History Popover",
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

// Today in the example data is November 19.
const now = new Date(2026, 10, 19, 16, 0);
const dayLabel = (date: number) =>
  formatHistoryDay(new Date(2026, 10, date), now);

const days: HistoryDay[] = [
  {
    label: dayLabel(19),
    entries: [
      {
        id: "project-a-chat",
        title: "Project A | 잡담",
        icon: <HashIcon />,
        time: "3:42 PM",
      },
      {
        id: "my-issues",
        title: "My issues",
        icon: <ListTodoIcon />,
        time: "3:10 PM",
      },
      {
        id: "thread-dashboard",
        title:
          "Client requested dashboard redesign with focus on mobile responsiveness.",
        icon: <PersonAvatar />,
        time: "2:55 PM",
      },
      {
        id: "file-docs-spec",
        title: "spec.md",
        icon: <FileTextIcon />,
        time: "11:20 AM",
      },
    ],
  },
  {
    label: dayLabel(18),
    entries: [
      {
        id: "project-a-discussion",
        title: "Project A | 논의",
        icon: <HashIcon />,
        time: "6:05 PM",
      },
      {
        id: "threads",
        title: "Threads",
        icon: <MessageSquareTextIcon />,
        time: "4:30 PM",
      },
      {
        id: "pr-external-link",
        title: "Introduces a shared ExternalLink component for outbound links",
        icon: <GitPullRequestIcon className="text-success-foreground" />,
        time: "10:12 AM",
      },
    ],
  },
  {
    label: dayLabel(17),
    entries: [
      {
        id: "project-a-notice",
        title: "Project A | 공지",
        icon: <HashIcon />,
        time: "9:40 AM",
      },
      {
        id: "later",
        title: "Later",
        icon: <BookmarkIcon />,
        time: "9:15 AM",
      },
    ],
  },
];

function PersonAvatar() {
  return (
    <Avatar className="size-4">
      <AvatarFallback className="bg-muted-foreground" />
    </Avatar>
  );
}

/** Newest first, grouped by day: Today, Yesterday, then the date. */
export const Default: Story = {
  render: () => <HistoryShell query="" days={days} />,
};

/** Typing filters the entries by title. */
export const Filtered: Story = {
  render: () => (
    <HistoryShell
      query="Project A"
      days={days
        .map((day) => ({
          ...day,
          entries: day.entries.filter((entry) =>
            entry.title.includes("Project A"),
          ),
        }))
        .filter((day) => day.entries.length > 0)}
    />
  ),
};

export const NoMatches: Story = {
  render: () => <HistoryShell query="roadmap" days={[]} />,
};

/** No history yet. Clear history is disabled. */
export const Empty: Story = {
  render: () => <HistoryShell query="" days={[]} />,
};

/** Click the History button, filter, choose an entry, or clear the history. */
export const Interactive: Story = {
  render: () => <InteractiveHistory />,
};

function InteractiveHistory() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [history, setHistory] = useState(days);
  const filtered = history
    .map((day) => ({
      ...day,
      entries: day.entries.filter((entry) =>
        entry.title.toLowerCase().includes(query.toLowerCase()),
      ),
    }))
    .filter((day) => day.entries.length > 0);
  return (
    <HistoryShell
      open={open}
      onOpenChange={setOpen}
      onOpenHistory={() => setOpen(true)}
      query={query}
      onQueryChange={setQuery}
      days={filtered}
      onSelectEntry={() => setOpen(false)}
      onClearHistory={() => setHistory([])}
    />
  );
}

function HistoryShell({
  open = true,
  onOpenHistory,
  ...popover
}: Omit<HistoryPopoverProps, "trigger"> & { onOpenHistory?: () => void }) {
  return (
    <AppShell
      sidebar={
        <Sidebar
          selectedAppId="home"
          pinnedApps={pinnedApps}
          account={account}
          workspace={workspace}
          onOpenHistory={onOpenHistory}
          onClearHistory={popover.onClearHistory}
          renderHistoryButton={(button) => (
            <HistoryPopover trigger={button} open={open} {...popover} />
          )}
        >
          <HomeMenu
            {...homeMenu}
            selected={{ kind: "channel", channelId: "project-a-chat" }}
          />
        </Sidebar>
      }
      tabs={[channelTab, myIssuesTab]}
      activeTabId={channelTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame />
    </AppShell>
  );
}
