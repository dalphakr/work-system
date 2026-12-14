import type { Meta, StoryObj } from "@storybook/react-vite";
import { cn } from "@work-system/ui/lib/utils";
import { Sidebar, type SidebarLayout } from "@work-system/ui/shell/sidebar";
import {
  account,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { expect, fireEvent, fn, userEvent, within } from "storybook/test";

import {
  conversations,
  designSyncDm,
  onlyYouDm,
  selfChat,
} from "./dm.fixtures";
import { DmMenu, type DmMenuProps } from "./dm-menu";

// The sidebar menu of the DM app (05 DM 앱의 사이드바 메뉴). Each item shows the latest post
// under the name (P-183) with Sidebar Preview Item.

const meta = {
  title: "Patterns/DM/Menu",
  component: DmMenu,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof DmMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

function DmSidebar({
  layout,
  ...props
}: DmMenuProps & { layout?: SidebarLayout }) {
  return (
    <Sidebar
      layout={layout}
      selectedAppId="dm"
      pinnedApps={pinnedApps}
      account={account}
      workspace={workspace}
    >
      <DmMenu {...props} />
    </Sidebar>
  );
}

function DmWindow(props: DmMenuProps) {
  return (
    <StoryWindow>
      <div className="h-full w-75 bg-sidebar">
        <DmSidebar {...props} />
      </div>
    </StoryWindow>
  );
}

/**
 * The self chat on top, then DMs by recent activity. Anna is open (Active).
 * - The self chat's latest post is an attachment: You and the file name.
 * - Grace has no post yet: only the name.
 * - The large group has a long name with the time, 99+, and a preview cut at two lines.
 * - Mina, James, and Henry are muted: Mina has one mention, James only unread threads, and
 *   Henry nothing unread.
 * - Daniel is deactivated: the Avatar and the name dim.
 */
export const Default: Story = {
  args: {
    content: { state: "ready", selfChat, conversations },
    selectedId: "dm-anna",
  },
  render: (args) => <DmWindow {...args} />,
};

/**
 * The narrowest menu (landscape, beside the app list) and the widest (portrait, under it),
 * in light and dark.
 */
export const Layouts: Story = {
  args: Default.args,
  render: (args) => (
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
            <DmSidebar {...args} layout={layout} />
          </div>
        ))}
      </div>
    </StoryWindow>
  ),
};

/** Hovering or tabbing to the time shows the exact date and time. Clicking an item opens it. */
export const Interactions: Story = {
  args: { ...Default.args, onSelect: fn() },
  render: (args) => <DmWindow {...args} />,
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const anna = canvas.getByRole("button", { name: "Anna" });
    await expect(anna).toHaveAccessibleDescription(
      /^I pushed the first pass to PRA-001\. The cards wrap at 710 and stack at 480\. 2 unread$/,
    );
    await expect(
      canvas.getByRole("button", { name: "Jinsu Choi (you)" }),
    ).toHaveAccessibleDescription("You: work-system-site.zip");
    await expect(
      canvas.getByRole("button", { name: "James" }),
    ).toHaveAccessibleDescription("Muted You: Thanks, looks good. Unread");
    anna.focus();
    await userEvent.tab();
    await expect(await body.findByRole("tooltip")).toHaveTextContent(
      "November 19, 2026 at 11:50 AM",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Grace" }));
    await expect(args.onSelect).toHaveBeenCalledWith("dm-grace", "default");
  },
};

/**
 * ⌘ click, Ctrl click, and a middle click on the item or its time open the conversation in a
 * background tab (02 S-63). A plain click stays "default".
 */
export const OpenInBackground: Story = {
  args: { ...Default.args, onSelect: fn() },
  render: (args) => <DmWindow {...args} />,
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const anna = canvas.getByRole("button", { name: "Anna" });
    const row = anna.closest<HTMLElement>("[data-slot=sidebar-preview-item]");
    const time = within(row ?? canvasElement).getByRole("button", {
      name: /m$/,
    });
    const gestures = [
      (target: HTMLElement) => fireEvent.click(target, { metaKey: true }),
      (target: HTMLElement) => fireEvent.click(target, { ctrlKey: true }),
      (target: HTMLElement) =>
        fireEvent(
          target,
          new MouseEvent("auxclick", { bubbles: true, button: 1 }),
        ),
    ];
    for (const target of [anna, time]) {
      for (const gesture of gestures) {
        fireEvent.click(target);
        await expect(args.onSelect).toHaveBeenLastCalledWith(
          "dm-anna",
          "default",
        );
        gesture(target);
        await expect(args.onSelect).toHaveBeenLastCalledWith(
          "dm-anna",
          "background",
        );
      }
    }
  },
};

/** No other conversations yet. */
export const Empty: Story = {
  args: {
    content: { state: "ready", selfChat, conversations: [] },
    selectedId: "self",
  },
  render: (args) => <DmWindow {...args} />,
};

export const Loading: Story = {
  args: { content: { state: "loading" } },
  render: (args) => <DmWindow {...args} />,
};

export const LoadError: Story = {
  args: { content: { state: "error" } },
  render: (args) => <DmWindow {...args} />,
};

/** The right-click menu of a DM item: the common open items of 02 S-91, then the DM's own. */
export const ItemContextMenu: Story = {
  args: Default.args,
  render: (args) => <DmWindow {...args} />,
  play: async ({ canvasElement }) => {
    const item = await within(canvasElement).findByRole("button", {
      name: /^Mina/,
    });
    fireEvent.contextMenu(item, { clientX: 160, clientY: 300 });
  },
};

/** The self chat has only the common open items. */
export const SelfChatContextMenu: Story = {
  args: Default.args,
  render: (args) => <DmWindow {...args} />,
  play: async ({ canvasElement }) => {
    const item = await within(canvasElement).findByRole("button", {
      name: /^Jinsu Choi \(you\)/,
    });
    fireEvent.contextMenu(item, { clientX: 160, clientY: 140 });
  },
};

/**
 * A named group DM and one where everyone else left (`Only you`, 05 DM-18)
 * among the other conversations.
 */
export const GroupDms: Story = {
  args: {
    content: {
      state: "ready",
      selfChat,
      conversations: [designSyncDm, ...conversations, onlyYouDm],
    },
    selectedId: designSyncDm.id,
  },
  render: (args) => <DmWindow {...args} />,
};

/** The viewer's cloud agent wrote the latest post in the self chat. Its alias leads the preview (P-249). */
export const SelfChatAgentPost: Story = {
  args: {
    content: {
      state: "ready",
      selfChat: {
        ...selfChat,
        lastPost: {
          byAgent: "Dot",
          text: "Most feedback asks for a denser chart view and a faster filter.",
          timestamp: "5m",
        },
      },
      conversations,
    },
    selectedId: selfChat.id,
  },
  render: (args) => <DmWindow {...args} />,
};

/** A group DM adds `Conversation details` and `Leave conversation` (05 DM-15, DM-17). */
export const GroupDmContextMenu: Story = {
  args: GroupDms.args,
  render: (args) => <DmWindow {...args} />,
  play: async ({ canvasElement }) => {
    const item = await within(canvasElement).findByRole("button", {
      name: /^Design sync/,
    });
    fireEvent.contextMenu(item, { clientX: 160, clientY: 180 });
  },
};
