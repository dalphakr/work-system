import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  formatExactDateTime,
  shortRelativeTime,
} from "@work-system/ui/lib/date-time";
import { cn } from "@work-system/ui/lib/utils";
import type { NotificationItem } from "@work-system/ui/patterns/notifications/notification-item";
import {
  allNotifications,
  readNotifications,
  teamMentionNotification,
  unreadNotifications,
} from "@work-system/ui/patterns/notifications/notifications.fixtures";
import {
  anna,
  issuePra001,
  issuePra002,
  james,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { Sidebar, type SidebarLayout } from "@work-system/ui/shell/sidebar";
import {
  account,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { expect, fireEvent, fn, userEvent, within } from "storybook/test";

import {
  NotificationsMenu,
  type NotificationsMenuContent,
  type NotificationsMenuProps,
} from "./notifications-menu";

// The notification list in the sidebar (05 P-185). The notifications button of the menu header
// is on and the list replaces the app's menu. Each item is a Sidebar Preview Item, like the DM list.

const meta = {
  title: "Patterns/Notifications/Menu",
  component: NotificationsMenu,
  parameters: { layout: "fullscreen" },
  args: {
    onSectionChange: fn(),
    onMarkAllAsRead: fn(),
    onOpenSettings: fn(),
  },
} satisfies Meta<typeof NotificationsMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

const today = new Date(2026, 10, 19, 12);

function eventTime(day: number, hour = 12, minute = 0) {
  const createdAt = new Date(2026, 10, day, hour, minute);
  return {
    timestamp: shortRelativeTime(createdAt, today),
    timestampTitle: formatExactDateTime(createdAt),
  };
}

const octocat = { name: "octocat", isGitHub: true };
const codex = { name: "Codex", isAgent: true };

/**
 * The types the example notifications don't cover yet, timed between the unread and the read
 * examples so AllTypes runs newest first.
 */
const moreTypes: NotificationItem[] = [
  {
    id: "reviewed-octocat",
    actor: octocat,
    event: { type: "pr_reviewed", result: "changes_requested" },
    ...eventTime(19, 8),
    excerpt: <p>Please keep the retry budget configurable per provider.</p>,
  },
  {
    id: "assigned-james",
    actor: james,
    event: { type: "issue_assigned", issueId: "PRA-001" },
    ...eventTime(19, 7),
    issue: issuePra001,
  },
  {
    id: "reply-james",
    actor: james,
    event: { type: "reply" },
    ...eventTime(18, 18),
    read: true,
    excerpt: <p>Agreed. Let's keep the legend under the chart on mobile.</p>,
  },
  {
    id: "pushed-james",
    actor: james,
    event: { type: "pr_activity", activity: "pushed", commits: 3 },
    ...eventTime(18, 14),
    read: true,
    excerpt: <p>Add retries and typed errors to outbound payment calls</p>,
  },
  {
    id: "group-dm-james",
    actor: james,
    event: { type: "dm", location: "Anna, James" },
    ...eventTime(18, 13),
    read: true,
    excerpt: <p>Can we move the Friday sync to 3 PM?</p>,
  },
  {
    id: "agent-codex-done",
    actor: codex,
    event: { type: "agent_run", state: "completed" },
    ...eventTime(18, 12, 40),
    read: true,
    issue: issuePra002,
    excerpt: <p>Retries and typed errors are in. The payment tests pass.</p>,
  },
  {
    id: "agent-codex-failed",
    actor: codex,
    event: { type: "agent_run", state: "failed" },
    ...eventTime(18, 12, 20),
    read: true,
    threadFirstLine:
      "Could you look at the mobile breakpoints for the dashboard before Friday? The client wants the summary cards stacked on small screens.",
    excerpt: <p>pnpm test exited with code 1 in apps/web.</p>,
  },
];

const ready: NotificationsMenuContent = {
  state: "ready",
  notifications: allNotifications,
};

/**
 * The longest sentences of 05, Korean and long English channel names, a long group DM, and a
 * long actor name. A location breaks only after `>` (05 P-207).
 */
const longSentences: NotificationItem[] = [
  {
    id: "long-ready",
    actor: octocat,
    event: { type: "pr_activity", activity: "ready_for_review" },
    ...eventTime(19, 11, 58),
    excerpt: <p>Add retries and typed errors to outbound payment calls</p>,
  },
  {
    id: "long-team",
    actor: { name: "Alexandra Kowalczyk-Montgomery" },
    event: {
      type: "mention",
      location: "Project A > # 디자인 논의",
      team: { organization: "work-system", slug: "design-systems" },
    },
    ...eventTime(19, 11, 40),
    excerpt: (
      <p>
        @work-system/design-systems can you look at the spacing of the sidebar
        rows before Friday?
      </p>
    ),
  },
  {
    id: "long-share",
    actor: james,
    event: { type: "share", location: "Project A > # 디자인 논의" },
    ...eventTime(19, 10),
    excerpt: <p>Moving this here so the design team can follow it.</p>,
  },
  {
    id: "long-channel",
    actor: james,
    event: { type: "channel_thread", location: "Project A > # 디자인 논의" },
    ...eventTime(19, 9),
    excerpt: <p>새 사이드바 행의 간격을 정리했습니다.</p>,
  },
  {
    id: "long-mention-korean",
    actor: anna,
    event: { type: "mention", location: "Project A > # 논의" },
    ...eventTime(19, 8, 30),
    excerpt: <p>Can you check the summary cards on mobile?</p>,
  },
  {
    id: "long-mention-english",
    actor: anna,
    event: {
      type: "mention",
      location: "Project A > # frontend-platform-infrastructure-migration",
    },
    ...eventTime(19, 8, 20),
    excerpt: <p>The migration plan is ready for review.</p>,
  },
  {
    id: "long-workspace-channel",
    actor: james,
    event: { type: "channel_thread", location: "# 전체 공지" },
    ...eventTime(19, 8, 10),
    excerpt: <p>Release notes for the November build are up.</p>,
  },
  {
    id: "long-group-dm",
    actor: james,
    event: {
      type: "dm",
      location: "Anna, Daniel, Emma, Grace, Henry, Olivia, Ryan, Sophie",
    },
    ...eventTime(19, 8, 5),
    excerpt: <p>Agenda for Friday: the dashboard redesign review.</p>,
  },
  {
    id: "long-status",
    actor: james,
    event: {
      type: "issue_status_changed",
      issueId: "PRA-001",
      status: "In review",
    },
    ...eventTime(19, 8),
    issue: issuePra001,
  },
  {
    id: "long-draft",
    actor: octocat,
    event: { type: "pr_activity", activity: "converted_to_draft" },
    ...eventTime(18, 16),
    read: true,
    excerpt: (
      <p>Introduce a shared ExternalLink component for outbound links</p>
    ),
  },
  {
    id: "long-reaction",
    actor: { name: "Alexandra Kowalczyk-Montgomery" },
    event: { type: "reaction", emoji: "👍", others: 12 },
    ...eventTime(18, 15),
    read: true,
    excerpt: <p>Ship the sidebar list rows behind the new layout.</p>,
  },
];

function NotificationsSidebar({
  layout,
  ...props
}: NotificationsMenuProps & { layout?: SidebarLayout }) {
  return (
    <Sidebar
      layout={layout}
      selectedAppId="home"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
      notificationsOpen
      onMarkAllNotificationsAsRead={props.onMarkAllAsRead}
      onOpenNotificationSettings={props.onOpenSettings}
    >
      {/* The app's menu column (apps/web sidebar.tsx), so the list takes the menu's height. */}
      <div className="flex min-h-full flex-col">
        <NotificationsMenu {...props} />
      </div>
    </Sidebar>
  );
}

function NotificationsWindow(props: NotificationsMenuProps) {
  return (
    <StoryWindow>
      <div className="h-full w-75 bg-sidebar">
        <NotificationsSidebar {...props} />
      </div>
    </StoryWindow>
  );
}

/**
 * Unread items have a dot and dark text. Read items are muted. Review requested by James
 * is the one opened last (Active). The pull request activity keeps its title to one line.
 */
export const Default: Story = {
  args: {
    section: "all",
    content: ready,
    unreadCount: unreadNotifications.length,
    selectedId: "review-james",
  },
  render: (args) => <NotificationsWindow {...args} />,
};

/**
 * Every notification type, a GitHub account, and an Issue item (05 Notifications 화면의 문장),
 * newest first. Each Agent run names its thread under the sentence (05 P-207): the Issue item
 * of an Issue thread, or the first line of the original post.
 */
export const AllTypes: Story = {
  args: {
    section: "all",
    content: {
      state: "ready",
      notifications: [
        teamMentionNotification,
        ...unreadNotifications,
        ...moreTypes,
        ...readNotifications,
      ],
    },
    unreadCount: unreadNotifications.length + 3,
  },
  render: (args) => <NotificationsWindow {...args} />,
  play: async ({ canvas }) => {
    const runs = [
      ["Codex needs your answer", "Client requested dashboard redesign"],
      ["Codex needs your approval", "PRA-001 Redesign the client dashboard"],
      ["Codex finished", "PRA-002 Add retries and typed errors"],
      ["Codex failed", "Could you look at the mobile breakpoints"],
    ];
    for (const [name, thread] of runs) {
      await expect(
        canvas.getByRole("button", { name }),
      ).toHaveAccessibleDescription(new RegExp(`^${thread}`));
    }
  },
};

/**
 * Every type at the narrowest (landscape) and widest (portrait) list, in light and dark. The
 * actor is on the first line and the sentence on the second, so each row keeps its verb and
 * its place or target (05 P-191).
 */
export const AllTypesLayouts: Story = {
  args: AllTypes.args,
  render: (args) => <SidebarLayouts {...args} />,
};

/** The longest sentences, a Korean channel name, and a long actor name at both widths. */
export const LongSentences: Story = {
  args: {
    section: "all",
    content: {
      state: "ready",
      notifications: longSentences,
    },
    unreadCount: 9,
  },
  render: (args) => <SidebarLayouts {...args} />,
  play: async ({ canvas, canvasElement }) => {
    // The sentence is split across two lines but read as one.
    await expect(
      canvas.getAllByRole("button", {
        name: "Alexandra Kowalczyk-Montgomery and 12 others reacted to your thread",
      }),
    ).toHaveLength(4);
    await expect(
      canvas.getAllByRole("button", {
        name: "octocat GitHub marked a pull request as ready for review",
      }),
    ).toHaveLength(4);
    await expect(
      canvas.getAllByRole("button", {
        name: "Anna mentioned you in Project A > # 논의",
      }),
    ).toHaveLength(4);
    // Each part of a location stays on one line, so "# 논의" never splits after "#".
    const parts = canvasElement.querySelectorAll<HTMLElement>(
      "[data-slot=notification-location-part]",
    );
    await expect(parts.length).toBeGreaterThan(0);
    for (const part of parts) {
      await expect(part.getBoundingClientRect().height).toBeLessThanOrEqual(16);
    }
    // A location that fits on one line moves whole. Only a wider one breaks after ">".
    const locationOf = (name: string) =>
      canvas
        .getAllByRole("button", { name })
        .map((button) =>
          button
            .closest("[data-slot=sidebar-preview-item]")
            ?.querySelector<HTMLElement>("[data-slot=notification-location]"),
        );
    for (const location of [
      ...locationOf("Anna mentioned you in Project A > # 논의"),
      ...locationOf("James posted in Project A > # 디자인 논의"),
    ]) {
      await expect(location).not.toHaveAttribute("data-split");
      await expect(location?.getBoundingClientRect().height).toBe(16);
    }
    for (const location of locationOf(
      "Anna mentioned you in Project A > # frontend-platform-infrastructure-migration",
    )) {
      await expect(location).toHaveAttribute("data-split");
    }
  },
};

/**
 * The Unread filter is an outline Toggle, so it reads as a control while off. Off and on,
 * a count of 0 and of 99+, in light and dark.
 */
export const UnreadToggle: Story = {
  args: { section: "all", content: ready },
  render: (args) => (
    <div className="flex gap-4 p-4">
      {[false, true].map((dark) => (
        <div
          key={String(dark)}
          className={cn(
            "flex w-75 flex-col gap-2 bg-sidebar p-2 text-foreground",
            dark && "dark",
          )}
        >
          {(
            [
              { section: "all", unreadCount: 5 },
              { section: "unread", unreadCount: 5 },
              { section: "all", unreadCount: 0 },
              { section: "all", unreadCount: 120 },
              { section: "unread", unreadCount: 120 },
            ] as const
          ).map(({ section, unreadCount }) => (
            <div
              key={`${section}-${unreadCount}`}
              className="h-8 overflow-hidden"
            >
              <NotificationsMenu
                {...args}
                section={section}
                content={{ state: "ready", notifications: [] }}
                unreadCount={unreadCount}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  ),
  play: async ({ canvas }) => {
    const [off, on] = canvas.getAllByRole("button", { name: "Unread 5" });
    await expect(off).toHaveAttribute("aria-pressed", "false");
    await expect(on).toHaveAttribute("aria-pressed", "true");
    await expect(
      canvas.getAllByRole("button", { name: "Unread 99+" }),
    ).toHaveLength(4);
  },
};

/** Tab reaches the filter and shows the focus ring. */
export const UnreadToggleFocus: Story = {
  args: { section: "all", content: ready },
  render: (args) => <NotificationsWindow {...args} />,
  play: async ({ canvas }) => {
    const filter = canvas.getByRole("button", { name: "Unread 5" });
    while (document.activeElement !== filter) {
      await userEvent.tab();
    }
    await expect(filter).toHaveFocus();
  },
};

/** The filter shows only unread notifications. */
export const UnreadOnly: Story = {
  args: {
    section: "unread",
    content: {
      state: "ready",
      notifications: unreadNotifications,
    },
    unreadCount: unreadNotifications.length,
    onSectionChange: fn(),
    onOpen: fn(),
  },
  render: (args) => <NotificationsWindow {...args} />,
  play: async ({ canvas, args }) => {
    const filter = canvas.getByRole("button", { name: "Unread 5" });
    await expect(filter).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(filter);
    await expect(args.onSectionChange).toHaveBeenCalledWith("all");
    for (const { label, id } of [
      { label: "Codex needs your answer", id: "agent-codex-question" },
      { label: "Codex needs your approval", id: "agent-codex" },
    ]) {
      await userEvent.click(canvas.getByRole("button", { name: label }));
      await expect(args.onOpen).toHaveBeenLastCalledWith(id, "default");
    }
  },
};

/** Hovering or tabbing to the time shows the exact moment. U toggles read, A saves for later. */
export const Interactions: Story = {
  args: {
    section: "all",
    content: ready,
    onOpen: fn(),
    onReadChange: fn(),
    onSaveForLater: fn(),
  },
  render: (args) => <NotificationsWindow {...args} />,
  play: async ({ canvas, canvasElement, args }) => {
    const body = within(canvasElement.ownerDocument.body);
    const item = canvas.getByRole("button", {
      name: "Anna mentioned you in Project A > # 논의",
    });
    await expect(item).toHaveAccessibleDescription(
      /^@Jinsu Choi can you check/,
    );
    const time = canvas.getByRole("button", { name: "10m" });
    await userEvent.hover(time);
    await expect(await body.findByRole("tooltip")).toHaveTextContent(
      "November 19, 2026 at 11:50 AM",
    );
    await userEvent.unhover(time);
    item.focus();
    await userEvent.keyboard("u");
    await expect(args.onReadChange).toHaveBeenCalledWith("mention-anna", true);
    await userEvent.keyboard("a");
    await expect(args.onSaveForLater).toHaveBeenCalledWith("mention-anna");
    await userEvent.tab();
    await expect(time).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onOpen).toHaveBeenCalledWith("mention-anna", "default");
  },
};

/**
 * ⌘ click, Ctrl click, and a middle click on the item or its time open the target in a
 * background tab (02 S-63). A plain click stays "default".
 */
export const OpenInBackground: Story = {
  args: { section: "all", content: ready, onOpen: fn() },
  render: (args) => <NotificationsWindow {...args} />,
  play: async ({ canvas, args }) => {
    const item = canvas.getByRole("button", {
      name: "Anna mentioned you in Project A > # 논의",
    });
    const time = canvas.getByRole("button", { name: "10m" });
    const gestures = [
      (target: HTMLElement) => fireEvent.click(target, { metaKey: true }),
      (target: HTMLElement) => fireEvent.click(target, { ctrlKey: true }),
      (target: HTMLElement) =>
        fireEvent(
          target,
          new MouseEvent("auxclick", { bubbles: true, button: 1 }),
        ),
    ];
    for (const target of [item, time]) {
      for (const gesture of gestures) {
        fireEvent.click(target);
        await expect(args.onOpen).toHaveBeenLastCalledWith(
          "mention-anna",
          "default",
        );
        gesture(target);
        await expect(args.onOpen).toHaveBeenLastCalledWith(
          "mention-anna",
          "background",
        );
      }
    }
  },
};

/** The right-click menu of a followed thread's reply: open items, then the item's own. */
export const ItemContextMenu: Story = {
  args: { section: "all", content: ready },
  render: (args) => <NotificationsWindow {...args} />,
  play: async ({ canvas }) => {
    const item = canvas.getByRole("button", {
      name: /Mina replied in a thread you follow/,
    });
    fireEvent.contextMenu(item, { clientX: 200, clientY: 700 });
  },
};

/**
 * The notifications button is Active while the list is on. Its right-click menu hides the
 * list, marks all as read, or opens the settings (05 NT-20).
 */
export const ButtonContextMenu: Story = {
  args: { section: "all", content: ready },
  render: (args) => <NotificationsWindow {...args} />,
  play: async ({ canvas }) => {
    const button = canvas.getByRole("button", {
      name: "Notifications, unread",
    });
    await expect(button).toHaveAttribute("aria-pressed", "true");
    fireEvent.contextMenu(button, { clientX: 246, clientY: 72 });
    const menu = within(document.body);
    await expect(
      await menu.findByRole("menuitem", { name: "Hide notifications" }),
    ).toBeInTheDocument();
    await expect(
      menu.getByRole("menuitem", { name: "Mark all as read" }),
    ).toBeInTheDocument();
    await expect(
      menu.getByRole("menuitem", { name: "Notification settings" }),
    ).toBeInTheDocument();
  },
};

/**
 * Before the app passes the actions, the title row and the button's right-click menu leave
 * them out: no filter, no Mark all as read, no Notification settings.
 */
export const WithoutActions: Story = {
  args: { section: "all", content: ready },
  render: ({ onSectionChange, onMarkAllAsRead, onOpenSettings, ...args }) => (
    <NotificationsWindow {...args} />
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.queryByRole("button", { name: "Mark all as read" }),
    ).toBeNull();
    await expect(canvas.queryByRole("button", { name: /^Unread/ })).toBeNull();
    fireEvent.contextMenu(
      canvas.getByRole("button", { name: "Notifications, unread" }),
      { clientX: 246, clientY: 72 },
    );
    const menu = within(document.body);
    await expect(
      await menu.findByRole("menuitem", { name: "Hide notifications" }),
    ).toBeInTheDocument();
    await expect(
      menu.queryByRole("menuitem", { name: "Mark all as read" }),
    ).toBeNull();
  },
};

/** No notifications at all. */
export const Empty: Story = {
  args: {
    section: "all",
    content: { state: "ready", notifications: [] },
    unreadCount: 0,
  },
  render: (args) => <NotificationsWindow {...args} />,
};

/** The unread filter has nothing. */
export const CaughtUp: Story = {
  args: {
    section: "unread",
    content: { state: "ready", notifications: [] },
    unreadCount: 0,
  },
  render: (args) => <NotificationsWindow {...args} />,
};

export const Loading: Story = {
  args: { section: "all", content: { state: "loading" } },
  render: (args) => <NotificationsWindow {...args} />,
};

export const CountBeforeList: Story = {
  args: { section: "all", unreadCount: 4, content: { state: "loading" } },
  render: (args) => <NotificationsWindow {...args} />,
};

export const LoadMoreError: Story = {
  args: { section: "all", content: { ...ready, retryMore: fn() } },
  render: (args) => <NotificationsWindow {...args} />,
};

export const LoadError: Story = {
  args: { section: "all", content: { state: "error", onRetry: fn() } },
  render: (args) => <NotificationsWindow {...args} />,
};

const dot = {
  name: "Dot",
  cloudAgent: { service: "ChatGPT Dot", connectedBy: "Jinsu Choi" },
};

/**
 * A cloud agent as the actor (P-249): its alias with the Agent Badge on the first line and the
 * cloud icon in place of a photo. A disconnected agent keeps both.
 */
export const CloudAgentActors: Story = {
  args: {
    section: "all",
    unreadCount: 2,
    content: {
      state: "ready",
      notifications: [
        {
          id: "reply-dot",
          actor: dot,
          event: { type: "reply" },
          ...eventTime(19, 9),
          excerpt: <p>The legend moves under the chart below 480px.</p>,
        },
        {
          id: "share-dot",
          actor: dot,
          event: { type: "share", location: "Project A > # 논의" },
          ...eventTime(19, 8),
        },
        {
          id: "reaction-dot",
          actor: {
            ...dot,
            cloudAgent: { ...dot.cloudAgent, disconnected: true },
          },
          event: { type: "reaction", emoji: "👍" },
          ...eventTime(18, 17),
          read: true,
        },
      ],
    },
  },
  render: (args) => <NotificationsWindow {...args} />,
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Agent")).toHaveLength(3);
  },
};

/** The next 50 load when the end of the list scrolls into view. */
export const LoadingMore: Story = {
  args: {
    section: "all",
    content: { ...ready, hasMore: true, loadingMore: true, onLoadMore: fn() },
  },
  render: (args) => <NotificationsWindow {...args} />,
  play: async ({ canvasElement }) => {
    canvasElement
      .querySelector("[data-slot=menu-list]")
      ?.scrollTo({ top: 10_000 });
  },
};

/**
 * The narrowest list (landscape, beside the app list) and the widest (portrait, under it),
 * in light and dark.
 */
export const Layouts: Story = {
  args: { section: "all", content: ready, selectedId: "review-james" },
  render: (args) => <SidebarLayouts {...args} />,
};

function SidebarLayouts(props: NotificationsMenuProps) {
  return (
    <StoryWindow>
      <div className="flex h-full gap-4">
        {(
          [
            { layout: "landscape", dark: false },
            { layout: "portrait", dark: false },
            { layout: "landscape", dark: true },
            { layout: "portrait", dark: true },
          ] as const
        ).map(({ layout, dark }) => (
          <div
            key={`${layout}-${dark}`}
            className={cn(
              "h-full w-75 bg-sidebar text-foreground",
              dark && "dark",
            )}
          >
            <NotificationsSidebar {...props} layout={layout} />
          </div>
        ))}
      </div>
    </StoryWindow>
  );
}
