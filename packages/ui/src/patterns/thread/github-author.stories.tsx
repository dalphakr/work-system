import type { Meta, StoryObj } from "@storybook/react-vite";
import { NotificationsMenu } from "@work-system/ui/patterns/notifications/notifications-menu";
import { expect, fn, userEvent, within } from "storybook/test";
import { NestedReply } from "./nested-reply";
import { ParentThread } from "./parent-thread";
import { ReplyList } from "./reply-list";
import { RootPost } from "./root-post";
import { SharedThreadCard } from "./shared-thread-card";
import { jinsu } from "./thread.fixtures";
import { ThreadActions } from "./thread-actions";
import type { ThreadPerson, ThreadSize } from "./thread-parts";
import { ThreadRow } from "./thread-row";

const meta = {
  title: "Patterns/Thread/GitHub author",
  parameters: { layout: "fullscreen" },
  args: { size: "compact" },
  argTypes: {
    size: { control: "select", options: ["standard", "compact", "floating"] },
  },
} satisfies Meta<{ size: ThreadSize }>;
export default meta;
type Story = StoryObj<{ size: ThreadSize }>;

// A local stand-in for the avatar URL stored with the imported GitHub post.
const identicon =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 7 7"><path d="M1 1h2v2H1zm3 0h2v2H4zM2 3h3v1H2zM1 5h1V4h1v2H1zm3-1h1v1h1v1H4z"/></svg>';
const external: ThreadPerson = {
  name: "teamname-reviewer",
  avatarSrc: `data:image/svg+xml,${encodeURIComponent(identicon)}`,
  isGitHub: true,
};
const bot: ThreadPerson = { name: "review-bot[bot]", isGitHub: true };
const authors = [jinsu, external];
const post = {
  timestamp: "10:30 AM",
  timestampTitle: "November 19, 2026 at 10:30 AM",
};
const message = "The dashboard is ready for review.";

async function checkAuthor(canvas: HTMLElement, person: ThreadPerson) {
  const name = within(canvas).getByText(person.name, { exact: true });
  const row = name.closest<HTMLElement>(
    'article, [data-slot="shared-thread-card"], [data-slot="notifications-menu-item"]',
  );
  if (!row) throw new Error(`Missing the post for ${person.name}`);
  const view = within(row);
  await expect(name).toBeVisible();
  if (person.avatarSrc) {
    await expect(
      await view.findByRole("img", { name: person.name }),
    ).toHaveAttribute("src", person.avatarSrc);
  }
  const badge = view.queryByText("GitHub", { exact: true });
  if (person.isGitHub) {
    await expect(badge).toBeVisible();
    await expect(name.nextElementSibling).toBe(badge);
    await expect(badge).toHaveAttribute("data-variant", "secondary");
  } else {
    await expect(badge).not.toBeInTheDocument();
  }
  return view;
}

export const Replies: Story = {
  render: ({ size }) => (
    <ReplyList>
      <ThreadRow
        size={size}
        author={jinsu}
        {...post}
        actions={<ThreadActions />}
      >
        The summary cards now stack on mobile.
      </ThreadRow>
      <ThreadRow
        size={size}
        author={external}
        {...post}
        actions={<ThreadActions />}
        nestedReplies={
          <NestedReply size={size} author={bot} {...post} last>
            All checks passed.
          </NestedReply>
        }
      >
        {message}
      </ThreadRow>
    </ReplyList>
  ),
  play: async ({ canvasElement }) => {
    await checkAuthor(canvasElement, jinsu);
    const reply = await checkAuthor(canvasElement, external);
    const nested = await checkAuthor(canvasElement, bot);
    await expect(nested.getByText("R", { exact: true })).toBeVisible();
    const date = reply.getByText(post.timestamp);
    date.focus();
    await userEvent.tab();
    await expect(
      reply.getByRole("button", { name: "Add reaction" }),
    ).toHaveFocus();
  },
};

