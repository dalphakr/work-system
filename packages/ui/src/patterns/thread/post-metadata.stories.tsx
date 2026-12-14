import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  formatExactDateTime,
  formatPostDate,
} from "@work-system/ui/lib/date-time";
import type { MouseEvent } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { DateDivider } from "./date-divider";
import { ParentThread } from "./parent-thread";
import { ReplyList } from "./reply-list";
import { RootPost } from "./root-post";
import { SharedThreadCard } from "./shared-thread-card";
import { anna, jinsu } from "./thread.fixtures";
import { ThreadList } from "./thread-list";
import { ThreadRow, type ThreadRowProps } from "./thread-row";

const meta = {
  title: "Patterns/Thread/Post metadata",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const postedAt = new Date(2024, 0, 9, 15, 42);
const timestamp = formatPostDate(postedAt);
const timestampTitle = formatExactDateTime(postedAt);
const post = { author: jinsu, timestamp, timestampTitle };
const openOriginal = fn();

// The channel post and the reply inside FLOW-001 share a PR, but only the channel post links back.
const parentFirstLine = "Publish selected release notes";
const parentHref = "#/thread/18cc095b-611e-4864-99a1-857eaba6f396";
const pullHref = "#/pull-request/0f45b3fa-27b9-4433-b4ef-3fd1a94ddfcc";
const openThread = fn<(href: string) => void>();

function followThread(event: MouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
  openThread(event.currentTarget.hash);
}

function ReleaseNotesReply({
  parentThreadLink,
}: Pick<ThreadRowProps, "parentThreadLink">) {
  return (
    <ThreadRow {...post} parentThreadLink={parentThreadLink}>
      <div className="relative">
        <a
          href={pullHref}
          onClick={followThread}
          className="absolute inset-0 rounded-sm focus-visible:outline"
        >
          <span className="sr-only">Open pull request</span>
        </a>
        <p className="pointer-events-none relative">
          Publish just the selected release notes.
        </p>
      </div>
    </ThreadRow>
  );
}

export const ReplySentToChannel: Story = {
  render: () => (
    <ThreadList>
      <ReleaseNotesReply
        parentThreadLink={{
          firstLine: parentFirstLine,
          render: (props) => (
            <a {...props} href={parentHref} onClick={followThread} />
          ),
        }}
      />
    </ThreadList>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const parent = canvas.getByRole("link", {
      name: `Replied to a thread: ${parentFirstLine}`,
    });
    const pull = canvas.getByRole("link", { name: "Open pull request" });
    await expect(parent).toHaveAttribute("href", parentHref);
    await expect(pull).toHaveAttribute("href", pullHref);

    openThread.mockClear();
    await userEvent.click(parent);
    await userEvent.click(pull);
    parent.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.tab();
    await expect(canvas.getByText(timestamp)).toHaveFocus();
    await userEvent.tab();
    await expect(pull).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(openThread.mock.calls).toEqual([
      [parentHref],
      [pullHref],
      [parentHref],
      [pullHref],
    ]);
  },
};

/** The same post inside its parent. An unavailable parent in the channel also omits the slot. */
export const ReplyInParent: Story = {
  render: () => (
    <ReplyList>
      <ReleaseNotesReply />
    </ReplyList>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText(/Replied to a thread/)).toBeNull();
    await expect(canvas.queryByText(parentFirstLine)).toBeNull();
    await expect(
      canvas.getByRole("link", { name: "Open pull request" }),
    ).toHaveAttribute("href", pullHref);
  },
};

export const PluginAuthor: Story = {
  render: () => {
    const author = { ...anna, viaPlugin: "CRM" };
    return (
      <>
        <ParentThread {...post} author={author} size="floating">
          Hanbit customer record
        </ParentThread>
        <RootPost
          {...post}
          author={author}
          size="floating"
          afterParentThread
          sectionCounts={{ replies: 2, shares: 0, issues: 0, files: 0 }}
        >
          계약 갱신일 확인 필요
        </RootPost>
        <ReplyList>
          <ThreadRow
            {...post}
            author={{ name: author.name, viaPlugin: author.viaPlugin }}
            size="floating"
          >
            Please confirm the renewal date.
          </ThreadRow>
          <ThreadRow {...post} author={anna} size="floating">
            I'll check the contract.
          </ThreadRow>
        </ReplyList>
      </>
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const labels = canvas.getAllByText("Anna via CRM", { exact: true });
    await expect(labels).toHaveLength(3);
    for (const label of labels) await expect(label).toBeVisible();
    await waitFor(() =>
      expect(canvas.getAllByRole("img", { name: /^Anna$/ })).toHaveLength(3),
    );
    await expect(canvas.getByText("AN", { exact: true })).toBeVisible();
    await expect(canvas.getByText("Anna", { exact: true })).toBeVisible();
  },
};

export const ExactPostTime: Story = {
  render: () => (
    <>
      <ParentThread {...post}>Dashboard design</ParentThread>
      <RootPost
        {...post}
        sectionCounts={{ replies: 1, shares: 0, issues: 0, files: 0 }}
      >
        <p>Dashboard design</p>
      </RootPost>
      <ThreadRow {...post} author={anna}>
        <p>The dashboard is ready for review.</p>
      </ThreadRow>
      <SharedThreadCard
        {...post}
        status="available"
        location="# general"
        onOpen={openOriginal}
      >
        <p>Dashboard design</p>
      </SharedThreadCard>
    </>
  ),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const dates = within(canvasElement).getAllByText(timestamp, {
      exact: true,
    });
    await expect(dates).toHaveLength(4);
    for (const date of dates) {
      date.focus();
      await expect(await page.findByRole("tooltip")).toHaveTextContent(
        timestampTitle,
      );
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(page.queryByRole("tooltip")).toBeNull());
    }
    const card = within(canvasElement).getByRole("button", {
      name: `Open original thread in # general by ${jinsu.name}`,
    });
    openOriginal.mockClear();
    await userEvent.click(card);
    await expect(openOriginal).toHaveBeenCalledOnce();
  },
};

export const ChannelRowSeparators: Story = {
  render: () => (
    <ThreadList>
      <DateDivider label="Tuesday, January 9th" />
      <ContextMenu>
        <ContextMenuTrigger render={<div />}>
          <ThreadRow author={jinsu} timestamp={timestamp}>
            Dashboard design
          </ThreadRow>
        </ContextMenuTrigger>
      </ContextMenu>
      <ContextMenu>
        <ContextMenuTrigger render={<div />}>
          <ThreadRow author={anna} timestamp={timestamp}>
            The dashboard is ready for review.
          </ThreadRow>
        </ContextMenuTrigger>
      </ContextMenu>
    </ThreadList>
  ),
  play: async ({ canvasElement }) => {
    const triggers = canvasElement.querySelectorAll<HTMLElement>(
      '[data-slot="context-menu-trigger"]',
    );
    await expect(triggers).toHaveLength(2);
    const [first, second] = triggers;
    if (!first || !second) throw new Error("Missing channel rows");
    await expect(getComputedStyle(first).borderTopWidth).toBe("0px");
    await expect(
      parseFloat(getComputedStyle(second).borderTopWidth),
    ).toBeGreaterThan(0);
  },
};
