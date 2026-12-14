import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  laterRows,
  sentLocations,
  sentRows,
  threadsRows,
} from "@work-system/ui/patterns/feed/feed.fixtures";
import { FeedRow } from "@work-system/ui/patterns/feed/feed-row";
import {
  LaterCompletionButton,
  LaterCompletionMenuItem,
} from "@work-system/ui/patterns/feed/later-completion";
import { SentFilters } from "@work-system/ui/patterns/feed/sent-filters";
import { anna, jinsu } from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadMenuItems } from "@work-system/ui/patterns/thread/thread-menu-items";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { AppShell } from "@work-system/ui/shell/app-shell";
import {
  HomeMenu,
  type HomeMenuLocation,
} from "@work-system/ui/shell/home-menu";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  homeMenu,
  laterMenuTab,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  threadsMenuTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import type { TabHeaderLayout } from "@work-system/ui/shell/tab-header";
import { MessageSquareShareIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import { expect, fireEvent, userEvent, within } from "storybook/test";

import {
  type FeedKind,
  FeedScreen,
  type FeedScreenContent,
  type FeedScreenProps,
  FeedTabHeader,
} from "./feed-screen";

// Threads, Sent, and Later (05 Threads, Sent, Later 화면). There is no Figma
// reference screen; the section tabs follow My issues and the rows follow the
// channel feed.

const meta = {
  title: "Screens/Threads, Sent, Later",
  component: FeedScreen,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof FeedScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

const noArgs = {
  kind: "sent",
  content: { state: "loading" },
} satisfies FeedScreenProps;

const sentMenuTab: ShellTab = {
  id: "sent",
  title: "Sent",
  icon: <MessageSquareShareIcon />,
};

const menuTabs: Record<FeedKind, ShellTab> = {
  threads: threadsMenuTab,
  sent: sentMenuTab,
  later: laterMenuTab,
};

function FeedWindow({
  kind,
  children,
}: {
  kind: FeedKind;
  children: React.ReactNode;
}) {
  const tab = menuTabs[kind];
  const selected: HomeMenuLocation = { kind };
  return (
    <StoryWindow>
      <AppShell
        sidebar={
          <Sidebar
            selectedAppId="home"
            pinnedApps={pinnedApps}
            account={account}
            workspace={workspace}
          >
            <HomeMenu {...homeMenu} selected={selected} />
          </Sidebar>
        }
        tabs={[{ ...tab, preview: true }, channelTab, myIssuesTab]}
        activeTabId={tab.id}
        floatingTabs={exampleFloatingTabs}
      >
        <TabFrame>{children}</TabFrame>
      </AppShell>
    </StoryWindow>
  );
}

function withHeader(
  props: FeedScreenProps,
  layout: TabHeaderLayout = "wide",
): FeedScreenProps {
  return {
    ...props,
    header: <FeedTabHeader layout={layout} kind={props.kind} />,
  };
}

function windowStory(props: FeedScreenProps): Story {
  return {
    args: noArgs,
    render: () => (
      <FeedWindow kind={props.kind}>
        <FeedScreen {...withHeader(props)} />
      </FeedWindow>
    ),
  };
}

const loading: FeedScreenContent = { state: "loading" };
const error: FeedScreenContent = { state: "error" };
const empty: FeedScreenContent = { state: "ready", rows: [], count: 0 };

/** Unread is selected first while there are unread items (05 HV-03). */
export const Threads = windowStory({
  kind: "threads",
  section: "unread",
  content: {
    state: "ready",
    rows: threadsRows("standard", { unreadOnly: true }),
    count: 2,
  },
});

/** All: the reply button marks unread replies (05 UR-05). The Private Agent thread is saved. */
export const ThreadsAll = windowStory({
  kind: "threads",
  section: "all",
  content: { state: "ready", rows: threadsRows("standard"), count: 2 },
});

export const ThreadsEmpty = windowStory({
  kind: "threads",
  section: "all",
  content: empty,
});

export const ThreadsCaughtUp = windowStory({
  kind: "threads",
  section: "unread",
  content: empty,
});

export const ThreadsLoading = windowStory({
  kind: "threads",
  section: "unread",
  content: loading,
});

export const ThreadsLoadError = windowStory({
  kind: "threads",
  section: "unread",
  content: error,
});

type SentExampleProps = {
  size?: ThreadSize;
  layout?: TabHeaderLayout;
  initialChannel?: string;
  initialPrivate?: boolean;
  longName?: boolean;
  withActions?: boolean;
  state?: "ready" | "empty" | "loading" | "error";
};

function SentExample({
  size = "standard",
  layout = "wide",
  initialChannel = "",
  initialPrivate = false,
  longName = false,
  withActions = false,
  state = "ready",
}: SentExampleProps) {
  const [channelId, setChannelId] = useState(initialChannel);
  const [privateOnly, setPrivateOnly] = useState(initialPrivate);
  const [status, setStatus] = useState(state);
  const locations = longName
    ? {
        ...sentLocations,
        project:
          "Project A > # 모바일 대시보드 접근성 검토와 고객 피드백 반영 일정 및 담당자 논의",
      }
    : sentLocations;
  const rows = sentRows(size, { channelId, privateOnly, locations }).map(
    (item) =>
      withActions && item.type === FeedRow ? (
        <ContextMenu key={item.key}>
          <ContextMenuTrigger render={<div />} className="block select-text">
            {item}
          </ContextMenuTrigger>
          <ContextMenuContent className="w-64">
            <ThreadMenuItems frame="main" canReply canReact />
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        item
      ),
  );
  const content: FeedScreenContent =
    status === "loading"
      ? loading
      : status === "error"
        ? { state: "error", onRetry: () => setStatus("ready") }
        : status === "empty"
          ? empty
          : { state: "ready", rows };
  return (
    <FeedScreen
      kind="sent"
      size={size}
      header={<FeedTabHeader layout={layout} kind="sent" />}
      filtered={privateOnly || !!channelId}
      filters={
        <SentFilters
          channels={Object.entries(locations).map(([id, name]) => ({
            id,
            name,
          }))}
          channelId={channelId}
          privateOnly={privateOnly}
          onChannelChange={(id) => {
            setChannelId(id);
            if (status !== "empty") setStatus("ready");
          }}
          onPrivateOnlyChange={(value) => {
            setPrivateOnly(value);
            if (status !== "empty") setStatus("ready");
          }}
        />
      }
      content={content}
    />
  );
}

function sentWindow(props: SentExampleProps): Story {
  return {
    args: noArgs,
    render: () => (
      <FeedWindow kind="sent">
        <SentExample {...props} />
      </FeedWindow>
    ),
  };
}

export const Sent: Story = {
  ...sentWindow({}),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const filters = within(canvas.getByRole("group", { name: "Sent filters" }));
    const channel = filters.getByRole("combobox", { name: "Channel" });
    const toggle = filters.getByRole("button", { name: "Private" });
    const rowCount = () =>
      canvasElement.querySelectorAll('[data-slot="feed-row"]').length;
    const dividers = () =>
      canvasElement.querySelectorAll('[data-slot="date-divider"]').length;
    await expect(rowCount()).toBe(3);
    await expect(dividers()).toBe(1);
    await userEvent.click(toggle);
    await expect(rowCount()).toBe(1);
    await expect(dividers()).toBe(0);
    await userEvent.selectOptions(channel, "project");
    await expect(canvas.getByText("No matching posts")).toBeVisible();
    await userEvent.click(
      filters.getByRole("button", { name: "Clear filters" }),
    );
    await expect(channel).toHaveValue("");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(rowCount()).toBe(3);
    await expect(dividers()).toBe(1);
  },
};

export const SentNoMatches = sentWindow({
  initialChannel: "project",
  initialPrivate: true,
});
export const SentUnavailableChannel = sentWindow({ initialChannel: "revoked" });
export const SentRefreshing = sentWindow({
  initialChannel: "project",
  state: "loading",
});

/** ThreadActionSurface wraps each post, but not the date dividers. */
export const SentWithThreadActionSurface: Story = {
  ...sentWindow({ withActions: true }),
  play: async ({ canvasElement }) => {
    const entries = canvasElement.querySelectorAll(
      "[data-slot=feed-list] > div > *",
    );
    // Two posts, Wednesday divider, one post. Only adjacent posts need a border.
    await expect(
      Array.from(entries, (entry) => getComputedStyle(entry).borderTopWidth),
    ).toEqual(["0px", "1px", "0px", "0px"]);
  },
};

export const SentEmpty = sentWindow({ state: "empty" });
export const SentLoading = sentWindow({ state: "loading" });
export const SentLoadError = sentWindow({ state: "error" });

export const Later = windowStory({
  kind: "later",
  section: "saved",
  content: { state: "ready", rows: laterRows("standard"), count: 3 },
});

export const LaterCompleted = windowStory({
  kind: "later",
  section: "completed",
  content: {
    state: "ready",
    rows: laterRows("standard", { completed: true }),
    count: 3,
  },
});

export const LaterEmpty = windowStory({
  kind: "later",
  section: "saved",
  content: empty,
});

export const LaterNoCompleted = windowStory({
  kind: "later",
  section: "completed",
  content: { state: "ready", rows: [], count: 3 },
});

export const LaterLoading = windowStory({
  kind: "later",
  section: "saved",
  content: loading,
});

export const LaterLoadError = windowStory({
  kind: "later",
  section: "saved",
  content: error,
});

/** The right-click menu of a Later row: the thread menu, then Mark as completed. */
export const LaterRowContextMenu: Story = {
  args: noArgs,
  render: () => (
    <FeedWindow kind="later">
      <FeedScreen
        {...withHeader({
          kind: "later",
          section: "saved",
          content: {
            state: "ready",
            count: 3,
            rows: [
              <ContextMenu key="menu">
                <ContextMenuTrigger
                  render={<div />}
                  className="block select-text"
                >
                  <FeedRow location="Anna">
                    <ThreadRow
                      author={anna}
                      saved
                      headerAction={<LaterCompletionButton completed={false} />}
                      timestamp="November 18, 2026"
                      actions={
                        <ThreadActions
                          context="channel"
                          showLinks={false}
                          replies={{ count: 2, people: [jinsu, anna] }}
                        />
                      }
                    >
                      <p>
                        Could you look at the mobile breakpoints for the
                        dashboard before Friday?
                      </p>
                    </ThreadRow>
                  </FeedRow>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-64">
                  <ThreadMenuItems
                    frame="main"
                    canReply
                    canReact
                    followed
                    saved
                  />
                  <LaterCompletionMenuItem completed={false} />
                </ContextMenuContent>
              </ContextMenu>,
              ...laterRows("standard").slice(1),
            ],
          },
        })}
      />
    </FeedWindow>
  ),
  play: async ({ canvasElement }) => {
    const row = await within(canvasElement).findByText(
      /Could you look at the mobile breakpoints/,
    );
    fireEvent.contextMenu(row, { clientX: 820, clientY: 260 });
  },
};

const widths: {
  size: ThreadSize;
  layout: TabHeaderLayout;
  className: string;
}[] = [
  { size: "standard", layout: "wide", className: "w-356" },
  // token-check-ignore-next-line: tab frame widths 710 and 480 from the shell layout.
  { size: "compact", layout: "wide", className: "w-[710px]" },
  { size: "floating", layout: "narrow", className: "w-120" },
];

function WidthsRow({
  screen,
}: {
  screen: (size: ThreadSize, layout: TabHeaderLayout) => React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-4 bg-sidebar p-4">
      {widths.map(({ size, layout, className }) => (
        // token-check-ignore-next-line: tab frame height 1002 from the shell layout.
        <div key={size} className={`flex h-[1002px] shrink-0 ${className}`}>
          <TabFrame>{screen(size, layout)}</TabFrame>
        </div>
      ))}
    </div>
  );
}

/** Threads in a main tab (1424), a split tab (710), and a floating tab width (480). */
export const ThreadsWidths: Story = {
  args: noArgs,
  render: () => (
    <WidthsRow
      screen={(size, layout) => (
        <FeedScreen
          size={size}
          {...withHeader(
            {
              kind: "threads",
              section: "all",
              content: { state: "ready", rows: threadsRows(size), count: 2 },
            },
            layout,
          )}
        />
      )}
    />
  ),
};

export const SentWidths: Story = {
  args: noArgs,
  render: () => (
    <WidthsRow
      screen={(size, layout) => <SentExample size={size} layout={layout} />}
    />
  ),
};

export const SentFilterWidths: Story = {
  args: noArgs,
  render: () => (
    <WidthsRow
      screen={(size, layout) => (
        <SentExample
          size={size}
          layout={layout}
          longName
          initialChannel={size === "compact" ? "revoked" : "project"}
          initialPrivate={size === "floating"}
        />
      )}
    />
  ),
  play: async ({ canvasElement }) => {
    const groups = within(canvasElement).getAllByRole("group", {
      name: "Sent filters",
    });
    await expect(groups).toHaveLength(3);
    for (const group of groups) {
      await expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth);
      await expect(
        within(group).getByRole("button", { name: "Clear filters" }),
      ).toBeVisible();
    }
    await expect(
      within(canvasElement).getByRole("option", {
        name: "Unavailable channel",
      }),
    ).toHaveProperty("selected", true);
  },
};

export const LaterWidths: Story = {
  args: noArgs,
  render: () => (
    <WidthsRow
      screen={(size, layout) => (
        <FeedScreen
          size={size}
          {...withHeader(
            {
              kind: "later",
              section: "saved",
              content: { state: "ready", rows: laterRows(size), count: 3 },
            },
            layout,
          )}
        />
      )}
    />
  ),
};
