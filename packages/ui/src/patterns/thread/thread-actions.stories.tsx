import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent } from "storybook/test";
import { anna, james, jinsu } from "./thread.fixtures";
import { ThreadActions, type ThreadActionsProps } from "./thread-actions";
import { ThreadList } from "./thread-list";
import { ThreadRow } from "./thread-row";

const meta = {
  title: "Patterns/Thread/Thread Actions",
  component: ThreadActions,
} satisfies Meta<typeof ThreadActions>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No reactions or replies yet. Figma: 기본 (178:2666). */
export const Basic: Story = { args: { context: "channel", shares: 3 } };

/** Replies turn the reply icon into a count. */
export const WithReplies: Story = {
  args: {
    context: "thread",
    replies: { count: 1, people: [jinsu] },
    shares: 3,
  },
};

/** A channel thread with reactions, replies, and linked pull requests. Figma: 쌓인 글 (178:2684). */
export const Stacked: Story = {
  args: {
    context: "channel",
    reactions: { count: 6, people: [], emojis: ["👍", "🎉", "👏"] },
    replies: { count: 10, people: [anna, james, jinsu] },
    shares: 6,
    links: {
      issues: 1,
      draftPullRequests: 1,
      openPullRequests: 2,
      mergedPullRequests: 0,
    },
  },
};

/** The final channel row uses the 24px replier group (178:2721). */
export const StackedSmallAvatars: Story = {
  args: {
    ...Stacked.args,
    replies: { count: 10, people: [anna, james, jinsu], avatarSize: "sm" },
  },
  play: async ({ canvas }) => {
    const button = canvas.getByRole("button", { name: "10 replies" });
    const avatars = button.querySelectorAll('[data-slot="avatar"]');
    await expect(avatars).toHaveLength(3);
    await expect(button.getBoundingClientRect().height).toBe(32);
    for (const avatar of avatars)
      await expect(avatar.getBoundingClientRect().width).toBe(24);
  },
};

/** A PR review comment keeps its icon-only actions regardless of the share count (180:8165). */
export const ReviewComment: Story = {
  args: { context: "review", shares: 3 },
  play: async ({ canvas }) => {
    const share = canvas.getByRole("button", { name: "Share" });
    await expect(share).toHaveTextContent(/^$/);
    await expect(share.querySelector("svg.lucide-send")).toBeVisible();
  },
};

/** A thread in a DM or the self chat, which can't hold Issues or pull requests (05 DM-10). */
export const DirectMessage: Story = {
  args: {
    context: "channel",
    replies: { count: 2, people: [anna, jinsu] },
    showLinks: false,
  },
};

/** The same reply action announces the count and its unread state. */
export const UnreadReplies: Story = {
  args: {
    context: "channel",
    replies: { count: 10, people: [anna, james, jinsu] },
    unreadReplies: true,
    shares: 3,
  },
  play: async ({ canvas }) => {
    const reply = canvas.getByRole("button", { name: "10 replies, unread" });
    await expect(
      reply.querySelector(
        '[data-slot="replier-stack"] + [data-slot="unread-replies"]',
      ),
    ).toBeVisible();
    await expect(reply.querySelectorAll('[data-slot="avatar"]')).toHaveLength(
      3,
    );
    await expect(reply.nextElementSibling).toBe(
      canvas.getByRole("button", { name: "Share, 3 shares" }),
    );
  },
};

export const UnreadRepliesInThread: Story = {
  args: {
    context: "thread",
    unreadReplies: true,
  },
  play: async ({ canvas }) => {
    const reply = canvas.getByRole("button", { name: "Reply, unread replies" });
    await expect(
      reply.querySelector(
        'svg.lucide-message-circle + [data-slot="unread-replies"]',
      ),
    ).toBeVisible();
    await expect(reply).toHaveTextContent(/^$/);
  },
};

const variants: ThreadActionsProps[] = [
  { replies: { count: 1, people: [] } },
  { replies: { count: 10, people: [anna, jinsu, james] } },
  { replies: { count: 123, people: [anna], avatarSize: "sm" } },
  { context: "thread" },
  { context: "review", replies: { count: 3, people: [jinsu] } },
];