export const OriginalPosts: Story = {
  render: ({ size }) => (
    <div className="divide-y divide-border">
      {authors.map((author) => (
        <RootPost
          key={author.name}
          size={size}
          author={author}
          {...post}
          sectionCounts={{ replies: 0, shares: 0, issues: 0, files: 0 }}
        >
          {message}
        </RootPost>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    for (const person of authors) await checkAuthor(canvasElement, person);
  },
};

export const ParentPost: Story = {
  render: ({ size }) => (
    <>
      <ParentThread size={size} author={external} {...post}>
        {message}
      </ParentThread>
      <RootPost
        size={size}
        author={jinsu}
        {...post}
        afterParentThread
        sectionCounts={{ replies: 0, shares: 0, issues: 0, files: 0 }}
      >
        Thanks for reviewing.
      </RootPost>
    </>
  ),
  play: OriginalPosts.play,
};

/** SY-05. A dismissed review keeps its original body and replies. */
export const DismissedReview: Story = {
  render: ({ size }) => (
    <ReplyList>
      <ThreadRow
        size={size}
        author={external}
        {...post}
        status="dismissed"
        actions={<ThreadActions context="review" />}
        nestedReplies={
          <NestedReply size={size} author={jinsu} {...post} last>
            I pushed the updated dashboard layout.
          </NestedReply>
        }
      >
        The mobile layout looks good to me.
      </ThreadRow>
    </ReplyList>
  ),
  play: async ({ canvasElement }) => {
    const review = await checkAuthor(canvasElement, external);
    const status = review.getByText("Dismissed", { exact: true });
    await expect(status).toHaveAttribute("data-variant", "secondary");
    await expect(status.previousElementSibling).toBe(
      review.getByText(post.timestamp),
    );
    await expect(
      review.getByText("The mobile layout looks good to me."),
    ).toBeVisible();
    await expect(
      review.queryByText(/^(Approved|Changes requested)$/u),
    ).not.toBeInTheDocument();
    const reply = await checkAuthor(canvasElement, jinsu);
    await expect(
      reply.getByText("I pushed the updated dashboard layout."),
    ).toBeVisible();
  },
};

const openOriginal = fn();
export const SharedOriginals: Story = {
  render: () => (
    <div className="flex flex-col gap-2 p-4">
      {authors.map((author) => (
        <SharedThreadCard
          key={author.name}
          status="available"
          author={author}
          location="Project A > # 논의"
          {...post}
          onOpen={openOriginal}
        >
          {message}
        </SharedThreadCard>
      ))}
      <SharedThreadCard status="no-access" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await checkAuthor(canvasElement, jinsu);
    const card = await checkAuthor(canvasElement, external);
    await expect(
      within(canvasElement).getAllByText("GitHub", { exact: true }),
    ).toHaveLength(1);
    const button = card.getByRole("button", {
      name: `Open original thread in Project A > # 논의 by ${external.name} (GitHub)`,
    });
    openOriginal.mockClear();
    button.focus();
    await userEvent.keyboard("{Enter}");
    await expect(openOriginal).toHaveBeenCalledOnce();
    await userEvent.tab();
    await expect(card.getByText(post.timestamp)).toHaveFocus();
  },
};

const openNotification = fn();
const markRead = fn();
/** The sidebar's notification list, at the width of the portrait sidebar (05 P-185). */
export const Notifications: Story = {
  render: () => (
    <div className="w-75 bg-sidebar p-2">
      <NotificationsMenu
        section="all"
        unreadCount={authors.length}
        content={{
          state: "ready",
          notifications: authors.map((actor) => ({
            id: actor.name,
            actor,
            event: { type: "pr_reviewed", result: "approved" },
            ...post,
            excerpt: message,
          })),
        }}
        onOpen={openNotification}
        onReadChange={markRead}
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await checkAuthor(canvasElement, jinsu);
    const notice = await checkAuthor(canvasElement, external);
    const open = notice.getByRole("button", {
      name: `${external.name} GitHub approved your pull request`,
    });
    openNotification.mockClear();
    markRead.mockClear();
    open.focus();
    await userEvent.keyboard("{Enter}u");
    await expect(openNotification).toHaveBeenCalledWith(
      external.name,
      "default",
    );
    await expect(markRead).toHaveBeenCalledWith(external.name, true);
    await userEvent.tab();
    await expect(notice.getByText(post.timestamp)).toHaveFocus();
  },
};