/** The reply button and Share stay in place when the count has not changed. */
export const ReadingComparison: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      {variants.map((props) => (
        <div key={props.replies?.count ?? "empty"} data-slot="reply-comparison">
          <ThreadActions {...props} />
          <ThreadActions {...props} unreadReplies />
        </div>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    for (const pair of canvasElement.querySelectorAll(
      '[data-slot="reply-comparison"]',
    )) {
      const measurements = Array.from(
        pair.querySelectorAll('[data-slot="thread-actions"]'),
        (row) => {
          const reply = row.querySelectorAll("button")[1];
          const share = reply?.nextElementSibling;
          if (!reply || !share) throw Error("Reply and Share must be adjacent");
          const { width, height, right } = reply.getBoundingClientRect();
          const left = share.getBoundingClientRect().left;
          return { width, height, left, gap: left - right };
        },
      );
      await expect(measurements).toHaveLength(2);
      await expect(measurements[0]).toEqual(measurements[1]);
      await expect(measurements[0]?.gap).toBe(8);
    }
  },
};

const updates = [
  "The mobile navigation is ready to review.",
  "I added a keyboard shortcut to the guide.",
  "Can we confirm the launch date today?",
  "The client sent a shorter headline.",
  "I moved the draft into the project folder.",
  "이번 주 회의에서 나온 의견을 정리했어요.",
  "The dashboard now shows weekly totals.",
  "Should we keep the previous export?",
  "The final checks are complete.",
  "I updated the release notes.",
];

function ReplyFeed({ initial, total }: { initial: number[]; total: number }) {
  const [unread, setUnread] = useState(initial);
  return (
    <div className="flex w-120 max-w-full flex-col bg-background">
      <ThreadList>
        {updates.slice(0, total).map((text, index) => (
          <ThreadRow
            key={text}
            author={index % 2 ? anna : jinsu}
            size="floating"
            timestamp="Today"
            actions={
              <ThreadActions
                context="channel"
                unreadReplies={unread.includes(index)}
                onAction={(action) => {
                  if (action === "reply")
                    setUnread((current) => current.filter((i) => i !== index));
                }}
                reactions={index === 1 ? Stacked.args?.reactions : undefined}
                links={index === 1 ? Stacked.args?.links : undefined}
                replies={{
                  count: index === 1 ? 12345 : index + 1,
                  people: index % 2 ? [anna, james] : [],
                  avatarSize: index === 1 ? "sm" : "xs",
                }}
                shares={index % 3}
              />
            }
          >
            <p>{text}</p>
          </ThreadRow>
        ))}
      </ThreadList>
    </div>
  );
}

function unreadFeed(initial: number[], total = updates.length): Story {
  return {
    render: () => <ReplyFeed initial={initial} total={total} />,
    play: async ({ canvasElement }) => {
      await expect(
        canvasElement.querySelectorAll('[data-slot="thread-row"]'),
      ).toHaveLength(total);
      await expect(
        canvasElement.querySelectorAll('button [data-slot="unread-replies"]'),
      ).toHaveLength(initial.length);
    },
  };
}
const all = updates.map((_, i) => i);
export const OneUnread = unreadFeed([1]);
export const ThreeUnread = unreadFeed([1, 4, 7]);
export const FiveUnread = unreadFeed([0, 1, 4, 6, 9]);
export const AllUnread = unreadFeed(all);
export const FourOfSevenUnread = unreadFeed([0, 1, 4, 5], 7);
export const AllSevenUnread = unreadFeed(all.slice(0, 7), 7);

export const ReadOnClick: Story = {
  ...OneUnread,
  play: async ({ canvas }) => {
    const before = canvas.getByRole("button", {
      name: "12345 replies, unread",
    });
    const bounds = (button: HTMLElement) => {
      const share = button.nextElementSibling;
      if (!share?.getAttribute("aria-label")?.startsWith("Share,"))
        throw Error("Missing adjacent Share button");
      const { x, y, width, height } = button.getBoundingClientRect();
      const { color, fontWeight } = getComputedStyle(button);
      return {
        x,
        y,
        width,
        height,
        color,
        fontWeight,
        shareX: share.getBoundingClientRect().x,
      };
    };
    await document.fonts.ready;
    const initial = bounds(before);
    await userEvent.click(before);
    const after = await canvas.findByRole("button", { name: "12345 replies" });
    await expect(
      after.querySelector('[data-slot="unread-replies"]'),
    ).toBeNull();
    await expect(bounds(after)).toEqual(initial);
  },
};

export const NoShares: Story = {
  args: { context: "channel", shares: 0 },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Share, 0 shares" }),
    ).toHaveTextContent(/^$/);
  },
};
